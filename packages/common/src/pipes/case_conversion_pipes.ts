/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Pipe, PipeTransform, Type} from '@angular/core';

import {invalidPipeArgumentError} from './utils';

/**
 * Transforms text to all lower case.
 *
 * @see {@link UpperCasePipe}
 * @see {@link TitleCasePipe}
 * @usageNotes
 *
 * The following example defines a view that allows the user to enter
 * text, and then uses the pipe to convert the input text to all lower case.
 *
 * {@example common/pipes/ts/lowerupper_pipe.ts region='LowerUpperPipe'}
 *
 * @see [Built-in Pipes](guide/templates/pipes#built-in-pipes)
 *
 * @ngModule CommonModule
 * @publicApi
 */
@Pipe({
  name: 'lowercase',
})
export class LowerCasePipe implements PipeTransform {
  /**
   * @param value The string to transform to lower case.
   */
  transform(value: string): string;
  transform(value: null | undefined): null;
  transform(value: string | null | undefined): string | null;
  transform(value: string | null | undefined): string | null {
    if (value == null) return null;
    assertPipeArgument(LowerCasePipe, value);
    return value.toLowerCase();
  }
}

// Matches any Unicode word or number, capturing the first code point separately so surrogate
// pairs are handled intact. Constructed with `new RegExp` rather than a `/\p{...}/u` literal
// so Closure Compiler targets with `browser_featureset_year` < 2021 do not reject it as
// untranspilable.
const unicodeWordMatch = /* @__PURE__ */ new RegExp('([0-9\\p{L}])(\\S*)', 'gu');

// Matches characters that actually change under Unicode titlecase mapping (e.g., false for
// modern Georgian Mkhedruli, whose uppercase Mtavruli form is only used for all-caps text).
const changesWhenTitlecased = /* @__PURE__ */ new RegExp('^\\p{CWT}', 'u');

/**
 * Transforms text to title case.
 * Capitalizes the first letter of each word and transforms the
 * rest of the word to lower case.
 * Words are delimited by any whitespace character, such as a space, tab, or line-feed character.
 *
 * @see {@link LowerCasePipe}
 * @see {@link UpperCasePipe}
 *
 * @usageNotes
 * The following example shows the result of transforming various strings into title case.
 *
 * {@example common/pipes/ts/titlecase_pipe.ts region='TitleCasePipe'}
 *
 * @see [Built-in Pipes](guide/templates/pipes#built-in-pipes)
 *
 * @ngModule CommonModule
 * @publicApi
 */
@Pipe({
  name: 'titlecase',
})
export class TitleCasePipe implements PipeTransform {
  /**
   * @param value The string to transform to title case.
   */
  transform(value: string): string;
  transform(value: null | undefined): null;
  transform(value: string | null | undefined): string | null;
  transform(value: string | null | undefined): string | null {
    if (value == null) return null;
    assertPipeArgument(TitleCasePipe, value);

    return value.replace(unicodeWordMatch, (_, first: string, rest: string) => {
      const lowerFirst = first.toLowerCase();
      return (
        (changesWhenTitlecased.test(lowerFirst) ? first.toUpperCase() : lowerFirst) +
        rest.toLowerCase()
      );
    });
  }
}

/**
 * Transforms text to all upper case.
 * @see {@link LowerCasePipe}
 * @see {@link TitleCasePipe}
 * @see [Built-in Pipes](guide/templates/pipes#built-in-pipes)
 *
 * @ngModule CommonModule
 * @publicApi
 */
@Pipe({
  name: 'uppercase',
})
export class UpperCasePipe implements PipeTransform {
  /**
   * @param value The string to transform to upper case.
   */
  transform(value: string): string;
  transform(value: null | undefined): null;
  transform(value: string | null | undefined): string | null;
  transform(value: string | null | undefined): string | null {
    if (value == null) return null;
    assertPipeArgument(UpperCasePipe, value);
    return value.toUpperCase();
  }
}

function assertPipeArgument(pipe: Type<any>, value: Object): void {
  if (typeof value !== 'string') {
    throw invalidPipeArgumentError(pipe, value);
  }
}
