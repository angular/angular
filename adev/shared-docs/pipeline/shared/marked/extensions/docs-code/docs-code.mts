/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TokenizerThis, RendererThis} from 'marked';
import {CodeToken, formatCode} from './format/index.mjs';
import {loadWorkspaceRelativeFile} from '../../helpers.mjs';
import {AdevDocsRenderer} from '../../renderer.mjs';
import {FileType, removeEslintComments} from '../../../regions/remove-eslint-comments.mjs';

/** Marked token for a custom docs element. */
export interface DocsCodeToken extends CodeToken {
  type: 'docs-code';
}

// Capture group 1: all attributes on the opening tag
// Capture group 2: all content between the open and close tags
const singleFileCodeRule =
  /^\s*<docs-code((?:\s+[\w-]+(?:="[^"]*"|='[^']*'|=[^\s>]*)?)*)\s*(?:\/>|>(.*?)<\/docs-code>)/s;

const pathRule = /path="([^"]*)"/;
const classRule = /class="([^"]*)"/;
const headerRule = /header="([^"]*)"/;
const linenumsRule = /linenums/;
const highlightRule = /highlight="([^"]*)"/;
const languageRule = /language="([^"]*)"/;
const visibleLinesRule = /visibleLines="([^"]*)"/;
const regionRule = /region="([^"]*)"/;
const previewRule = /preview/;
const hideCodeRule = /hideCode/;
const hideDollarRule = /hideDollar/;
const preferRule = /\b(prefer|avoid)\b/;

export const docsCodeExtension = {
  name: 'docs-code',
  level: 'block' as const,
  start(src: string): number | undefined {
    return src.match(/^<docs-code\s/)?.index;
  },
  tokenizer(this: TokenizerThis, src: string): DocsCodeToken | undefined {
    const match = singleFileCodeRule.exec(src);
    if (match) {
      const attr = match[1].trim();

      const path = pathRule.exec(attr);
      const header = headerRule.exec(attr);
      const linenums = linenumsRule.exec(attr);
      const highlight = highlightRule.exec(attr);
      const language = languageRule.exec(attr);
      const visibleLines = visibleLinesRule.exec(attr);
      const region = regionRule.exec(attr);
      const preview = previewRule.test(attr);
      const hideCode = hideCodeRule.test(attr);
      const hideDollar = hideDollarRule.test(attr);
      const classes = classRule.exec(attr);
      const style = preferRule.exec(attr);

      let code = match[2] ?? '';
      if (path && path[1]) {
        code = loadWorkspaceRelativeFile(path[1]);
        // Remove ESLint Comments
        const fileType: FileType | undefined = path[1]?.split('.').pop() as FileType;
        code = removeEslintComments(code, fileType);
      }

      const token: DocsCodeToken = {
        type: 'docs-code',
        raw: match[0],
        code: code,
        path: path?.[1],
        header: header?.[1],
        linenums: !!linenums,
        highlight: highlight?.[1],
        language: language?.[1],
        visibleLines: visibleLines?.[1],
        region: region?.[1],
        preview: preview,
        hideCode,
        hideDollar,
        style: style?.[1] as 'prefer' | 'avoid' | undefined,
        classes: classes?.[1]?.split(' '),
      };
      return token;
    }
    return undefined;
  },
  renderer(this: RendererThis, token: DocsCodeToken): string {
    return formatCode(token, (this.parser.renderer as AdevDocsRenderer).context);
  },
};
