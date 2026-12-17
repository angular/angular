/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import MagicString, {SourceMap, type SourceMapOptions} from 'magic-string';
import type {ExpressionPrinter, PrintedMapping, PrintedSnippet} from './output_ast_printer.js';
import {isAbsolutePosixOrWindowsPath} from './types.js';

/**
 * Options for `ProcessedFile.generateSourceMap`, a subset of MagicString's.
 *
 * `source` names the processed file and defaults to its path. As MagicString does for `source`
 * and for the sources of a `Bundle`, when `file` is given every source path (including the
 * templates the compiled definitions map to) is made relative to the directory of `file`.
 * Virtual IDs are opaque rather than paths, so they are kept verbatim.
 */
export type OutputSourceMapOptions = Pick<SourceMapOptions, 'file' | 'source' | 'includeContent'>;

/** The `file` and `sources` names of a processed file's source map. */
interface SourceMapNaming {
  /** The map's `file`: the base name of `options.file`, as MagicString writes it. */
  file: string | undefined;
  /** The `sources` entry for a source URL. */
  sourceName(url: string): string;
}

function sourceMapNaming(
  filePath: string,
  virtualSources: ReadonlySet<string>,
  {file, source}: OutputSourceMapOptions,
): SourceMapNaming {
  const relativize = (url: string) => (file ? relativeToFileDirectory(file, url) : url);
  const nameOf = (url: string) => (virtualSources.has(url) ? url : relativize(url));
  // An explicit `source` is a name the caller chose, which MagicString treats as a path.
  const ownName = source !== undefined ? relativize(source) : nameOf(filePath);
  return {
    file: file ? file.split(/[/\\]/).pop() : undefined,
    sourceName: (url) => (url === filePath ? ownName : nameOf(url)),
  };
}

/** Splits `p` into a normalized root (`''`, `'/'`, or uppercased `'C:'`) and collapsed segments. */
function splitNormalizedPath(p: string): {root: string; parts: string[]} {
  const normalized = p.replace(/\\/g, '/');
  let root = '';
  let rest = normalized;
  if (isAbsolutePosixOrWindowsPath(normalized)) {
    if (normalized.startsWith('/')) {
      root = '/';
      rest = normalized.slice(1);
    } else {
      root = normalized.slice(0, 2).toUpperCase();
      rest = normalized.slice(3);
    }
  }
  const parts: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..' && parts.length > 0 && parts[parts.length - 1] !== '..') {
      parts.pop();
    } else if (segment !== '..' || root === '') {
      parts.push(segment);
    }
  }
  return {root, parts};
}

/**
 * `url` relative to the directory of `file`, as MagicString computes it for its `source` option.
 * When `file` and `url` do not share a root (e.g. absolute vs. relative, different Windows drives,
 * or a relative `file` that walks above `url`'s base without a known working directory), `url` is
 * kept as is rather than producing a broken `..` path.
 */
function relativeToFileDirectory(file: string, url: string): string {
  const from = splitNormalizedPath(file);
  const to = splitNormalizedPath(url);
  if (from.root !== to.root) {
    return url;
  }
  from.parts.pop();
  let common = 0;
  while (
    common < from.parts.length &&
    common < to.parts.length &&
    from.parts[common] === to.parts[common]
  ) {
    common++;
  }
  if (from.parts[common] === '..') {
    return url;
  }
  return [...from.parts.slice(common).map(() => '..'), ...to.parts.slice(common)].join('/');
}

/**
 * The source map of a file with nothing to compile, whose output is its original text. Without
 * analysis metadata the kind of `filePath` is unknown, so it is named as a path.
 */
export function generateUnprocessedSourceMap(
  s: MagicString,
  filePath: string,
  options: OutputSourceMapOptions = {},
): SourceMap {
  const naming = sourceMapNaming(filePath, new Set(), options);
  const decoded = s.generateDecodedMap({
    includeContent: options.includeContent,
    // Disable high resolution source maps, because they use a lot of memory.
    hires: 'boundary',
  });
  return new SourceMap({...decoded, file: naming.file, sources: [naming.sourceName(filePath)]});
}

/** A piece of compiled text spliced into the output, with the printed snippets it contains. */
interface Insertion {
  /** Offset in the original file the text was inserted at. */
  position: number;
  /** Whether the text was attached to the left (`appendLeft`) or right (`appendRight`) side. */
  side: 'left' | 'right';
  text: string;
  snippets: Array<{offset: number; snippet: PrintedSnippet}>;
  /** Offset in the original file that unmapped lines in this insertion fall back to. */
  fallbackOffset: number;
}

