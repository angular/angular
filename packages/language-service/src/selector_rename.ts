/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {
  BindingType,
  createCssSelectorFromNode,
  CssSelector,
  MatchSource,
  SelectorMatcher,
  splitNsName,
  TmplAstBoundAttribute,
  TmplAstBoundEvent,
  TmplAstElement,
  TmplAstNode,
  TmplAstRecursiveVisitor,
  TmplAstTemplate,
  TmplAstTextAttribute,
  tmplAstVisitAll,
} from '@angular/compiler';
import {
  DirectiveMeta,
  isExternalResource,
  isShim,
  MetaKind,
  NgCompiler,
  TemplateTypeChecker,
} from '@angular/compiler-cli';
import ts from 'typescript';

import {toTextSpan} from './shared/template_utils';
import {getTargetAtPosition, TargetNodeKind} from './template_target';
import {getParentClassDeclaration} from './utils/ts_utils';
import {TypeCheckInfo} from './utils';

/** The parts of a directive selector that can be renamed. */
export enum SelectorTokenKind {
  /** An element name, e.g. `my-comp` in `my-comp[dir]`. */
  Element,
  /** An attribute name, e.g. `dir` in `my-comp[dir]`. */
  Attribute,
}

/** A renameable token inside of a directive selector. */
interface SelectorToken {
  kind: SelectorTokenKind;

  /** The element or attribute name. */
  name: string;

  /** The offset of the name from the start of the selector. */
  start: number;
}

/**
 * A name in the selector of a directive/component to rename.
 *
 * A selector is not renamed as a whole, since it can refer to several names. Instead, a single
 * element or attribute name is renamed, e.g. `dir` in `button[dir], a[dir]`.
 */
export interface SelectorRenameTarget {
  /** The directive/component class which declares the selector. */
  directive: ts.ClassDeclaration;

  /** Whether an element name or an attribute name is renamed. */
  kind: SelectorTokenKind;

  /** The element or attribute name. */
  name: string;
}

/** A template node that directives can match. */
type DirectiveHost = TmplAstElement | TmplAstTemplate;

/** A template attribute that takes part in directive matching. */
type MatchableAttribute = TmplAstTextAttribute | TmplAstBoundAttribute | TmplAstBoundEvent;

/** The metadata of a directive that is needed to rename the names in its selector. */
type SelectorDirectiveMeta = Pick<
  DirectiveMeta,
  'ref' | 'selector' | 'matchSource' | 'inputs' | 'outputs'
>;

/** The locations of a rename that is in progress. */
interface RenameSession {
  locations: ts.RenameLocation[];

  /** The selector names that still have to be renamed. */
  pendingTargets: SelectorRenameTarget[];

  /** The selector names and class members that were already renamed. */
  processed: Set<string | ts.Node>;
}

/**
 * Finds the locations to rename when an element or attribute name in the selector of a
 * directive/component is renamed.
 *
 * Only the usages in the templates of the program are renamed along with a selector. Other places
 * that may refer to the same name are not known to match the directive, e.g. stylesheets, the
 * `select` attribute of `<ng-content>` or calls to `querySelector`.
 */
export class SelectorRenameBuilder {
  private readonly ttc: TemplateTypeChecker;

  /** The components in the program, which are collected when they are first needed. */
  private components: ts.ClassDeclaration[] | null = null;

  /**
   * @param findMemberRenameLocations Finds the locations to rename for the name of a class member,
   *     both in TypeScript files and in templates.
   */
  constructor(
    private readonly compiler: NgCompiler,
    private readonly findMemberRenameLocations: (
      memberName: ts.Node,
    ) => readonly ts.RenameLocation[] | null,
  ) {
    this.ttc = this.compiler.getTemplateTypeChecker();
  }

