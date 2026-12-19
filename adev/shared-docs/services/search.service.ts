/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  InjectionToken,
  Provider,
  ResourceRef,
  Resource,
  Service,
  WritableSignal,
  debounced,
  inject,
  linkedSignal,
  resource,
  signal,
} from '@angular/core';
import {
  SearchResult as AlgoliaSearchResult,
  LiteClient,
  SearchResponses,
  liteClient as algoliasearch,
} from 'algoliasearch/lite';
import type {Environment, SearchResult, SearchResultItem, SnippetResult} from '../interfaces/index';
import {ENVIRONMENT} from '../providers/index';

const SEARCH_DELAY = 200;
// Maximum number of facet values to return for each facet during a regular search.
const MAX_VALUE_PER_FACET = 5;

export const ALGOLIA_CLIENT: InjectionToken<LiteClient> = new InjectionToken<LiteClient>(
  'Search service',
);

export const provideAlgoliaSearchClient = (config: Environment): Provider => {
  return {
    provide: ALGOLIA_CLIENT,
    useFactory: () => algoliasearch(config.algolia.appId, config.algolia.apiKey),
  };
};

@Service()
export class Search {
  readonly searchQuery: WritableSignal<string> = signal('');

  private readonly config = inject(ENVIRONMENT);
  private readonly client = inject(ALGOLIA_CLIENT);

  debounceParams: Resource<string> = debounced(this.searchQuery, SEARCH_DELAY);

  readonly resultsResource: ResourceRef<SearchResultItem[] | undefined> = resource({
    params: () => this.debounceParams.value() || undefined, // coerces empty string to undefined
    loader: async ({params}) => this.searchWithQuery(params),
  });

  readonly searchResults: WritableSignal<SearchResultItem[]> = linkedSignal<
    SearchResultItem[] | undefined,
    SearchResultItem[]
  >({
    source: this.resultsResource.value,
    computation: (next, prev) => (!next && this.searchQuery() ? prev?.value : next) ?? [],
  });

  readonly emptyState: WritableSignal<'start' | 'no-results'> = linkedSignal<
    {query: string; pending: boolean},
    'start' | 'no-results'
  >({
    source: () => ({
      query: this.searchQuery(),
      pending:
        this.searchQuery() !== this.debounceParams.value() || this.resultsResource.isLoading(),
    }),
    computation: ({query, pending}, prev) => {
      if (!query) {
        return 'start';
      }
      return pending ? (prev?.value ?? 'start') : 'no-results';
    },
  });

  private getUniqueSearchResultItems(items: SearchResult[]): SearchResult[] {
    const uniqueUrls = new Set<string>();
    const matchedPageUrls = new Set<string>();
    const fallbackByPage = new Map<string, SearchResult>();
    const results: SearchResult[] = [];

    for (const item of items) {
      if (!item.url || typeof item.url !== 'string' || uniqueUrls.has(item.url)) {
        continue;
      }

      if (item.type === 'content' && !item._snippetResult.content) {
        continue;
      }

      const baseUrl = getBaseUrl(item.url);
      const isUnmatchedLevelHit =
        item.type.startsWith('lvl') &&
        item._snippetResult.hierarchy?.[item.type as 'lvl1']?.matchLevel === 'none';

      // Drop child lvl* hits whose own heading did not match when another hit
      // for the same page already matched directly (e.g. a lvl1 match returning
      // all of its lvl2/lvl3 children). If no direct match for that page is
      // present in the results, keep at most one hit for the page rather than
      // discarding it completely.
      if (isUnmatchedLevelHit) {
        if (matchedPageUrls.has(baseUrl) || fallbackByPage.has(baseUrl)) {
          continue;
        }
        fallbackByPage.set(baseUrl, item);
      } else {
        matchedPageUrls.add(baseUrl);
        const fallback = fallbackByPage.get(baseUrl);
        if (fallback) {
          results.splice(results.indexOf(fallback), 1);
          fallbackByPage.delete(baseUrl);
        }
        uniqueUrls.add(item.url);
      }

      results.push(item);
    }

    return results;
  }

