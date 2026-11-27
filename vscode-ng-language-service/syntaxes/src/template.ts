/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {GrammarDefinition} from './types';

export const Template: GrammarDefinition = {
  scopeName: 'template.ng',
  // Blocks and ICUs include this grammar explicitly in their bodies, so the injection is omitted
  // inside of them to prevent the interpolation from superseding their opening braces. The second
  // selector restores the injection for attribute values, which are tokenized by the HTML grammar
  // and thus cannot be reached by the explicit includes.
  injectionSelector:
    'L:text.html -comment -control.block.ng -meta.definition.variable.ng -meta.icu.ng, ' +
    'L:text.html meta.attribute -comment -expression.ng -meta.definition.variable.ng',
  patterns: [{include: '#interpolation'}],
  repository: {
    interpolation: {
      begin: /{{/,
      beginCaptures: {
        0: {name: 'punctuation.definition.block.ts'},
      },
      end: /}}/,
      endCaptures: {
        0: {name: 'punctuation.definition.block.ts'},
      },
      contentName: 'expression.ng',
      patterns: [{include: 'expression.ng'}],
    },
  },
};