  /**
   * Finds the name to rename at a position in a TypeScript file, if the node at that position is
   * the selector of the given directive and the position is on a name that can be renamed.
   */
  getTargetAtSelectorPosition(
    meta: DirectiveMeta,
    node: ts.Node,
    position: number,
  ): {target: SelectorRenameTarget; triggerSpan: ts.TextSpan} | null {
    const selectorExpr = getSelectorExpression(meta);
    const directive = getParentClassDeclaration(node);
    if (selectorExpr === null || selectorExpr !== node || directive === undefined) {
      return null;
    }
    for (const token of parseSelectorTokens(selectorExpr.text)) {
      const triggerSpan = getSelectorTokenSpan(selectorExpr, token);
      if (isWithinSpan(position, triggerSpan)) {
        return {target: {directive, kind: token.kind, name: token.name}, triggerSpan};
      }
    }
    return null;
  }

  /**
   * Finds the names to rename in the selectors of the directives which match a template node
   * through the element or attribute name at a position in the template.
   */
  getTargetsAtTemplatePosition(
    typeCheckInfo: TypeCheckInfo,
    position: number,
  ): SelectorRenameTarget[] {
    const templateTarget = getTargetAtPosition(typeCheckInfo.nodes, position);
    if (templateTarget === null) {
      return [];
    }

    const {context, parent} = templateTarget;
    let kind: SelectorTokenKind;
    let name: string;
    let hosts: DirectiveHost[];
    if (
      (context.kind === TargetNodeKind.ElementInTagContext ||
        context.kind === TargetNodeKind.ElementInBodyContext) &&
      context.node instanceof TmplAstElement
    ) {
      if (getTagNameSpanAtPosition(context.node, position) === null) {
        return [];
      }
      kind = SelectorTokenKind.Element;
      name = context.node.name;
      hosts = [context.node];
    } else if (
      context.kind === TargetNodeKind.AttributeInKeyContext ||
      context.kind === TargetNodeKind.TwoWayBindingContext
    ) {
      // The key of a two-way binding is the name of its input, e.g. `value` in `[(value)]`. The
      // event that the binding listens to is named differently.
      const attribute =
        context.kind === TargetNodeKind.TwoWayBindingContext ? context.nodes[0] : context.node;
      kind = SelectorTokenKind.Attribute;
      name = attribute.name;
      // An element with a structural directive shares its attributes with the template that is
      // created for the directive, but only one of them uses an attribute to match directives.
      const candidates =
        parent instanceof TmplAstTemplate ? [parent, ...parent.children] : [parent];
      hosts = candidates.filter(
        (candidate): candidate is DirectiveHost =>
          (candidate instanceof TmplAstElement || candidate instanceof TmplAstTemplate) &&
          getMatchableAttributes(candidate, name).includes(attribute),
      );
    } else {
      return [];
    }

    const targets: SelectorRenameTarget[] = [];
    for (const host of hosts) {
      const directives = this.ttc.getDirectivesOfNode(typeCheckInfo.declaration, host) ?? [];
      for (const directive of directives) {
        const clazz = directive.ref.node;
        if (ts.isClassDeclaration(clazz) && matchesThroughToken(directive, kind, name, host)) {
          targets.push({directive: clazz, kind, name});
        }
      }
    }
    return targets;
  }

  /**
   * Finds the locations to rename for the given names in selectors:
   *
   * - the names in the selectors themselves.
   * - the elements and the attributes in templates which the directives match through the names.
   * - the inputs and outputs which are bound through the renamed attributes. They have to keep
   *   the same name as the attributes for the bindings to continue to work.
   * - the selectors of other directives which match the same elements and attributes. Those would
   *   otherwise no longer match after the rename.
   *
   * Returns `null` if any of the locations cannot be renamed, instead of providing a partial
   * rename that would break the application.
   */
  findRenameLocations(targets: SelectorRenameTarget[]): ts.RenameLocation[] | null {
    const session: RenameSession = {
      locations: [],
      pendingTargets: [...targets],
      processed: new Set(),
    };
    while (session.pendingTargets.length > 0) {
      const target = session.pendingTargets.pop()!;
      const {directive, kind, name} = target;
      const targetKey = `${directive.getSourceFile().fileName}#${directive.getStart()}#${kind}#${name}`;
      if (session.processed.has(targetKey)) {
        continue;
      }
      session.processed.add(targetKey);

      if (!this.renameInSelector(target, session)) {
        return null;
      }
      for (const component of this.getComponentsWithDirective(directive)) {
        if (!this.renameInTemplate(target, component, session)) {
          return null;
        }
      }
    }
    return session.locations;
  }

