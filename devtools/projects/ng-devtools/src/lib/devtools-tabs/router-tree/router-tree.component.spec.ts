/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ComponentFixture, TestBed} from '@angular/core/testing';

import {Events, MessageBus} from '../../../../../protocol';
import {ApplicationOperations} from '../../application-operations';
import {FrameManager} from '../../application-services/frame_manager';
import {Settings} from '../../application-services/settings';
import {SETTINGS_MOCK} from '../../application-services/test-utils/settings_mock';
import {RouterTreeComponent} from './router-tree.component';
import {RouterTreeView} from './router-tree-view-modes';
import {createRootRoute} from './testing-utils';
import SpyObj = jasmine.SpyObj;

// Should match the debounce of the `ng-filter` in the template.
const FILTER_DEBOUNCE = 250;

const TREE_VIZ_SELECTOR = 'ng-router-tree-viz';
const TABLE_VIZ_SELECTOR = 'ng-router-table-viz';

describe('RouterTreeComponent', () => {
  let messageBus: MessageBus<Events>;
  let applicationOperationsSpy: SpyObj<ApplicationOperations>;

  let component: RouterTreeComponent;
  let fixture: ComponentFixture<RouterTreeComponent>;
  let frameManager: FrameManager;
  let settings: Settings;

  const query = <T extends Element = HTMLElement>(selector: string): T | null =>
    fixture.nativeElement.querySelector(selector);

  const queryAll = <T extends Element = HTMLElement>(selector: string): T[] =>
    Array.from(fixture.nativeElement.querySelectorAll(selector));

  const getMatchesCount = () => query('ng-filter .matches-count')?.textContent!.trim();

  const getTablePaths = () =>
    queryAll(TABLE_VIZ_SELECTOR + ' tr[mat-row] .path-btn').map((btn) => btn.textContent!.trim());

  const getTreeNode = (label: string) =>
    queryAll(TREE_VIZ_SELECTOR + ' .node').find((node) => node.textContent!.trim() === label)!;

  async function changeView(view: RouterTreeView) {
    const select = query<HTMLSelectElement>('.header .view-selector')!;
    select.value = view;
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
  }

  async function search(text: string) {
    const input = query<HTMLInputElement>('ng-filter input')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    jasmine.clock().tick(FILTER_DEBOUNCE);
    await fixture.whenStable();
  }

  async function toggleShowFullPath() {
    query<HTMLInputElement>('#show-full-path')!.click();
    jasmine.clock().tick(FILTER_DEBOUNCE);
    await fixture.whenStable();
  }

  beforeEach(async () => {
    jasmine.clock().uninstall();
    jasmine.clock().install();

    applicationOperationsSpy = jasmine.createSpyObj<ApplicationOperations>('_appOperations', [
      'viewSourceFromRouter',
    ]);
    messageBus = jasmine.createSpyObj('MessageBus', ['on', 'emit']);
    frameManager = jasmine.createSpyObj('FrameManager', ['selectedFrame']);

    TestBed.configureTestingModule({
      imports: [RouterTreeComponent],
      providers: [
        {provide: ApplicationOperations, useValue: applicationOperationsSpy},
        {provide: MessageBus, useValue: messageBus},
        {provide: FrameManager, useValue: frameManager},
        SETTINGS_MOCK,
      ],
    });

    settings = TestBed.inject(Settings);
    fixture = TestBed.createComponent(RouterTreeComponent);
    fixture.componentRef.setInput('routes', [createRootRoute()]);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    jasmine.clock().uninstall();
  });

  describe('router tree apis supported', () => {
    beforeEach(async () => {
      fixture.componentRef.setInput('routerDebugApiSupport', true);
      await fixture.whenStable();
    });

    it('should create', () => {
      expect(component).toBeTruthy();
    });

    it('should call application operations viewSourceFromRouter', () => {
      component.viewSourceFromRouter('routeActiveGuard', 'guard');
      expect(applicationOperationsSpy.viewSourceFromRouter).toHaveBeenCalledTimes(1);
      expect(applicationOperationsSpy.viewSourceFromRouter).toHaveBeenCalledWith(
        'routeActiveGuard',
        'guard',
        frameManager.selectedFrame()!,
      );
    });

    it('should call application operations viewComponentSource', () => {
      component.viewComponentSource('HomeComponent');
      expect(applicationOperationsSpy.viewSourceFromRouter).toHaveBeenCalledTimes(1);
      expect(applicationOperationsSpy.viewSourceFromRouter).toHaveBeenCalledWith(
        'HomeComponent',
        'component',
        frameManager.selectedFrame()!,
      );
    });

    it('should call emit navigateRoute', () => {
      component.navigateRoute({
        data: {
          path: '/home',
        },
      });
      expect(messageBus.emit).toHaveBeenCalledTimes(1);
      expect(messageBus.emit).toHaveBeenCalledWith('navigateRoute', ['/home']);
    });

    describe('view modes', () => {
      it('should render the tree view by default', () => {
        expect(query<HTMLSelectElement>('.header select')!.value).toEqual(RouterTreeView.Tree);
        expect(query(TREE_VIZ_SELECTOR)).toBeTruthy();
        expect(query(TABLE_VIZ_SELECTOR)).toBeNull();
        expect(query('.show-full-path')).toBeTruthy();
        expect(query('.legend')).toBeTruthy();
      });

      it('should switch to the table view', async () => {
        await changeView(RouterTreeView.Table);

        expect(settings.routerTreeView()).toEqual(RouterTreeView.Table);
        expect(query(TABLE_VIZ_SELECTOR)).toBeTruthy();
        expect(query(TREE_VIZ_SELECTOR)).toBeNull();
        expect(query('.show-full-path')).toBeNull();
        expect(query('.legend')).toBeNull();
      });

      it('should switch back to the tree view', async () => {
        await changeView(RouterTreeView.Table);
        await changeView(RouterTreeView.Tree);

        expect(settings.routerTreeView()).toEqual(RouterTreeView.Tree);
        expect(query(TREE_VIZ_SELECTOR)).toBeTruthy();
        expect(query(TABLE_VIZ_SELECTOR)).toBeNull();
      });

      it('should render the view stored in the settings', async () => {
        settings.routerTreeView.set(RouterTreeView.Table);
        await fixture.whenStable();

        expect(query<HTMLSelectElement>('.header select')!.value).toEqual(RouterTreeView.Table);
        expect(query(TABLE_VIZ_SELECTOR)).toBeTruthy();
        expect(query(TREE_VIZ_SELECTOR)).toBeNull();
      });
    });

    describe('search', () => {
      it('should search the paths relative to the parent route in the tree view', async () => {
        await search('users');

        // Matches only `/users` since `/users/:id` is rendered as `/:id`.
        expect(getMatchesCount()).toEqual('1 of 1');
      });

      it('should search the full paths in the tree view, if "Show full path" is enabled', async () => {
        await toggleShowFullPath();
        await search('users');

        expect(getMatchesCount()).toEqual('1 of 2');
      });

      it('should highlight the current match in the tree view and navigate between matches', async () => {
        await toggleShowFullPath();
        await search('users');

        const getHighlightedNodes = () =>
          queryAll(TREE_VIZ_SELECTOR + ' .node.highlighted').map((n) => n.textContent!.trim());

        expect(getMatchesCount()).toEqual('1 of 2');
        expect(getHighlightedNodes()).toEqual(['/users']);

        query<HTMLButtonElement>('ng-filter .next-btn')!.click();
        await fixture.whenStable();

        expect(getMatchesCount()).toEqual('2 of 2');
        expect(getHighlightedNodes()).toEqual(['/users/:id']);

        query<HTMLButtonElement>('ng-filter .next-btn')!.click();
        await fixture.whenStable();

        expect(getMatchesCount()).toEqual('1 of 2');
        expect(getHighlightedNodes()).toEqual(['/users']);
      });

      it('should render only the matching routes in the table view', async () => {
        await changeView(RouterTreeView.Table);
        await search('users');

        expect(getTablePaths()).toEqual(jasmine.arrayWithExactContents(['/users', '/users/:id']));
      });

      it('should not render the matches count in the table view', async () => {
        await changeView(RouterTreeView.Table);
        await search('users');

        expect(getMatchesCount()).toBeUndefined();
      });

      it('should render all routes in the table view when the search is cleared', async () => {
        await changeView(RouterTreeView.Table);
        await search('users');
        await search('');

        expect(getTablePaths().length).toEqual(5);
      });

      it('should clear the search when the view changes', async () => {
        await search('users');
        expect(getMatchesCount()).toEqual('1 of 1');

        await changeView(RouterTreeView.Table);
        jasmine.clock().tick(FILTER_DEBOUNCE);
        await fixture.whenStable();

        expect(query<HTMLInputElement>('ng-filter input')!.value).toEqual('');
        expect(getTablePaths().length).toEqual(5);
      });
    });

    describe('route selection', () => {
      it('should render the details of a route selected in the tree view', async () => {
        expect(query('.side-pane')).toBeNull();

        getTreeNode('/users').dispatchEvent(new MouseEvent('click', {bubbles: true}));
        await fixture.whenStable();

        expect(query('.side-pane')?.textContent).toContain('UsersComponent');
      });

      it('should render the details of a route selected in the table view', async () => {
        await changeView(RouterTreeView.Table);
        expect(query('.side-pane')).toBeNull();

        queryAll<HTMLButtonElement>(TABLE_VIZ_SELECTOR + ' .path-btn')
          .find((btn) => btn.textContent!.trim() === '/users/:id')!
          .click();
        await fixture.whenStable();

        expect(query('.side-pane')?.textContent).toContain('UserDetailsComponent');
      });

      it('should close the details of the selected route when the view changes', async () => {
        getTreeNode('/users').dispatchEvent(new MouseEvent('click', {bubbles: true}));
        await fixture.whenStable();
        expect(query('.side-pane')).toBeTruthy();

        await changeView(RouterTreeView.Table);

        expect(query('.side-pane')).toBeNull();
      });
    });
  });

  describe('router tree apis not supported', () => {
    beforeEach(async () => {
      fixture.componentRef.setInput('routerDebugApiSupport', false);
      await fixture.whenStable();
    });

    it('should show unsupported version message when routerDebugApiSupport is false', async () => {
      fixture.componentRef.setInput('routerDebugApiSupport', false);
      await fixture.whenStable();

      const unsupportedMsg = fixture.nativeElement.querySelector('.unsupported-version');
      expect(unsupportedMsg).toBeTruthy();
      expect(unsupportedMsg.textContent).toContain(
        'Router tree visualization is available for Angular applications using the latest Angular 20.3.5 release and above.',
      );
    });
  });
});
