/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */
import {
  AbsoluteFsPath,
  getFileSystem,
  PathManipulation,
} from '@angular/compiler-cli/private/localize';
import {ɵParsedMessage, ɵSourceLocation} from '../../../../index';

import {FormatOptions, validateOptions} from './format_options';
import {extractIcuPlaceholders} from './icu_parsing';
import {TranslationSerializer} from './translation_serializer';
import {consolidateMessages, hasLocation} from './utils';
import {XmlFile} from './xml_file';

/** This is the maximum number of characters that can appear in a legacy XLIFF 2.0 message id. */
const MAX_LEGACY_XLIFF_2_MESSAGE_LENGTH = 20;

/**
 * A translation serializer that can write translations in XLIFF 2 format.
 *
 * https://docs.oasis-open.org/xliff/xliff-core/v2.0/os/xliff-core-v2.0-os.html
 *
 * @see Xliff2TranslationParser
 * @publicApi used by CLI
 */
export class Xliff2TranslationSerializer implements TranslationSerializer {
  private currentPlaceholderId = 0;
  constructor(
    private sourceLocale: string,
    private basePath: AbsoluteFsPath,
    private useLegacyIds: boolean,
    private formatOptions: FormatOptions = {},
    private fs: PathManipulation = getFileSystem(),
  ) {
    validateOptions('Xliff1TranslationSerializer', [['xml:space', ['preserve']]], formatOptions);
  }

  serialize(messages: ɵParsedMessage[]): string {
    const messageGroups = consolidateMessages(messages, (message) => this.getMessageId(message));
    const xml = new XmlFile();
    xml.startTag('xliff', {
      'version': '2.0',
      'xmlns': 'urn:oasis:names:tc:xliff:document:2.0',
      'srcLang': this.sourceLocale,
    });
    // NOTE: the `original` property is set to the legacy `ng.template` value for backward
    // compatibility.
    // We could compute the file from the `message.location` property, but there could
    // be multiple values for this in the collection of `messages`. In that case we would probably
    // need to change the serializer to output a new `<file>` element for each collection of
    // messages that come from a particular original file, and the translation file parsers may
    // not
    xml.startTag('file', {'id': 'ngi18n', 'original': 'ng.template', ...this.formatOptions});
    for (const duplicateMessages of messageGroups) {
      const message = duplicateMessages[0];
      const id = this.getMessageId(message);

      xml.startTag('unit', {id});
      const messagesWithLocations = duplicateMessages.filter(hasLocation);
      if (message.meaning || message.description || messagesWithLocations.length) {
        xml.startTag('notes');

        // Write all the locations
        for (const {
          location: {file, start, end},
        } of messagesWithLocations) {
          const endLineString =
            end !== undefined && end.line !== start.line ? `,${end.line + 1}` : '';
          this.serializeNote(
            xml,
            'location',
            `${this.fs.relative(this.basePath, file)}:${start.line + 1}${endLineString}`,
          );
        }

        if (message.description) {
          this.serializeNote(xml, 'description', message.description);
        }
        if (message.meaning) {
          this.serializeNote(xml, 'meaning', message.meaning);
        }
        xml.endTag('notes');
      }
      xml.startTag('segment');
      xml.startTag('source', {}, {preserveWhitespace: true});
      this.serializeMessage(xml, message);
      xml.endTag('source', {preserveWhitespace: false});
      xml.endTag('segment');
      xml.endTag('unit');
    }
    xml.endTag('file');
    xml.endTag('xliff');
    return xml.toString();
  }

  private serializeMessage(xml: XmlFile, message: ɵParsedMessage): void {
    this.currentPlaceholderId = 0;
    const placeholders = pairPlaceholders(message.placeholderNames);
    const length = message.messageParts.length - 1;
    for (let i = 0; i < length; i++) {
      this.serializeTextPart(xml, message.messageParts[i]);
      const placeholder = placeholders[i];
      const associatedMessageId =
        message.associatedMessageIds && message.associatedMessageIds[placeholder.name];
      this.serializePlaceholder(
        xml,
        placeholder,
        message.substitutionLocations,
        associatedMessageId,
      );
    }
    this.serializeTextPart(xml, message.messageParts[length]);
  }