  /**
   * Renames a name in the selector of a directive, along with the inputs and outputs of the
   * directive which have the same name as a renamed attribute.
   */
  private renameInSelector(target: SelectorRenameTarget, session: RenameSession): boolean {
    const {directive, kind, name} = target;
    const sourceFile = directive.getSourceFile();
    const meta = this.compiler.getMeta(directive);
    if (
      meta === null ||
      meta.kind !== MetaKind.Directive ||
      this.compiler.getCurrentProgram().isSourceFileFromExternalLibrary(sourceFile)
    ) {
      return false;
    }
    const selectorExpr = getSelectorExpression(meta);
    if (selectorExpr === null) {
      return false;
    }

    // A name can appear several times in a selector, e.g. in `button[dir], a[dir]`.
    const tokens = parseSelectorTokens(selectorExpr.text).filter(
      (token) => token.kind === kind && token.name === name,
    );
    for (const token of tokens) {
      session.locations.push({
        fileName: sourceFile.fileName,
        textSpan: getSelectorTokenSpan(selectorExpr, token),
      });
    }
    return (
      tokens.length > 0 &&
      (kind === SelectorTokenKind.Element ||
        this.renameBindings(meta, name, {inputs: true, outputs: true}, session))
    );
  }

  /**
   * Renames the elements or attributes in the template of a component which a directive matches
   * through a name in its selector.
   */
  private renameInTemplate(
    target: SelectorRenameTarget,
    component: ts.ClassDeclaration,
    session: RenameSession,
  ): boolean {
    const {directive, kind, name} = target;
    const fileName = this.getTemplateFileName(component);
    for (const host of getDirectiveHosts(this.ttc.getTemplate(component) ?? [])) {
      const directives = this.ttc.getDirectivesOfNode(component, host) ?? [];
      const isMatch = directives.some(
        (candidate) =>
          candidate.ref.node === directive && matchesThroughToken(candidate, kind, name, host),
      );
      if (!isMatch) {
        continue;
      }

      const attributes =
        kind === SelectorTokenKind.Attribute ? getMatchableAttributes(host, name) : [];
      const spans =
        kind === SelectorTokenKind.Attribute
          ? attributes.map((attribute) => getAttributeNameSpan(host, attribute))
          : host instanceof TmplAstElement
            ? getTagNameSpans(host)
            : null;
      if (fileName === null || spans === null) {
        return false;
      }
      for (const textSpan of spans) {
        if (textSpan === null) {
          return false;
        }
        session.locations.push({fileName, textSpan});
      }

      for (const otherDirective of directives) {
        const clazz = otherDirective.ref.node;
        if (clazz === directive) {
          continue;
        }
        // Other directives which match the node through the same name have to be renamed as well,
        // otherwise they would no longer match.
        if (matchesThroughToken(otherDirective, kind, name, host)) {
          if (!ts.isClassDeclaration(clazz)) {
            return false;
          }
          session.pendingTargets.push({directive: clazz, kind, name});
        }
        // The same goes for the inputs and outputs of other directives that the renamed
        // attributes are bound to.
        const bindingKinds = {
          inputs: attributes.some((attribute) => !(attribute instanceof TmplAstBoundEvent)),
          outputs: attributes.some((attribute) => attribute instanceof TmplAstBoundEvent),
        };
        if (!this.renameBindings(otherDirective, name, bindingKinds, session)) {
          return false;
        }
      }
    }
    return true;
  }

  /** Renames the inputs and/or outputs of a directive which are bound through an attribute name. */
  private renameBindings(
    directive: SelectorDirectiveMeta,
    name: string,
    kinds: {inputs: boolean; outputs: boolean},
    session: RenameSession,
  ): boolean {
    const bindings = [
      ...((kinds.inputs && directive.inputs.getByBindingPropertyName(name)) || []),
      ...((kinds.outputs && directive.outputs.getByBindingPropertyName(name)) || []),
    ];
    for (const binding of bindings) {
      const clazz = directive.ref.node;
      // Renaming an alias, or an input/output that a host directive exposes, is not supported.
      if (
        binding.classPropertyName !== name ||
        directive.matchSource !== MatchSource.Selector ||
        !ts.isClassDeclaration(clazz)
      ) {
        return false;
      }
      const memberName = this.getClassMemberName(clazz, name);
      if (memberName === null) {
        return false;
      }
      if (session.processed.has(memberName)) {
        continue;
      }
      session.processed.add(memberName);
      const locations = this.findMemberRenameLocations(memberName);
      if (locations === null) {
        return false;
      }
      session.locations.push(...locations);
    }
    return true;
  }

