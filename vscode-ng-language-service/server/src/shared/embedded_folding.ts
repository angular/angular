/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type * as ts from 'typescript';
import {getSCSSLanguageService} from 'vscode-css-languageservice';
import {getLanguageService as getHTMLLanguageService} from 'vscode-html-languageservice';
import * as lsp from 'vscode-languageserver';
import {TextDocument} from 'vscode-languageserver-textdocument';

import {getHTMLVirtualContent, getSCSSVirtualContent} from '../embedded_support';

const htmlLS = getHTMLLanguageService();
const scssLS = getSCSSLanguageService();

/**
 * Computes folding ranges for inline HTML templates and inline CSS/SCSS styles inside a
 * TypeScript `SourceFile` using virtual documents whose line/column positions match the source.
 */
export function getInlineEmbeddedFoldingRanges(uri: string, sf: ts.SourceFile): lsp.FoldingRange[] {
  const virtualHtmlDocContents = getHTMLVirtualContent(sf);
  const virtualHtmlDoc = TextDocument.create(uri, 'html', 0, virtualHtmlDocContents);
  const virtualScssDocContents = getSCSSVirtualContent(sf);
  const virtualScssDoc = TextDocument.create(uri, 'scss', 0, virtualScssDocContents);
  return [...htmlLS.getFoldingRanges(virtualHtmlDoc), ...scssLS.getFoldingRanges(virtualScssDoc)];
}