  private serializeTextPart(xml: XmlFile, text: string): void {
    const pieces = extractIcuPlaceholders(text);
    const placeholders = pairPlaceholders(
      pieces.filter((_, index) => index % 2 === 1),
      pieces.filter((_, index) => index % 2 === 0),
    );
    const length = pieces.length - 1;
    for (let i = 0; i < length; i += 2) {
      xml.text(pieces[i]);
      this.serializePlaceholder(xml, placeholders[i / 2], undefined, undefined);
    }
    xml.text(pieces[length]);
  }

  private serializePlaceholder(
    xml: XmlFile,
    {name: placeholderName, closingName: closingPlaceholderName, isClosing}: Placeholder,
    substitutionLocations: Record<string, ɵSourceLocation | undefined> | undefined,
    associatedMessageId: string | undefined,
  ): void {
    const text = substitutionLocations?.[placeholderName]?.text;

    if (closingPlaceholderName !== undefined) {
      const closingText = substitutionLocations?.[closingPlaceholderName]?.text;
      const attrs: Record<string, string> = {
        id: `${this.currentPlaceholderId++}`,
        equivStart: placeholderName,
        equivEnd: closingPlaceholderName,
      };
      const type = getTypeForPlaceholder(placeholderName);
      if (type !== null) {
        attrs['type'] = type;
      }
      if (text !== undefined) {
        attrs['dispStart'] = text;
      }
      if (closingText !== undefined) {
        attrs['dispEnd'] = closingText;
      }
      xml.startTag('pc', attrs);
    } else if (isClosing) {
      xml.endTag('pc');
    } else {
      const attrs: Record<string, string> = {
        id: `${this.currentPlaceholderId++}`,
        equiv: placeholderName,
      };
      const type = getTypeForPlaceholder(placeholderName);
      if (type !== null) {
        attrs['type'] = type;
      }
      if (text !== undefined) {
        attrs['disp'] = text;
      }
      if (associatedMessageId !== undefined) {
        attrs['subFlows'] = associatedMessageId;
      }
      xml.startTag('ph', attrs, {selfClosing: true});
    }
  }

  private serializeNote(xml: XmlFile, name: string, value: string) {
    xml.startTag('note', {category: name}, {preserveWhitespace: true});
    xml.text(value);
    xml.endTag('note', {preserveWhitespace: false});
  }

  /**
   * Get the id for the given `message`.
   *
   * If there was a custom id provided, use that.
   *
   * If we have requested legacy message ids, then try to return the appropriate id
   * from the list of legacy ids that were extracted.
   *
   * Otherwise return the canonical message id.
   *
   * An Xliff 2.0 legacy message id is a 64 bit number encoded as a decimal string, which will have
   * at most 20 digits, since 2^65-1 = 36,893,488,147,419,103,231. This digest is based on:
   * https://github.com/google/closure-compiler/blob/master/src/com/google/javascript/jscomp/GoogleJsMessageIdGenerator.java
   */
  private getMessageId(message: ɵParsedMessage): string {
    return (
      message.customId ||
      (this.useLegacyIds &&
        message.legacyIds !== undefined &&
        message.legacyIds.find(
          (id) => id.length <= MAX_LEGACY_XLIFF_2_MESSAGE_LENGTH && !/[^0-9]/.test(id),
        )) ||
      message.id
    );
  }
}

interface Placeholder {
  name: string;
  /** The name of the placeholder that closes this one, if it wraps a part of the message. */
  closingName?: string;
  /** Whether this placeholder closes an earlier one. */
  isClosing?: boolean;
}

