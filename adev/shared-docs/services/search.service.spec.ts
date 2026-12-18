/*!
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {TestBed} from '@angular/core/testing';
import {SearchResult} from '../interfaces';
import {ENVIRONMENT} from '../providers';
import {ALGOLIA_CLIENT, Search} from './search.service';

describe('Search', () => {
  let service: Search;
  let searchSpy: jasmine.Spy;

  beforeEach(() => {
    searchSpy = jasmine.createSpy('search');

    TestBed.configureTestingModule({
      providers: [
        Search,
        {provide: ENVIRONMENT, useValue: {algolia: {indexName: 'angular_test'}}},
        {provide: ALGOLIA_CLIENT, useValue: {search: searchSpy}},
      ],
    });

    service = TestBed.inject(Search);
  });

  it('should drop unmatched child lvl hits when the same page has a direct match', async () => {
    const hits: SearchResult[] = [
      {
        objectID: '2-overview',
        url: 'https://angular.dev/guide/aria/overview#installation',
        type: 'lvl2',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: 'Installation',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
            lvl2: {value: 'Installation', matchLevel: 'none'},
          },
        },
      },
      {
        objectID: '0-overview',
        url: 'https://angular.dev/guide/aria/overview',
        type: 'lvl1',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: null,
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
          },
        },
      },
      {
        objectID: '1-overview',
        url: 'https://angular.dev/guide/aria/overview#what-is-angular-aria',
        type: 'lvl2',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: 'What is Angular Aria?',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
            lvl2: {value: 'What is Angular <ɵ>Aria</ɵ>?', matchLevel: 'full'},
          },
        },
      },
    ];

    searchSpy.and.returnValue(Promise.resolve({results: [{hits}]}));

    const results = await service.searchWithQuery('aria');

    expect(results?.map((r) => r.url)).toEqual([
      'https://angular.dev/guide/aria/overview',
      'https://angular.dev/guide/aria/overview#what-is-angular-aria',
    ]);
  });

  it('should keep unmatched lvl hits when no direct match exists for their page', async () => {
    const hits: SearchResult[] = [
      {
        objectID: '9-tree',
        url: 'https://angular.dev/guide/aria/tree#features',
        type: 'lvl2',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Tree',
          lvl2: 'Features',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Tree', matchLevel: 'none'},
            lvl2: {value: 'Features', matchLevel: 'none'},
          },
        },
      },
      {
        objectID: '9-overview',
        url: 'https://angular.dev/guide/aria/overview#showcase',
        type: 'lvl2',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: 'Showcase',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
            lvl2: {value: 'Showcase', matchLevel: 'none'},
          },
        },
      },
    ];

    searchSpy.and.returnValue(Promise.resolve({results: [{hits}]}));

    const results = await service.searchWithQuery('aria');

    expect(results?.map((r) => r.url)).toEqual([
      'https://angular.dev/guide/aria/tree#features',
      'https://angular.dev/guide/aria/overview#showcase',
    ]);
  });

  it('should keep at most one unmatched lvl hit per page', async () => {
    const hits: SearchResult[] = [
      {
        objectID: '9-tree',
        url: 'https://angular.dev/guide/aria/tree#features',
        type: 'lvl2',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Tree',
          lvl2: 'Features',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Tree', matchLevel: 'none'},
            lvl2: {value: 'Features', matchLevel: 'none'},
          },
        },
      },
      {
        objectID: '10-tree',
        url: 'https://angular.dev/guide/aria/tree#usage',
        type: 'lvl2',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Tree',
          lvl2: 'Usage',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Tree', matchLevel: 'none'},
            lvl2: {value: 'Usage', matchLevel: 'none'},
          },
        },
      },
    ];

    searchSpy.and.returnValue(Promise.resolve({results: [{hits}]}));

    const results = await service.searchWithQuery('aria');

    expect(results?.map((r) => r.url)).toEqual(['https://angular.dev/guide/aria/tree#features']);
  });

  it('should drop content hits without a content snippet and deduplicate URLs', async () => {
    const hits: SearchResult[] = [
      {
        objectID: '1-content',
        url: 'https://angular.dev/guide/aria/overview',
        type: 'content',
        content: 'Some text',
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: null,
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {},
      },
      {
        objectID: '2-lvl1',
        url: 'https://angular.dev/guide/aria/overview',
        type: 'lvl1',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: null,
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
          },
        },
      },
      {
        objectID: '3-dup',
        url: 'https://angular.dev/guide/aria/overview',
        type: 'lvl1',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: null,
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
          },
        },
      },
    ];

    searchSpy.and.returnValue(Promise.resolve({results: [{hits}]}));

    const results = await service.searchWithQuery('aria');

    expect(results?.map((r) => r.id)).toEqual(['2-lvl1']);
  });

  it('should replace an earlier unmatched lvl hit when a direct match has the same URL', async () => {
    const hits: SearchResult[] = [
      {
        objectID: '1-unmatched-lvl2',
        url: 'https://angular.dev/guide/aria/overview#installation',
        type: 'lvl2',
        content: null,
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: 'Installation',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          hierarchy: {
            lvl1: {value: 'Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
            lvl2: {value: 'Installation', matchLevel: 'none'},
          },
        },
      },
      {
        objectID: '2-content',
        url: 'https://angular.dev/guide/aria/overview#installation',
        type: 'content',
        content: 'Install Angular Aria',
        hierarchy: {
          lvl0: 'Docs',
          lvl1: 'Angular Aria',
          lvl2: 'Installation',
          lvl3: null,
          lvl4: null,
          lvl5: null,
          lvl6: null,
        },
        _snippetResult: {
          content: {value: 'Install Angular <ɵ>Aria</ɵ>', matchLevel: 'full'},
        },
      },
    ];

    searchSpy.and.returnValue(Promise.resolve({results: [{hits}]}));

    const results = await service.searchWithQuery('aria');

    expect(results?.map((r) => r.id)).toEqual(['2-content']);
  });
});
