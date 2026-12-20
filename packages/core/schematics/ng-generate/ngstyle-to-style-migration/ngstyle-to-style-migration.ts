/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import ts from 'typescript';
import {
  confirmAsSerializable,
  ProgramInfo,
  projectFile,
  ProjectFile,
  ProjectFileID,
  Replacement,
  Serializable,
  TextUpdate,
  TsurgeFunnelMigration,
} from '../../utils/tsurge';
import {
  migrateNgStyleBindings,
  calculateImportReplacements,
  createNgStyleImportsArrayRemoval,
  isNgStyleReferencedOutsideOfComponents,
} from './util';
import {AbsoluteFsPath} from '@angular/compiler-cli';
import {NgComponentTemplateVisitor} from '../../utils/ng_component_template';
import {MigrationConfig} from './types';

export interface NgStyleMigrationData {
  file: ProjectFile;
  replacementCount: number;
  replacements: Replacement[];
}

/** Result of migrating a single class declaration. */
interface ClassMigrationResult {
  node: ts.ClassDeclaration;
  replacements: Replacement[];
  replacementCount: number;
  /** Whether every `NgStyle` usage in this class's template(s) was migrated. */
  canRemoveNgStyle: boolean;
  /** Whether this class's template(s) no longer need any `CommonModule` directive. */
  canRemoveCommonModule: boolean;
}

export interface NgStyleCompilationUnitData {
  ngStyleReplacements: Array<NgStyleMigrationData>;
  importReplacements: Record<ProjectFileID, {add: Replacement[]; addAndRemove: Replacement[]}>;
}

export class NgStyleMigration extends TsurgeFunnelMigration<
  NgStyleCompilationUnitData,
  NgStyleCompilationUnitData
