/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  getTargetAtPosition,
  resolveSignatureHelpTarget,
  TargetNodeKind,
} from '@angular/language-service/private';
import {SignatureHelp, SignatureHelpContext, MarkupContent} from 'vscode-languageserver';

import {HybridCompiler} from '../../../../compiler/preprocessor/src/hybrid_compiler.js';
import {TemplateTypeChecker} from './type_checker.js';
import {TsGoFacade} from './facade.js';
import {getSetup} from './type_checker_setup.js';
import {getTcbPath, offsetToPosition} from './tcb_ls_util.js';

/**
 * Queries the TypeScript Language Service (via TsGoFacade) to get signature help for a template position.
 */
export async function getSignatureHelp(
  filePath: string,
  offset: number,
  position: {line: number; character: number},
  _fileContent: string,
  hybridCompiler: HybridCompiler,
  templateTypeChecker: TemplateTypeChecker,
  facade: TsGoFacade,
  context?: SignatureHelpContext,
): Promise<SignatureHelp | null> {
  const setup = await getSetup(hybridCompiler, filePath, position);
  if (!setup) {
    return null;
  }

  const {tsFilePath, meta, parsedTemplate, tcbSf, tcbCode, isHostBinding, hostElement} = setup;

  const target =
    isHostBinding && hostElement
      ? getTargetAtPosition([hostElement], offset)
      : getTargetAtPosition(parsedTemplate.nodes, offset);

  if (!target) {
    return null;
  }

  if (
    target.context.kind !== TargetNodeKind.RawExpression &&
    target.context.kind !== TargetNodeKind.CallExpressionInArgContext
  ) {
    // Signature completions are only available in expressions.
    return null;
  }

  const symbol = await templateTypeChecker.getSymbolForNode(
    target.context.node,
    tsFilePath,
    meta.classKey,
    tcbSf,
  );
  const resolved = resolveSignatureHelpTarget(target, symbol, tcbSf);
  if (resolved === null) {
    return null;
  }

  const tcbPath = getTcbPath(tsFilePath);
  await facade.ensureDocument(tcbPath, tcbCode);

  const tcbPos = offsetToPosition(tcbCode, resolved.shimPosition);
  const res = await facade.getSignatureHelpAtPosition(tcbPath, tcbPos, context);
  if (!res || !res.signatures || res.signatures.length === 0) {
    return null;
  }

  return cleanupSignatureHelp(res);
}

// Strip TCB import prefixes (i0.) and temporary variables (_t1).
function cleanTcbText(text: string): string {
  let cleaned = text;
  cleaned = cleaned.replace(/\bi[0-9]+\./g, '');
  cleaned = cleaned.replace(/\b_t[0-9]+\./g, '');
  cleaned = cleaned.replace(/\b_t[0-9]+\b/g, '');
  return cleaned;
}

function cleanDoc(doc?: string | MarkupContent): string | MarkupContent | undefined {
  if (!doc) return doc;
  if (typeof doc === 'string') {
    return cleanTcbText(doc);
  }
  return {
    ...doc,
    value: cleanTcbText(doc.value),
  };
}

function cleanupSignatureHelp(help: SignatureHelp): SignatureHelp {
  const signatures = help.signatures.map((sig) => {
    const oldLabel = sig.label;
    const newLabel = cleanTcbText(oldLabel);

    let parameters = sig.parameters;
    if (sig.parameters) {
      let searchIndex = 0;
      parameters = sig.parameters.map((param) => {
        let label: string | [number, number];
        if (typeof param.label === 'string') {
          label = cleanTcbText(param.label);
        } else if (Array.isArray(param.label)) {
          const paramText = oldLabel.substring(param.label[0], param.label[1]);
          const cleanedParamText = cleanTcbText(paramText);
          const newStart = newLabel.indexOf(cleanedParamText, searchIndex);
          if (newStart !== -1) {
            label = [newStart, newStart + cleanedParamText.length];
            searchIndex = newStart + cleanedParamText.length;
          } else {
            label = cleanedParamText;
          }
        } else {
          label = param.label;
        }

        return {
          ...param,
          label,
          documentation: cleanDoc(param.documentation),
        };
      });
    }

    return {
      ...sig,
      label: newLabel,
      documentation: cleanDoc(sig.documentation),
      parameters,
    };
  });

  const activeSignature = help.activeSignature ?? 0;
  const sig = signatures[activeSignature];
  const activeParameter = help.activeParameter ?? sig?.activeParameter;

  return {
    ...help,
    signatures,
    activeSignature,
    activeParameter,
  };
}
