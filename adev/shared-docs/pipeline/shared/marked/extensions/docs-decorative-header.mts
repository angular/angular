/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TokenizerThis, Tokens, RendererThis} from 'marked';
import {loadWorkspaceRelativeFile} from '../helpers.mjs';
import {AdevDocsRenderer} from '../renderer.mjs';
import {getPageTitle} from '../transformations/heading.mjs';

interface DocsDecorativeHeaderToken extends Tokens.Generic {
  type: 'docs-decorative-header';
  title: string;
  imgSrc: string;
  gradientBackground?: boolean;
  body: string;
}

// Capture group 1: all attributes on the opening tag
// Capture group 2: all content between the open and close tags
const decorativeHeaderRule =
  /^[^<]*<docs-decorative-header\s([^>]*)>((?:.(?!\/docs-decorative-header))*)<\/docs-decorative-header>/s;

const imgSrcRule = /imgSrc="([^"]*)"/;
const titleRule = /title="([^"]*)"/;
const gradientBackgroundRule = /gradientBackground="([^"]*)"/;

export const docsDecorativeHeaderExtension = {
  name: 'docs-decorative-header',
  level: 'block' as const,
  start(src: string): number | undefined {
    return src.match(/^\s*<docs-decorative-header\s*/m)?.index;
  },
  tokenizer(this: TokenizerThis, src: string): DocsDecorativeHeaderToken | undefined {
    const match = decorativeHeaderRule.exec(src);

    if (match) {
      const attr = match[1].trim();
      const body = match[2].trim();

      const imgSrc = imgSrcRule.exec(attr);
      const title = titleRule.exec(attr);
      const gradientBackground = gradientBackgroundRule.exec(attr);

      const token: DocsDecorativeHeaderToken = {
        type: 'docs-decorative-header',
        raw: match[0],
        title: title ? title[1] : '',
        imgSrc: imgSrc ? imgSrc[1] : '',
        gradientBackground: gradientBackground ? gradientBackground[1] === 'true' : false,
        body: body ?? '',
      };
      return token;
    }
    return undefined;
  },
  renderer(this: RendererThis, token: DocsDecorativeHeaderToken): string {
    return token.gradientBackground
      ? getGradientDecorativeHeader(this, token)
      : getStandardDecorativeHeader(this, token);
  },
};

function getStandardDecorativeHeader(renderer: RendererThis, token: DocsDecorativeHeaderToken) {
  // We can assume that all illustrations are svg files
  // We need to read svg content, instead of renering svg with `img`,
  // cause we would like to use CSS variables to support dark and light mode.
  const illustration = token.imgSrc ? loadWorkspaceRelativeFile(token.imgSrc) : '';

  return `
  <div class="docs-decorative-header-container">
    <div class="docs-decorative-header">
      <div class="docs-header-content">
        <docs-breadcrumb></docs-breadcrumb>

        ${getPageTitle(token.title, (renderer.parser.renderer as AdevDocsRenderer).context.markdownFilePath)}

        <p>${token.body}</p>
      </div>

      <!-- illustration -->
      ${illustration}
    </div>
  </div>
  `;
}

function getGradientDecorativeHeader(renderer: RendererThis, token: DocsDecorativeHeaderToken) {
  // We can assume that all illustrations are svg files
  // We need to read svg content, instead of renering svg with `img`,
  // cause we would like to use CSS variables to support dark and light mode.
  const illustration = token.imgSrc ? loadWorkspaceRelativeFile(token.imgSrc) : '';

  return `
  <div class="docs-decorative-header-container">
    <div class="docs-decorative-gradient-header">
      <div class="docs-header-content">
        ${getPageTitle(token.title, (renderer.parser.renderer as AdevDocsRenderer).context.markdownFilePath)}
        <p>${token.body}</p>
      </div>
      <!-- illustration -->
      ${illustration}
    </div>
  </div>
  `;
}
