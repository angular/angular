/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  AbsoluteSourceSpan,
  ParseSourceSpan,
  CommentTriviaType,
  ExpressionIdentifier,
} from '@angular/compiler';
export {CommentTriviaType, ExpressionIdentifier};
import ts from 'typescript';

const parseSpanComment = /^(\d+),(\d+)$/;

/**
 * Reads the trailing comments and finds the first match which is a span comment (i.e. 4,10) on a
 * node and returns it as an `AbsoluteSourceSpan`.
 *
 * Will return `null` if no trailing comments on the node match the expected form of a source span.
 */
export function readSpanComment(
  node: ts.Node,
  sourceFile: ts.SourceFile = node.getSourceFile(),
): AbsoluteSourceSpan | null {
  return (
    ts.forEachTrailingCommentRange(sourceFile.text, node.getEnd(), (pos, end, kind) => {
      if (kind !== ts.SyntaxKind.MultiLineCommentTrivia) {
        return null;
      }
      const commentText = sourceFile.text.substring(pos + 2, end - 2);
      const match = commentText.match(parseSpanComment);
      if (match === null) {
        return null;
      }

      return new AbsoluteSourceSpan(+match[1], +match[2]);
    }) || null
  );
}

const IGNORE_FOR_DIAGNOSTICS_MARKER = `${CommentTriviaType.DIAGNOSTIC}:ignore`;

/** Returns true if the node has a marker that indicates diagnostics errors should be ignored.  */
export function hasIgnoreForDiagnosticsMarker(node: ts.Node, sourceFile: ts.SourceFile): boolean {
  return (
    ts.forEachTrailingCommentRange(sourceFile.text, node.getEnd(), (pos, end, kind) => {
      if (kind !== ts.SyntaxKind.MultiLineCommentTrivia) {
        return null;
      }
      const commentText = sourceFile.text.substring(pos + 2, end - 2);
      return commentText === IGNORE_FOR_DIAGNOSTICS_MARKER;
    }) === true
  );
}

function makeRecursiveVisitor<T extends ts.Node>(
  visitor: (node: ts.Node) => T | null,
): (node: ts.Node) => T | undefined {
  function recursiveVisitor(node: ts.Node): T | undefined {
    const res = visitor(node);
    return res !== null ? res : node.forEachChild(recursiveVisitor);
  }
  return recursiveVisitor;
}

export interface FindOptions<T extends ts.Node> {
  filter: (node: ts.Node) => node is T;
  withExpressionIdentifier?: ExpressionIdentifier;
  withSpan?: AbsoluteSourceSpan | ParseSourceSpan;
}

function getSpanFromOptions(opts: FindOptions<ts.Node>) {
  let withSpan: {start: number; end: number} | null = null;
  if (opts.withSpan !== undefined) {
    if (opts.withSpan instanceof AbsoluteSourceSpan) {
      withSpan = opts.withSpan;
    } else {
      withSpan = {start: opts.withSpan.start.offset, end: opts.withSpan.end.offset};
    }
  }
  return withSpan;
}

/** A node that is followed by a source span comment. */
interface SpanNode {
  node: ts.Node;
  /** Position of the node in a depth-first traversal that visits parents before their children. */
  preOrder: number;
  /** Position of the node in a depth-first traversal that visits parents after their children. */
  postOrder: number;
}

interface SpanIndex {
  sourceFile: ts.SourceFile;
  /** Nodes by their source span, with parents before their children. */
  nodes: Map<string, SpanNode[]>;
}

/**
 * Indexes of the nodes with a source span comment, by the node that was searched. Checking a
 * template looks up most of its nodes, and traversing the whole type check block for each of them
 * takes quadratic time.
 */
const spanIndexCache = new WeakMap<ts.Node, SpanIndex>();

function getNodesWithSpan(
  root: ts.Node,
  sourceFile: ts.SourceFile,
  span: {start: number; end: number},
): SpanNode[] {
  let index = spanIndexCache.get(root);
  // TypeScript can move nodes to another file when it parses a new version of the file.
  if (index === undefined || index.sourceFile !== sourceFile) {
    index = {sourceFile, nodes: indexNodesBySpan(root, sourceFile)};
    spanIndexCache.set(root, index);
  }
  return index.nodes.get(`${span.start},${span.end}`) ?? [];
}

function indexNodesBySpan(root: ts.Node, sourceFile: ts.SourceFile): Map<string, SpanNode[]> {
  const nodes = new Map<string, SpanNode[]>();
  let preOrder = 0;
  let postOrder = 0;
  // Nested nodes often end at the same position, in which case they have the same comment.
  let lastEnd = -1;
  let lastSpan: AbsoluteSourceSpan | null = null;

  const visit = (node: ts.Node): void => {
    const end = node.getEnd();
    if (end !== lastEnd) {
      lastEnd = end;
      lastSpan = readSpanComment(node, sourceFile);
    }
    let entry: SpanNode | null = null;
    if (lastSpan !== null) {
      entry = {node, preOrder, postOrder: 0};
      const key = `${lastSpan.start},${lastSpan.end}`;
      const nodesWithSpan = nodes.get(key);
      if (nodesWithSpan === undefined) {
        nodes.set(key, [entry]);
      } else {
        nodesWithSpan.push(entry);
      }
    }
    preOrder++;
    node.forEachChild(visit);
    if (entry !== null) {
      entry.postOrder = postOrder;
    }
    postOrder++;
  };
  visit(root);

  return nodes;
}