  private parseResult(response: SearchResponses<unknown>): SearchResultItem[] | undefined {
    if (!response) {
      return;
    }

    const result: AlgoliaSearchResult = response.results[0];
    if (!result || !('hits' in result)) {
      return;
    }

    const items = result.hits as unknown as SearchResult[];

    return this.getUniqueSearchResultItems(items).map((hitItem: SearchResult): SearchResultItem => {
      const content = hitItem._snippetResult.content;
      const hierarchy = hitItem._snippetResult.hierarchy;
      const category = hitItem.hierarchy?.lvl0 ?? null;

      const lvl1Value = hierarchy?.lvl1?.value || hitItem.hierarchy?.lvl1;

      const sublabelSnippet = this.getBestSnippetForMatch(hitItem);

      // If no lvl1, promote sublabel to label to avoid empty titles
      const label = lvl1Value || sublabelSnippet || '';

      const hasSubLabel = lvl1Value && (hierarchy?.lvl2 || hierarchy?.lvl3 || hierarchy?.lvl4);

      return {
        id: hitItem.objectID,
        type: hitItem.hierarchy.lvl0 === 'Tutorials' ? 'code' : 'doc',
        url: hitItem.url,

        labelHtml: this.parseLabelToHtml(label),
        subLabelHtml: this.parseLabelToHtml(hasSubLabel ? sublabelSnippet : null),
        contentHtml: content ? this.parseLabelToHtml(content.value) : null,
        package: category === 'Reference' ? extractPackageNameFromUrl(hitItem.url) : null,

        category: hitItem.hierarchy?.lvl0 ?? null,
      };
    });
  }

  private getBestSnippetForMatch(result: SearchResult): string {
    const hierarchy = result._snippetResult.hierarchy;
    if (hierarchy === undefined) {
      return '';
    }

    // return the most specific subheader match
    if (matched(hierarchy.lvl4)) {
      return hierarchy.lvl4!.value;
    }
    if (matched(hierarchy.lvl3)) {
      return hierarchy.lvl3!.value;
    }
    if (matched(hierarchy.lvl2)) {
      return hierarchy.lvl2!.value;
    }
    // if no subheader matched the query, fall back to just returning the most specific one
    return hierarchy.lvl3?.value ?? hierarchy.lvl2?.value ?? '';
  }

  /**
   * Returns an HTML string with marked text for the matches
   */
  private parseLabelToHtml(label: string | null): string | null {
    if (label === null) {
      return null;
    }

    const parts: Array<{highlight: boolean; text: string}> = [];
    while (label.indexOf('<ɵ>') !== -1) {
      const beforeMatch = label.substring(0, label.indexOf('<ɵ>'));
      const match = label.substring(label.indexOf('<ɵ>') + 3, label.indexOf('</ɵ>'));
      parts.push({highlight: false, text: beforeMatch});
      parts.push({highlight: true, text: match});
      label = label.substring(label.indexOf('</ɵ>') + 4);
    }
    parts.push({highlight: false, text: label});

    return parts
      .map((part) => {
        return part.highlight ? `<mark>${part.text}</mark>` : `<span>${part.text}</span>`;
      })
      .join('');
  }

  public searchWithQuery(query: string): Promise<SearchResultItem[] | undefined> {
    return this.client
      .search([
        {
          indexName: this.config.algolia.indexName,
          params: {
            query: query,
            maxValuesPerFacet: MAX_VALUE_PER_FACET,
            attributesToRetrieve: [
              'hierarchy.lvl0',
              'hierarchy.lvl1',
              'hierarchy.lvl2',
              'hierarchy.lvl3',
              'hierarchy.lvl4',
              'hierarchy.lvl5',
              'hierarchy.lvl6',
              'content',
              'type',
              'url',
            ],
            hitsPerPage: 20,
            snippetEllipsisText: '…',
            highlightPreTag: '<ɵ>',
            highlightPostTag: '</ɵ>',
            attributesToHighlight: [],
            attributesToSnippet: [
              'hierarchy.lvl1:10',
              'hierarchy.lvl2:10',
              'hierarchy.lvl3:10',
              'hierarchy.lvl4:10',
              'hierarchy.lvl5:10',
              'hierarchy.lvl6:10',
              'content:10',
            ],
          },
          type: 'default',
        },
      ])
      .then((response: SearchResponses<unknown>) => {
        return this.parseResult(response);
      });
  }
}

function matched(snippet: SnippetResult | undefined): boolean {
  return snippet?.matchLevel !== undefined && snippet.matchLevel !== 'none';
}

function getBaseUrl(url: string): string {
  const hashIndex = url.indexOf('#');
  return hashIndex === -1 ? url : url.slice(0, hashIndex);
}

function extractPackageNameFromUrl(url: string): string | null {
  const extractedSegment = url.match(/\/api\/(.*)\/.*#?/);
  if (extractedSegment == null) {
    return null;
  }
  return `<code>@angular/${extractedSegment[1]}</code>`;
}