/**
 * Produces the source map of a processed file, covering both the original text that MagicString
 * carried over and the compiled definitions spliced into it.
 *
 * MagicString can't map inside inserted text, so all compiled text must be inserted through
 * this builder. By default it claims the mapped snippets the printer produced since the previous
 * insertion (see `ExpressionPrinter.takePendingSnippets`), or accepts pre-captured snippets when
 * printing happens in an earlier pass, locates them in the inserted text, and when the map is
 * generated finds where the inserted text landed in the output.
 */
export class OutputSourceMapBuilder {
  private readonly insertions: Insertion[] = [];

  constructor(
    private readonly s: MagicString,
    private readonly printer: ExpressionPrinter,
    private readonly filePath: string,
    private readonly content: string,
    /** Source URLs (the file itself, external templates) that are virtual IDs, not paths. */
    private readonly virtualSources: ReadonlySet<string>,
  ) {}

  appendLeft(
    position: number,
    text: string,
    snippets = this.printer.takePendingSnippets(),
    fallbackOffset = position,
  ): void {
    this.s.appendLeft(position, text);
    this.record(position, 'left', text, snippets, fallbackOffset);
  }

  appendRight(
    position: number,
    text: string,
    snippets = this.printer.takePendingSnippets(),
    fallbackOffset = position,
  ): void {
    this.s.appendRight(position, text);
    this.record(position, 'right', text, snippets, fallbackOffset);
  }

  /** Generates the source map of `s.toString()`. */
  generateMap(options: OutputSourceMapOptions = {}): SourceMap {
    const output = this.s.toString();
    const naming = sourceMapNaming(this.filePath, this.virtualSources, options);
    // `file` and `source` are left out: MagicString would treat `source` as a path even for a
    // virtual ID, and the names of the other sources must be computed the same way anyway.
    const decoded = this.s.generateDecodedMap({
      includeContent: options.includeContent,
      // Disable high resolution source maps, because they use a lot of memory.
      hires: 'boundary',
    });
    const sources = [naming.sourceName(this.filePath)];
    const sourcesContent: Array<string | null> | undefined =
      decoded.sourcesContent === undefined ? undefined : [...decoded.sourcesContent];
    const mappings = decoded.mappings;

    const sourceIndex = (url: string, content: string | null): number => {
      const name = naming.sourceName(url);
      let index = sources.indexOf(name);
      if (index === -1) {
        index = sources.push(name) - 1;
        sourcesContent?.push(content);
      }
      return index;
    };

    const outputLineStarts = computeLineStarts(output);
    const ownLineStarts = this.lineStartsOf(this.content);
    const touchedLines = new Set<number>();
    const addSegment = (offset: number, source: [number, number, number]) => {
      const line = lineOf(outputLineStarts, offset);
      while (mappings.length <= line) {
        mappings.push([]);
      }
      mappings[line].push([offset - outputLineStarts[line], ...source]);
      touchedLines.add(line);
    };
    const sourceOf = (mapping: PrintedMapping): [number, number, number] => {
      const {line, column} = this.sourcePosition(mapping);
      return [sourceIndex(mapping.source, mapping.sourceContent), line, column];
    };

    const anchorByPosition = this.computeAnchors();
    for (const insertion of this.insertions) {
      const start = this.locate(
        output,
        insertion,
        anchorByPosition.get(insertion.position) ?? null,
      );
      if (start === -1) {
        continue;
      }

      const fallbackLine = lineOf(ownLineStarts, insertion.fallbackOffset);
      const fallback: [number, number, number] = [
        0,
        fallbackLine,
        insertion.fallbackOffset - ownLineStarts[fallbackLine],
      ];

      const snippetPoints: Array<{generatedOffset: number; mapping: PrintedMapping}> = [];
      for (const {offset, snippet} of insertion.snippets) {
        for (const mapping of snippet.mappings) {
          snippetPoints.push({generatedOffset: start + offset + mapping.offset, mapping});
        }
      }
      snippetPoints.sort((a, b) => a.generatedOffset - b.generatedOffset);

      // Map every non-empty inserted line so downstream composers don't emit unmapped segments
      // for synthesized code. Lines inside a multi-line snippet span inherit that span; other
      // lines fall back to `fallbackOffset`. Exact snippet mappings are added afterwards so they
      // win on equal columns in the dedupe pass below.
      const {text} = insertion;
      let activeMapping: PrintedMapping | null = null;
      let ptIdx = 0;
      for (const lineStart of computeLineStarts(text)) {
        if (lineStart >= text.length || text[lineStart] === '\n' || text[lineStart] === '\r') {
          continue;
        }
        const lineOffset = start + lineStart;
        while (ptIdx < snippetPoints.length && snippetPoints[ptIdx].generatedOffset <= lineOffset) {
          const mapping = snippetPoints[ptIdx++].mapping;
          activeMapping = mapping.isEnd ? null : mapping;
        }
        addSegment(lineOffset, activeMapping !== null ? sourceOf(activeMapping) : fallback);
      }

      for (const {generatedOffset, mapping} of snippetPoints) {
        addSegment(generatedOffset, sourceOf(mapping));
      }
    }

    for (const line of touchedLines) {
      // Stable sort keeps insertion order for equal columns, and the later segment wins below.
      const segments = mappings[line].sort((a, b) => a[0] - b[0]);
      const deduped: typeof segments = [];
      for (const segment of segments) {
        const last = deduped[deduped.length - 1];
        if (last !== undefined && last[0] === segment[0]) {
          deduped[deduped.length - 1] = segment;
        } else {
          deduped.push(segment);
        }
      }
      mappings[line] = deduped;
    }

    return new SourceMap({
      file: naming.file,
      sources,
      sourcesContent: sourcesContent as string[] | undefined,
      names: decoded.names,
      mappings,
    });
  }