  /** Finds the components which use a directive in their template. */
  private getComponentsWithDirective(directive: ts.ClassDeclaration): ts.ClassDeclaration[] {
    return this.getComponents().filter((component) =>
      this.ttc.getUsedDirectives(component)?.some((used) => used.ref.node === directive),
    );
  }

  /** Finds all of the components in the program. */
  private getComponents(): ts.ClassDeclaration[] {
    if (this.components === null) {
      const components: ts.ClassDeclaration[] = [];
      const collectComponents = (node: ts.Node) => {
        if (ts.isClassDeclaration(node)) {
          const meta = this.compiler.getMeta(node);
          if (meta?.kind === MetaKind.Directive && meta.isComponent) {
            components.push(node);
          }
        }
        ts.forEachChild(node, collectComponents);
      };
      for (const sourceFile of this.compiler.getCurrentProgram().getSourceFiles()) {
        // Components always declare a `template` or a `templateUrl`, so other files are skipped
        // without having to traverse them.
        if (
          !sourceFile.isDeclarationFile &&
          !isShim(sourceFile) &&
          sourceFile.text.includes('template')
        ) {
          collectComponents(sourceFile);
        }
      }
      this.components = components;
    }
    return this.components;
  }

  /**
   * Gets the name of the file which contains the template of a component, or `null` if the
   * locations in the template do not correspond with locations in a file.
   */
  private getTemplateFileName(component: ts.ClassDeclaration): string | null {
    const template = this.compiler.getDirectiveResources(component)?.template ?? null;
    if (template === null) {
      return null;
    }
    if (isExternalResource(template)) {
      return template.path;
    }
    // An inline template that is not a plain string is evaluated before it is parsed, e.g. when
    // it is composed of several strings.
    return ts.isStringLiteralLike(template.node) ? component.getSourceFile().fileName : null;
  }

  /** Finds the name of the member of a class which declares the given property. */
  private getClassMemberName(clazz: ts.ClassDeclaration, propertyName: string): ts.Node | null {
    if (clazz.name === undefined) {
      return null;
    }
    const typeChecker = this.compiler.getCurrentProgram().getTypeChecker();
    const classSymbol = typeChecker.getSymbolAtLocation(clazz.name);
    if (classSymbol === undefined) {
      return null;
    }
    // The member is looked up through the type of the class, because it could be inherited.
    const member = typeChecker.getDeclaredTypeOfSymbol(classSymbol).getProperty(propertyName);
    const declaration = member?.valueDeclaration ?? member?.declarations?.[0];
    const name = declaration === undefined ? undefined : ts.getNameOfDeclaration(declaration);
    return name !== undefined && name.getText() === propertyName ? name : null;
  }
}

/**
 * Tokenizes a selector the same way as `CssSelector.parse` in `@angular/compiler`, which does not
 * retain the locations of the names that it parses. The capture groups are:
 *
 * 1. the start of a negation, i.e. `:not(`
 * 2. an element name, a class or an id
 * 3. the `.` or `#` prefix of a class or an id
 * 4. an attribute name
 * 5. the quote around an attribute value
 * 6. an attribute value
 * 7. the end of a negation, i.e. `)`
 * 8. the separator of two alternatives, i.e. `,`
 */