/**
 * Given a `ts.Node` with finds the first node whose matching the criteria specified
 * by the `FindOptions`.
 *
 * Returns `null` when no `ts.Node` matches the given conditions.
 */
export function findFirstMatchingNode<T extends ts.Node>(
  tcb: ts.Node,
  opts: FindOptions<T>,
): T | null {
  const withSpan = getSpanFromOptions(opts);
  const withExpressionIdentifier = opts.withExpressionIdentifier;
  const sf = tcb.getSourceFile();

  if (withSpan !== null) {
    for (const {node} of getNodesWithSpan(tcb, sf, withSpan)) {
      if (
        node !== tcb &&
        opts.filter(node) &&
        (withExpressionIdentifier === undefined ||
          hasExpressionIdentifier(sf, node, withExpressionIdentifier))
      ) {
        return node;
      }
    }
    return null;
  }

  const visitor = makeRecursiveVisitor<T>((node) => {
    if (!opts.filter(node)) {
      return null;
    }
    if (
      withExpressionIdentifier !== undefined &&
      !hasExpressionIdentifier(sf, node, withExpressionIdentifier)
    ) {
      return null;
    }
    return node;
  });
  return tcb.forEachChild(visitor) ?? null;
}

/**
 * Given a `ts.Node` with source span comments, finds the first node whose source span comment
 * matches the given `sourceSpan`. Additionally, the `filter` function allows matching only
 * `ts.Nodes` of a given type, which provides the ability to select only matches of a given type
 * when there may be more than one.
 *
 * Returns `null` when no `ts.Node` matches the given conditions.
 */
export function findAllMatchingNodes<T extends ts.Node>(tcb: ts.Node, opts: FindOptions<T>): T[] {
  const withSpan = getSpanFromOptions(opts);
  const withExpressionIdentifier = opts.withExpressionIdentifier;
  const results: T[] = [];
  const sf = tcb.getSourceFile();

  if (withSpan !== null) {
    // Same order as the traversal below, which visits the last child first.
    const candidates = getNodesWithSpan(tcb, sf, withSpan)
      .filter(({node}) => opts.filter(node))
      .sort((a, b) => b.postOrder - a.postOrder);
    let parent: SpanNode | null = null;
    for (const candidate of candidates) {
      if (
        parent !== null &&
        candidate.preOrder > parent.preOrder &&
        candidate.postOrder < parent.postOrder
      ) {
        // Like below, do not look for more matches inside of a match.
        continue;
      }
      parent = candidate;
      const node = candidate.node as T;
      if (
        withExpressionIdentifier === undefined ||
        hasExpressionIdentifier(sf, node, withExpressionIdentifier)
      ) {
        results.push(node);
      }
    }
    return results;
  }

  const stack: ts.Node[] = [tcb];

  while (stack.length > 0) {
    const node = stack.pop()!;

    if (!opts.filter(node)) {
      stack.push(...node.getChildren());
      continue;
    }
    if (
      withExpressionIdentifier !== undefined &&
      !hasExpressionIdentifier(sf, node, withExpressionIdentifier)
    ) {
      continue;
    }

    results.push(node);
  }

  return results;
}

export function hasExpressionIdentifier(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  identifier: ExpressionIdentifier,
): boolean {
  return (
    ts.forEachTrailingCommentRange(sourceFile.text, node.getEnd(), (pos, end, kind) => {
      if (kind !== ts.SyntaxKind.MultiLineCommentTrivia) {
        return false;
      }
      const commentText = sourceFile.text.substring(pos + 2, end - 2);
      const prefix = `${CommentTriviaType.EXPRESSION_TYPE_IDENTIFIER}:${identifier}`;
      return commentText === prefix || commentText.startsWith(prefix + ':');
    }) || false
  );
}

export function readDirectiveIdFromComment(
  sourceFile: ts.SourceFile,
  node: ts.Node,
): number | null {
  let id: number | null = null;
  ts.forEachTrailingCommentRange(sourceFile.text, node.getEnd(), (pos, end, kind) => {
    if (kind !== ts.SyntaxKind.MultiLineCommentTrivia) {
      return;
    }
    const commentText = sourceFile.text.substring(pos + 2, end - 2);
    const prefix = `${CommentTriviaType.EXPRESSION_TYPE_IDENTIFIER}:${ExpressionIdentifier.DIRECTIVE}:`;
    const hostPrefix = `${CommentTriviaType.EXPRESSION_TYPE_IDENTIFIER}:${ExpressionIdentifier.HOST_DIRECTIVE}:`;

    let matchedPrefix: string | null = null;
    if (commentText.startsWith(prefix)) {
      matchedPrefix = prefix;
    } else if (commentText.startsWith(hostPrefix)) {
      matchedPrefix = hostPrefix;
    }

    if (matchedPrefix !== null) {
      const idStr = commentText.substring(matchedPrefix.length);
      const parsed = parseInt(idStr, 10);
      if (!isNaN(parsed)) {
        id = parsed;
      }
    }
  });
  return id;
}