  private record(
    position: number,
    side: 'left' | 'right',
    text: string,
    pendingSnippets: readonly PrintedSnippet[],
    fallbackOffset: number,
  ): void {
    const snippets: Insertion['snippets'] = [];
    let cursor = 0;
    for (const snippet of pendingSnippets) {
      // Snippets are normally concatenated in the order they were printed.
      let offset = text.indexOf(snippet.text, cursor);
      if (offset === -1) {
        offset = text.indexOf(snippet.text);
      }
      if (offset === -1) {
        // Printed for something other than this insertion (e.g. an HMR update module).
        continue;
      }
      snippets.push({offset, snippet});
      cursor = offset + snippet.text.length;
    }
    if (text.length > 0) {
      this.insertions.push({position, side, text, snippets, fallbackOffset});
    }
  }

  /**
   * Computes `s.slice(0, position).length` for each unique insertion position in a single forward
   * pass so `locate` avoids walking MagicString chunks from offset 0 per insertion.
   */
  private computeAnchors(): Map<number, number | null> {
    const anchors = new Map<number, number | null>([[0, 0]]);
    const positions = [...new Set(this.insertions.map((i) => i.position))].sort((a, b) => a - b);
    let prev = 0;
    let running = 0;
    for (const pos of positions) {
      if (pos === 0) {
        continue;
      }
      try {
        running += this.s.slice(prev, pos).length;
        prev = pos;
        anchors.set(pos, running);
      } catch {
        // `pos` ended up inside a replaced range.
        anchors.set(pos, null);
      }
    }
    return anchors;
  }

  /** Finds where an insertion's text starts in the output, or -1 if it was edited away. */
  private locate(output: string, {side, text}: Insertion, anchor: number | null): number {
    // `anchor` is `slice(0, position).length`: the output up to and including everything appended
    // to the left of `position`, so a left insertion ends at or before it and a right one starts
    // at or after it.
    if (anchor !== null) {
      if (side === 'left') {
        const start = output.lastIndexOf(text, anchor - text.length);
        if (start !== -1 && start + text.length <= anchor) {
          return start;
        }
      } else {
        const start = output.indexOf(text, anchor);
        if (start !== -1) {
          return start;
        }
      }
    }
    return output.indexOf(text);
  }

  /**
   * The line and column of a mapping in its source. Spans the compiler builds from a bare
   * offset (e.g. host bindings) carry no usable line/column, so recompute them from the file
   * content when it is available.
   */
  private sourcePosition(mapping: PrintedSnippet['mappings'][number]): {
    line: number;
    column: number;
  } {
    const content =
      mapping.source === this.filePath ? this.content : (mapping.sourceContent ?? null);
    if (content === null || mapping.sourceOffset > content.length) {
      return {line: mapping.line, column: mapping.column};
    }
    const lineStarts = this.lineStartsOf(content);
    const line = lineOf(lineStarts, mapping.sourceOffset);
    return {line, column: mapping.sourceOffset - lineStarts[line]};
  }

  private readonly lineStartsCache = new Map<string, number[]>();

  private lineStartsOf(content: string): number[] {
    let lineStarts = this.lineStartsCache.get(content);
    if (lineStarts === undefined) {
      lineStarts = computeLineStarts(content);
      this.lineStartsCache.set(content, lineStarts);
    }
    return lineStarts;
  }
}

function computeLineStarts(text: string): number[] {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) {
      lineStarts.push(i + 1);
    }
  }
  return lineStarts;
}

/** Index of the line containing `offset`, given the sorted line start offsets. */
function lineOf(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid] <= offset) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}
