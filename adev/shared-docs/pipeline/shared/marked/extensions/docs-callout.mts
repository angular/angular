/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Tokens, Token, TokenizerThis, RendererThis} from 'marked';

/** Enum of all available callout severities. */
export enum CalloutSeverityLevel {
  HELPFUL = 'HELPFUL',
  IMPORTANT = 'IMPORTANT',
  CRITICAL = 'CRITICAL',
}

/** Token for docs-callouts */
interface DocsCalloutToken extends Tokens.Generic {
  type: 'docs-callout';
  title: string;
  titleTokens: Token[];
  severityLevel: CalloutSeverityLevel;
  body: string;
  bodyTokens: Token[];
}

// Capture group 1: all attributes on the opening tag
// Capture group 2: all content between the open and close tags
const calloutRule =
  /^<docs-callout((?:[^>"'`]|"[^"]*"|'[^']*'|`[^`]*`)*)>((?:.(?!\/docs-callout))*)<\/docs-callout>/s;

const titleRule = /title=(['"`])(.*?)\1/; // The 2nd capture matters here
const attributeValueRule = /=(['"`])(?:.*?)\1/gs;
const isImportantRule = /\bimportant\b/;
const isCriticalRule = /\bcritical\b/;

export const docsCalloutExtension = {
  name: 'docs-callout',
  level: 'block' as const,
  start(src: string): number | undefined {
    return src.match(/^\s*<docs-callout/m)?.index;
  },
  tokenizer(this: TokenizerThis, src: string): DocsCalloutToken | undefined {
    const match = calloutRule.exec(src);

    if (match) {
      const attr = match[1].trim();
      const title = titleRule.exec(attr);

      // Severity is a bare word on the tag, so it must not be matched inside an attribute value.
      const flags = attr.replace(attributeValueRule, '');

      let severityLevel = CalloutSeverityLevel.HELPFUL;
      if (isImportantRule.exec(flags)) severityLevel = CalloutSeverityLevel.IMPORTANT;
      if (isCriticalRule.exec(flags)) severityLevel = CalloutSeverityLevel.CRITICAL;

      const body = match[2].trim();

      const token: DocsCalloutToken = {
        type: 'docs-callout',
        raw: match[0],
        severityLevel: severityLevel,
        title: title ? title[2] : '',
        titleTokens: [],
        body: body ?? '',
        bodyTokens: [],
      };
      this.lexer.inlineTokens(token.title, token.titleTokens);
      this.lexer.blockTokens(token.body, token.bodyTokens);
      return token;
    }
    return undefined;
  },
  renderer(this: RendererThis, token: DocsCalloutToken) {
    return `
    <div class="docs-callout docs-callout-${token.severityLevel.toLowerCase()}">
      <h3>${this.parser.parseInline(token.titleTokens)}</h3>
      ${this.parser.parse(token.bodyTokens)}
    </div>
    `;
  },
};
