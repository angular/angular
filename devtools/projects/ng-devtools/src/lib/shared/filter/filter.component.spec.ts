/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ComponentFixture, TestBed} from '@angular/core/testing';
import {By} from '@angular/platform-browser';
import {FilterComponent, FilterFnGenerator} from './filter.component';

describe('FilterComponent', () => {
  let component: FilterComponent;
  let fixture: ComponentFixture<FilterComponent>;
  const getMatchesCountEl = () => fixture.debugElement.query(By.css('.matches-count'));
  const getIconEl = () => fixture.debugElement.query(By.css('.search-icon'));
  const emitFilterEvent = (filter: string) => component.emitFilter(filter);

  beforeEach(async () => {
    fixture = TestBed.createComponent(FilterComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should render if there is a single text match', async () => {
    expect(getMatchesCountEl()).toBeFalsy();

    fixture.componentRef.setInput('matchesCount', 1);
    await fixture.whenStable();

    expect(getMatchesCountEl().nativeElement.innerText).toEqual('1 match');
  });

  it('should render if there is are multiple text matches', async () => {
    expect(getMatchesCountEl()).toBeFalsy();

    fixture.componentRef.setInput('matchesCount', 5);
    await fixture.whenStable();

    expect(getMatchesCountEl().nativeElement.innerText).toEqual('5 matches');
  });

  it('should render selected match', async () => {
    expect(getMatchesCountEl()).toBeFalsy();

    fixture.componentRef.setInput('matchesCount', 5);
    fixture.componentRef.setInput('currentMatch', 2);
    await fixture.whenStable();

    expect(getMatchesCountEl().nativeElement.innerText).toEqual('2 of 5');
  });

  it('should hide the matches count and the navigation buttons, if hideMatchesCount is set', async () => {
    fixture.componentRef.setInput('matchesCount', 5);
    fixture.componentRef.setInput('hideMatchesCount', true);
    await fixture.whenStable();

    expect(getMatchesCountEl()).toBeFalsy();
    expect(fixture.debugElement.query(By.css('.prev-next-buttons'))).toBeFalsy();
  });

  it('should render a magnifier icon by default', () => {
    expect(getIconEl().nativeElement.textContent.trim()).toEqual('search');
  });

  it('should render a filter icon', async () => {
    fixture.componentRef.setInput('iconType', 'filter');
    await fixture.whenStable();

    expect(getIconEl().nativeElement.textContent.trim()).toEqual('filter_alt');
  });

  it('should not render an icon', async () => {
    fixture.componentRef.setInput('iconType', 'no-icon');
    await fixture.whenStable();

    expect(getIconEl()).toBeFalsy();
  });

  it('should emit a default filter function that returns an empty matches array, if the filter is an empty string', () => {
    component.filter.subscribe((filterFn) => {
      const matches = filterFn('Foo Bar');

      expect(matches.length).toEqual(0);
    });

    emitFilterEvent('');
  });

  it('should emit a default filter function that returns an empty matches array, if no match', () => {
    component.filter.subscribe((filterFn) => {
      const match = filterFn('Foo Bar');

      expect(match.length).toEqual(0);
    });

    emitFilterEvent('Baz');
  });

  it('should emit a default filter function that returns match indices, if there is a match', () => {
    component.filter.subscribe((filterFn) => {
      const matches = filterFn('Foo Bar');

      expect(matches.length).toEqual(1);

      const [match] = matches;
      expect(match.startIdx).toEqual(4);
      expect(match.endIdx).toEqual(7);
    });

    emitFilterEvent('Bar');
  });

  it('should emit a default filter function that returns match indices, if there is a full match', () => {
    component.filter.subscribe((filterFn) => {
      const matches = filterFn('Foo Bar');

      expect(matches.length).toEqual(1);

      const [match] = matches;
      expect(match.startIdx).toEqual(0);
      expect(match.endIdx).toEqual(7);
    });

    emitFilterEvent('Foo Bar');
  });

  it('should emit a default filter function that returns match indices, if there is a match (case insensitive)', () => {
    component.filter.subscribe((filterFn) => {
      const matches = filterFn('Foo Bar Baz');

      expect(matches.length).toEqual(1);

      const [match] = matches;
      expect(match.startIdx).toEqual(4);
      expect(match.endIdx).toEqual(7);
    });

    emitFilterEvent('bar');
  });

  describe('Filter text', () => {
    const getInputEl = (): HTMLInputElement =>
      fixture.debugElement.query(By.css('.filter-input')).nativeElement;
    const getClearBtnEl = () => fixture.debugElement.query(By.css('.clear-btn'));

    async function typeFilter(text: string) {
      const input = getInputEl();
      input.value = text;
      input.dispatchEvent(new Event('input'));
      jasmine.clock().tick(component.debounce());
      await fixture.whenStable();
    }

    beforeEach(() => {
      jasmine.clock().uninstall();
      jasmine.clock().install();
    });

    afterEach(() => {
      jasmine.clock().uninstall();
    });

    it('should not have filter text initially', () => {
      expect(component.hasFilterText()).toBeFalse();
      expect(getClearBtnEl()).toBeFalsy();
    });

    it('should render a clear button when there is filter text, even if there are no matches', async () => {
      await typeFilter('foo');

      expect(component.hasFilterText()).toBeTrue();
      expect(component.matchesCount()).toEqual(0);
      expect(getClearBtnEl()).toBeTruthy();
    });

    it('should not have filter text when the input is emptied', async () => {
      await typeFilter('foo');
      await typeFilter('');

      expect(component.hasFilterText()).toBeFalse();
      expect(getClearBtnEl()).toBeFalsy();
    });

    it('should clear the filter on clear button click', async () => {
      const filterFnGenerator = jasmine
        .createSpy<FilterFnGenerator>('filterFnGenerator')
        .and.returnValue(() => []);
      fixture.componentRef.setInput('filterFnGenerator', filterFnGenerator);
      await fixture.whenStable();

      await typeFilter('foo');
      expect(filterFnGenerator.calls.mostRecent().args).toEqual(['foo']);

      getClearBtnEl().nativeElement.click();
      jasmine.clock().tick(component.debounce());
      await fixture.whenStable();

      expect(filterFnGenerator.calls.mostRecent().args).toEqual(['']);
      expect(getInputEl().value).toEqual('');
      expect(component.hasFilterText()).toBeFalse();
      expect(getClearBtnEl()).toBeFalsy();
    });
  });
});