/**
 * Find the `START_...` and `CLOSE_...` placeholders that belong together, so that they can be
 * rendered as a single `<pc>` element.
 *
 * Placeholders can also be named by the author of the message, so these prefixes do not guarantee
 * that there is another half. For example, `START_DATE` in
 * `` $localize`From ${start}:START_DATE: to ${end}:END_DATE:` ``.
 *
 * @param names The names of the placeholders, in the order in which they appear in the message.
 * @param icuTexts The text in front of each placeholder, if they are inside of an ICU expression. A
 * pair must not reach from one case of the expression into another.
 */
function pairPlaceholders(names: string[], icuTexts: string[] = []): Placeholder[] {
  const placeholders: Placeholder[] = names.map((name) => ({name}));
  const outerBlocks: Placeholder[][] = [];
  let unclosed: Placeholder[] = [];
  placeholders.forEach((placeholder, i) => {
    for (const brace of icuTexts[i]?.match(/[{}]/g) ?? []) {
      if (brace === '{') {
        outerBlocks.push(unclosed);
        unclosed = [];
      } else {
        unclosed = outerBlocks.pop() ?? [];
      }
    }

    if (placeholder.name.startsWith('START_')) {
      unclosed.push(placeholder);
    } else if (placeholder.name.startsWith('CLOSE_')) {
      const index = findOpeningPlaceholder(unclosed, placeholder.name, names);
      if (index !== -1) {
        unclosed[index].closingName = placeholder.name;
        placeholder.isClosing = true;
        // Anything that was opened inside of this pair can no longer be closed.
        unclosed.splice(index);
      }
    }
  });
  return placeholders;
}

/**
 * Find the placeholder that is closed by `closingName`. Elements are always nested properly, so it
 * is the innermost of the `unclosed` ones with a matching name.
 *
 * The compiler adds a number to a name that is already taken by a different placeholder of the same
 * message. So `START_LINK` and `START_LINK_1` are both closed by `CLOSE_LINK`. But a number can also
 * be a part of the name: `<step-1>` becomes `START_TAG_STEP_1` and `CLOSE_TAG_STEP_1`.
 *
 * The number of a closing placeholder is only an added one if the name without it is used as well.
 * This happens for elements whose names differ in case, such as `<myCmp>` and `<mycmp>`.
 *
 * @returns The index of the placeholder, or -1 if there is none.
 */
function findOpeningPlaceholder(
  unclosed: Placeholder[],
  closingName: string,
  names: string[],
): number {
  const tag = closingName.slice('CLOSE_'.length);
  const baseTag = names.includes(stripNumber(closingName)) ? stripNumber(tag) : tag;
  for (let i = unclosed.length - 1; i >= 0; i--) {
    const openingTag = unclosed[i].name.slice('START_'.length);
    const openingBaseTag = stripNumber(openingTag);
    if (openingTag === tag || openingBaseTag === tag || openingBaseTag === baseTag) {
      return i;
    }
  }
  return -1;
}

/** Strip a number like `_1` from the end of the `placeholder` name. */
function stripNumber(placeholder: string): string {
  return placeholder.replace(/_\d+$/, '');
}

/**
 * Compute the value of the `type` attribute from the `placeholder` name.
 *
 * If the tag is not known but starts with `TAG_`, `START_TAG_` or `CLOSE_TAG_` then the type is
 * `other`. Certain formatting tags (e.g. bold, italic, etc) have type `fmt`. Line-breaks, images
 * and links are special cases.
 */
function getTypeForPlaceholder(placeholder: string): string | null {
  const tag = placeholder.replace(/^(START_|CLOSE_)/, '').replace(/_\d+$/, '');
  switch (tag) {
    case 'BOLD_TEXT':
    case 'EMPHASISED_TEXT':
    case 'ITALIC_TEXT':
    case 'LINE_BREAK':
    case 'STRIKETHROUGH_TEXT':
    case 'UNDERLINED_TEXT':
      return 'fmt';
    case 'TAG_IMG':
      return 'image';
    case 'LINK':
      return 'link';
    default:
      return /^(START_|CLOSE_)/.test(placeholder) ? 'other' : null;
  }
}