> {
  constructor(private readonly config: MigrationConfig = {}) {
    super();
  }

  private processTemplate(
    template: {content: string; inline: boolean; filePath: string | null; start: number},
    node: ts.ClassDeclaration,
    file: ProjectFile,
    info: ProgramInfo,
    typeChecker: ts.TypeChecker,
  ): {
    replacements: Replacement[];
    replacementCount: number;
    canRemoveNgStyle: boolean;
    canRemoveCommonModule: boolean;
  } {
    const {migrated, changed, replacementCount, canRemoveNgStyle, canRemoveCommonModule} =
      migrateNgStyleBindings(template.content, this.config, node, typeChecker);

    if (!changed) {
      // A template without any migrated binding may still contain `NgStyle` usages that could
      // not be migrated, which must keep `NgStyle` imported.
      return {replacements: [], replacementCount: 0, canRemoveNgStyle, canRemoveCommonModule};
    }

    const fileToMigrate = template.inline
      ? file
      : projectFile(template.filePath as AbsoluteFsPath, info);
    const end = template.start + template.content.length;

    return {
      replacements: [prepareTextReplacement(fileToMigrate, migrated, template.start, end)],
      replacementCount,
      canRemoveNgStyle,
      canRemoveCommonModule,
    };
  }

  /** Migrates a single class declaration, if it is a component with a template. */
  private processClass(
    node: ts.ClassDeclaration,
    file: ProjectFile,
    info: ProgramInfo,
    typeChecker: ts.TypeChecker,
  ): ClassMigrationResult | null {
    const templateVisitor = new NgComponentTemplateVisitor(typeChecker);
    templateVisitor.visitNode(node);

    if (templateVisitor.resolvedTemplates.length === 0) {
      return null;
    }

    const replacements: Replacement[] = [];
    let replacementCount = 0;
    let canRemoveNgStyle = true;
    let canRemoveCommonModule = true;

    for (const template of templateVisitor.resolvedTemplates) {
      const result = this.processTemplate(template, node, file, info, typeChecker);
      replacements.push(...result.replacements);
      replacementCount += result.replacementCount;
      canRemoveNgStyle = canRemoveNgStyle && result.canRemoveNgStyle;
      canRemoveCommonModule = canRemoveCommonModule && result.canRemoveCommonModule;
    }

    return {node, replacements, replacementCount, canRemoveNgStyle, canRemoveCommonModule};
  }

  override async analyze(info: ProgramInfo): Promise<Serializable<NgStyleCompilationUnitData>> {
    const {sourceFiles, program} = info;
    const typeChecker = program.getTypeChecker();
    const ngStyleReplacements: Array<NgStyleMigrationData> = [];
    const filesWithNgStyleDeclarations = new Set<ts.SourceFile>();
    const filesToRemoveCommonModule = new Set<ProjectFileID>();

    for (const sf of sourceFiles) {
      const file = projectFile(sf, info);
      const classResults: ClassMigrationResult[] = [];

      ts.forEachChild(sf, (node: ts.Node) => {
        if (!ts.isClassDeclaration(node)) {
          return;
        }

        if (this.config.shouldMigrate && !this.config.shouldMigrate(file)) {
          return;
        }

        const result = this.processClass(node, file, info, typeChecker);
        if (result !== null) {
          classResults.push(result);
        }
      });

      const hasMigratedBindings = classResults.some((result) => result.replacements.length > 0);

      // The top-level `NgStyle` and `CommonModule` imports are shared by all the classes declared
      // in the file, so they can only be removed if something was migrated and none of the classes
      // still needs them.
      const removeNgStyleImport =
        hasMigratedBindings &&
        classResults.every((result) => result.canRemoveNgStyle) &&
        !isNgStyleReferencedOutsideOfComponents(
          sf,
          classResults.map((result) => result.node),
        );

      for (const result of classResults) {
        const replacements = [...result.replacements];

        // Handle the `@Component({ imports: [...] })` array. A component that doesn't need `NgStyle`
        // anymore drops it once its bindings were migrated, or when the file stops importing it.
        if (result.canRemoveNgStyle && (replacements.length > 0 || removeNgStyleImport)) {
          const importsRemoval = createNgStyleImportsArrayRemoval(
            result.node,
            file,
            typeChecker,
            result.canRemoveCommonModule,
          );
          if (importsRemoval) {
            replacements.push(importsRemoval);
          }
        }

        if (replacements.length > 0) {
          ngStyleReplacements.push({
            file,
            replacementCount: result.replacementCount,
            replacements,
          });
        }
      }

      if (removeNgStyleImport) {
        filesWithNgStyleDeclarations.add(sf);
      }
      if (hasMigratedBindings && classResults.every((result) => result.canRemoveCommonModule)) {
        filesToRemoveCommonModule.add(file.id);
      }
    }

    const importReplacements = calculateImportReplacements(
      info,
      filesWithNgStyleDeclarations,
      filesToRemoveCommonModule,
    );

    return confirmAsSerializable({
      ngStyleReplacements,
      importReplacements,
    });
  }

  override async combine(
    unitA: NgStyleCompilationUnitData,
    unitB: NgStyleCompilationUnitData,
  ): Promise<Serializable<NgStyleCompilationUnitData>> {
    const importReplacements: Record<
      ProjectFileID,
      {add: Replacement[]; addAndRemove: Replacement[]}
    > = {};

    for (const unit of [unitA, unitB]) {
      for (const fileIDStr of Object.keys(unit.importReplacements)) {
        const fileID = fileIDStr as ProjectFileID;
        importReplacements[fileID] = unit.importReplacements[fileID];
      }
    }

    return confirmAsSerializable({
      ngStyleReplacements: [...unitA.ngStyleReplacements, ...unitB.ngStyleReplacements],
      importReplacements,
    });
  }

  override async globalMeta(
    combinedData: NgStyleCompilationUnitData,
  ): Promise<Serializable<NgStyleCompilationUnitData>> {
    return confirmAsSerializable({
      ngStyleReplacements: combinedData.ngStyleReplacements,
      importReplacements: combinedData.importReplacements,
    });
  }

  override async stats(globalMetadata: NgStyleCompilationUnitData): Promise<
    Serializable<{
      touchedFilesCount: number;
      replacementCount: number;
    }>
  > {
    const touchedFilesCount = globalMetadata.ngStyleReplacements.length;
    const replacementCount = globalMetadata.ngStyleReplacements.reduce(
      (acc, cur) => acc + cur.replacementCount,
      0,
    );

    return confirmAsSerializable({
      touchedFilesCount,
      replacementCount,
    });
  }

  override async migrate(globalData: NgStyleCompilationUnitData): Promise<{
    replacements: Replacement[];
  }> {
    const replacements: Replacement[] = [];

    replacements.push(...globalData.ngStyleReplacements.flatMap(({replacements}) => replacements));

    for (const fileIDStr of Object.keys(globalData.importReplacements)) {
      const fileID = fileIDStr as ProjectFileID;
      const importReplacements = globalData.importReplacements[fileID];
      replacements.push(...importReplacements.addAndRemove);
    }

    return {replacements};
  }
}

function prepareTextReplacement(
  file: ProjectFile,
  replacement: string,
  start: number,
  end: number,
): Replacement {
  return new Replacement(
    file,
    new TextUpdate({
      position: start,
      end: end,
      toInsert: replacement,
    }),
  );
}