const SELECTOR_REGEXP =
  /(:not\()|(([.#]?)[-\w]+)|(?:\[([-.\w*\\$]+)(?:=(["']?)([^\]"']*)\5)?\])|(\))|(\s*,\s*)/g;

/** Element names which have a special meaning in templates and cannot be renamed. */
const RESERVED_ELEMENT_NAMES = new Set(['ng-template', 'ng-container', 'ng-content']);

/**
 * Finds the element and attribute names in a selector that can be renamed.
 *
 * Names inside of `:not()` are left out, because they describe the nodes that a directive does not
 * match and consequently have no usages that could be renamed along with them.
 */
function parseSelectorTokens(selector: string): SelectorToken[] {
  const tokens: SelectorToken[] = [];
  const regexp = new RegExp(SELECTOR_REGEXP);
  let inNot = false;
  let match: RegExpExecArray | null;
  while ((match = regexp.exec(selector)) !== null) {
    const [, notStart, tag, tagPrefix, attribute, , , notEnd] = match;
    if (notStart) {
      inNot = true;
    } else if (notEnd) {
      inNot = false;
    } else if (inNot) {
      continue;
    } else if (tag && !tagPrefix && !RESERVED_ELEMENT_NAMES.has(tag)) {
      tokens.push({kind: SelectorTokenKind.Element, name: tag, start: match.index});
    } else if (attribute && !attribute.includes('\\')) {
      // Escaped names are skipped, since their text differs from the name used in templates.
      // The name is offset by 1 to account for the opening bracket.
      tokens.push({kind: SelectorTokenKind.Attribute, name: attribute, start: match.index + 1});
    }
  }
  return tokens;
}

/**
 * Finds the string literal that declares the selector of a directive.
 *
 * Returns `null` if the selector cannot be edited in place, e.g. because the directive comes from
 * a declaration file or because its selector is not written as a plain string literal.
 */
function getSelectorExpression(meta: DirectiveMeta): ts.StringLiteralLike | null {
  const decorator = meta.decorator;
  if (decorator === null || !ts.isCallExpression(decorator.expression)) {
    return null;
  }
  const config = decorator.expression.arguments[0];
  if (config === undefined || !ts.isObjectLiteralExpression(config)) {
    return null;
  }
  for (const property of config.properties) {
    if (
      !ts.isPropertyAssignment(property) ||
      (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)) ||
      property.name.text !== 'selector'
    ) {
      continue;
    }
    const selector = property.initializer;
    // The literal must not contain escape sequences, otherwise offsets into the selector would not
    // correspond with offsets into the source file.
    return ts.isStringLiteralLike(selector) &&
      selector.text === meta.selector &&
      selector.getText().slice(1, -1) === selector.text
      ? selector
      : null;
  }
  return null;
}

/** Converts a token of the given selector literal to its span in the source file. */
function getSelectorTokenSpan(
  selectorExpr: ts.StringLiteralLike,
  token: SelectorToken,
): ts.TextSpan {
  // Offset the token by 1 to account for the opening quote of the string.
  return {start: selectorExpr.getStart() + 1 + token.start, length: token.name.length};
}

/** Whether a position is within a span, or directly before or after it. */
function isWithinSpan(position: number, span: ts.TextSpan): boolean {
  return span.start <= position && position <= span.start + span.length;
}

/**
 * Whether a directive matches a template node through an element or attribute name, i.e. whether
 * one of the alternatives of its selector that refer to the name matches the node.
 *
 * For example, a directive with the selector `button[dir], a` matches `<a dir>`, but it does so
 * regardless of the `dir` attribute. Host directives are not matched through their selector at all.
 */
function matchesThroughToken(
  directive: SelectorDirectiveMeta,
  kind: SelectorTokenKind,
  name: string,
  host: DirectiveHost,
): boolean {
  if (directive.matchSource !== MatchSource.Selector || directive.selector === null) {
    return false;
  }

  let alternatives: CssSelector[];
  try {
    alternatives = CssSelector.parse(directive.selector);
  } catch {
    // Invalid selectors do not match anything.
    return false;
  }
  const alternativesWithName = alternatives.filter((alternative) =>
    kind === SelectorTokenKind.Element
      ? alternative.element === name
      : // Attributes are stored as a flat list of name/value pairs.
        alternative.attrs.some((attr, index) => index % 2 === 0 && attr === name),
  );
  if (alternativesWithName.length === 0) {
    return false;
  }

  const matcher = new SelectorMatcher();
  matcher.addSelectables(alternativesWithName);
  return matcher.match(createCssSelectorFromNode(host), null);
}

/**
 * Whether a node is the template that is created for a structural directive, e.g. for
 * `<div *ngIf="condition">`, as opposed to an explicit `<ng-template>`.
 */
function isInlineTemplate(node: DirectiveHost): node is TmplAstTemplate {
  return (
    node instanceof TmplAstTemplate &&
    (node.tagName === null || splitNsName(node.tagName)[1] !== 'ng-template')
  );
}

/**
 * Gets the attributes of a node with the given name which directives are matched against. This
 * mirrors how `createCssSelectorFromNode` creates the selector of a node.
 */
function getMatchableAttributes(node: DirectiveHost, name: string): MatchableAttribute[] {
  const attributes: MatchableAttribute[] = isInlineTemplate(node)
    ? node.templateAttrs
    : [
        ...node.attributes,
        ...node.inputs.filter(
          (input) => input.type === BindingType.Property || input.type === BindingType.TwoWay,
        ),
        ...node.outputs,
      ];
  return attributes.filter((attribute) => attribute.name === name);
}

/**
 * Gets the span of an attribute's name, or `null` if the name cannot be renamed in place.
 */
function getAttributeNameSpan(
  host: DirectiveHost,
  attribute: MatchableAttribute,
): ts.TextSpan | null {
  if (attribute.keySpan === undefined) {
    return null;
  }
  // The names of the other bindings of a structural directive are derived from the name of the
  // directive, e.g. `ngForOf` in `*ngFor="let item of items"`. Renaming such a directive in a
  // template would implicitly rename the bindings that follow it, so this is not supported.
  if (
    isInlineTemplate(host) &&
    host.templateAttrs.some((attr) => attr.keySpan === undefined || !isWrittenInFull(attr))
  ) {
    return null;
  }
  return isWrittenInFull(attribute) ? toTextSpan(attribute.keySpan) : null;
}

/** Whether the template contains the full name of an attribute, rather than an abbreviation. */
function isWrittenInFull(attribute: MatchableAttribute): boolean {
  return attribute.keySpan !== undefined && attribute.keySpan.toString() === attribute.name;
}

/**
 * Gets the spans of an element's name in its start and end tags, or `null` if the name cannot be
 * renamed in place.
 */
function getTagNameSpans(element: TmplAstElement): ts.TextSpan[] | null {
  const {name, startSourceSpan, endSourceSpan} = element;
  const content = startSourceSpan.start.file.content;
  // Skip the `<` of the start tag.
  const spans: ts.TextSpan[] = [{start: startSourceSpan.start.offset + 1, length: name.length}];
  // Self-closing and void elements do not have a separate end tag.
  if (
    !element.isSelfClosing &&
    endSourceSpan !== null &&
    endSourceSpan.start.offset !== startSourceSpan.start.offset
  ) {
    // Skip the `</` of the end tag.
    spans.push({start: endSourceSpan.start.offset + 2, length: name.length});
  }
  // The name of an element differs from its tag name if it is namespaced, e.g. `:svg:rect`.
  return spans.every((span) => content.substring(span.start, span.start + span.length) === name)
    ? spans
    : null;
}

/** Gets the span of the tag name of an element at a position, if there is one. */
export function getTagNameSpanAtPosition(
  element: TmplAstElement,
  position: number,
): ts.TextSpan | null {
  return getTagNameSpans(element)?.find((span) => isWithinSpan(position, span)) ?? null;
}

/** Collects all of the nodes in a template that directives can match. */
function getDirectiveHosts(template: TmplAstNode[]): DirectiveHost[] {
  const visitor = new DirectiveHostCollector();
  tmplAstVisitAll(visitor, template);
  return visitor.hosts;
}

class DirectiveHostCollector extends TmplAstRecursiveVisitor {
  readonly hosts: DirectiveHost[] = [];

  override visitElement(element: TmplAstElement): void {
    this.hosts.push(element);
    super.visitElement(element);
  }

  override visitTemplate(template: TmplAstTemplate): void {
    this.hosts.push(template);
    super.visitTemplate(template);
  }
}
