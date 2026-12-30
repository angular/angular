/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ComponentFixture, TestBed} from '@angular/core/testing';
import {ElementProfile, ProfilerFrame} from '../../../../../../../protocol';
import {Frame} from '../../../../application-environment';
import {ApplicationOperations} from '../../../../application-operations';
import {FrameManager} from '../../../../application-services/frame_manager';
import {VisualizationMode} from '../shared/visualization-mode';
import {RecordingVisualizerComponent} from './recording-visualizer.component';

function createSampleFrame(): {
  frame: ProfilerFrame;
  root: ElementProfile;
  child: ElementProfile;
} {
  const child: ElementProfile = {
    type: 'element',
    directives: [
      {
        name: 'ChildComponent',
        isComponent: true,
        isElement: false,
        changeDetection: 3,
        lifecycle: {ngOnInit: 2},
        outputs: {clicked: 1},
      },
      {
        name: 'HighlightDirective',
        isComponent: false,
        isElement: false,
        lifecycle: {ngDoCheck: 1},
        outputs: {},
      },
    ],
    children: [],
  };

  const root: ElementProfile = {
    type: 'element',
    directives: [
      {
        name: 'AppComponent',
        isComponent: true,
        isElement: false,
        changeDetection: 1,
        lifecycle: {},
        outputs: {},
      },
    ],
    children: [child],
  };

  return {
    frame: {
      source: 'click',
      duration: 7,
      directives: [root],
    },
    root,
    child,
  };
}

describe('RecordingVisualizerComponent source links', () => {
  const selectedFrame: Frame = {
    id: 0,
    name: 'top',
    url: new URL('http://localhost:4200'),
  };

  let appOperations: jasmine.SpyObj<ApplicationOperations>;
  let fixture: ComponentFixture<RecordingVisualizerComponent>;

  beforeEach(async () => {
    appOperations = jasmine.createSpyObj<ApplicationOperations>('ApplicationOperations', [
      'viewSourceFromProfiler',
    ]);

    TestBed.configureTestingModule({
      imports: [RecordingVisualizerComponent],
      providers: [
        {provide: ApplicationOperations, useValue: appOperations},
        {
          provide: FrameManager,
          useValue: {
            selectedFrame: () => selectedFrame,
          },
        },
      ],
    });

    fixture = TestBed.createComponent(RecordingVisualizerComponent);
  });

  async function selectChildNode(isImported = false): Promise<void> {
    const {frame, root, child} = createSampleFrame();
    fixture.componentRef.setInput('visualizationMode', VisualizationMode.BarGraph);
    fixture.componentRef.setInput('frame', frame);
    fixture.componentRef.setInput('changeDetection', false);
    fixture.componentRef.setInput('isImported', isImported);
    await fixture.whenStable();

    fixture.componentInstance.selectNode({
      entry: {
        label: 'ChildComponent',
        value: 6,
        original: child,
        parents: [root],
        count: 1,
      },
      position: [0, 0],
      parentHierarchy: [{name: 'AppComponent', position: [0]}],
      selectedDirectives: [
        {directive: 'ChildComponent', method: 'ngOnInit', value: 2, isLifecycleHook: true},
        {directive: 'ChildComponent', method: 'clicked', value: 1, isLifecycleHook: false},
        {directive: 'HighlightDirective', method: 'ngDoCheck', value: 1, isLifecycleHook: true},
      ],
    });
    await fixture.whenStable();
  }

  it('renders clickable links for header, directives, lifecycle hooks, and parents', async () => {
    await selectChildNode(false);

    const el = fixture.nativeElement as HTMLElement;
    const headerButton = el.querySelector('.view-source-btn') as HTMLButtonElement | null;
    expect(headerButton).not.toBeNull();
    headerButton!.click();
    expect(appOperations.viewSourceFromProfiler).toHaveBeenCalledWith(
      'ChildComponent',
      selectedFrame,
      [0, 0],
      undefined,
    );

    const tableRows = Array.from(el.querySelectorAll('ng-execution-details tbody tr'));
    expect(tableRows.length).toBe(3);

    const directiveBtn = tableRows[0].querySelector(
      'td:nth-child(1) button.source-link',
    ) as HTMLButtonElement;
    directiveBtn.click();
    expect(appOperations.viewSourceFromProfiler).toHaveBeenCalledWith(
      'ChildComponent',
      selectedFrame,
      [0, 0],
      undefined,
    );

    const hookBtn = tableRows[0].querySelector(
      'td:nth-child(2) button.source-link',
    ) as HTMLButtonElement;
    hookBtn.click();
    expect(appOperations.viewSourceFromProfiler).toHaveBeenCalledWith(
      'ChildComponent',
      selectedFrame,
      [0, 0],
      'ngOnInit',
    );

    // Non-lifecycle output row must stay plain text (no button link in Method column)
    expect(tableRows[1].querySelector('td:nth-child(2) button.source-link')).toBeNull();
    expect(tableRows[1].querySelector('td:nth-child(2)')?.textContent?.trim()).toBe('clicked');

    const parentBtn = el.querySelector('ul li button.source-link') as HTMLButtonElement;
    expect(parentBtn.textContent?.trim()).toBe('AppComponent');
    parentBtn.click();
    expect(appOperations.viewSourceFromProfiler).toHaveBeenCalledWith(
      'AppComponent',
      selectedFrame,
      [0],
      undefined,
    );
  });

  it('hides source links when viewing imported recordings', async () => {
    await selectChildNode(true);

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.view-source-btn')).toBeNull();
    expect(el.querySelectorAll('button.source-link').length).toBe(0);
    expect(el.querySelector('ul li')?.textContent?.trim()).toBe('AppComponent');
  });

  it('targets matching directive for bargraph directive entries', async () => {
    const {frame, root, child} = createSampleFrame();
    fixture.componentRef.setInput('visualizationMode', VisualizationMode.BarGraph);
    fixture.componentRef.setInput('frame', frame);
    fixture.componentRef.setInput('changeDetection', false);
    await fixture.whenStable();

    fixture.componentInstance.selectNode({
      entry: {
        label: 'HighlightDirective',
        value: 1,
        original: child,
        parents: [root],
        count: 1,
      },
      position: [0, 0],
      parentHierarchy: [{name: 'AppComponent', position: [0]}],
      selectedDirectives: [
        {directive: 'HighlightDirective', method: 'ngDoCheck', value: 1, isLifecycleHook: true},
      ],
    });
    await fixture.whenStable();

    const headerButton = fixture.nativeElement.querySelector(
      '.view-source-btn',
    ) as HTMLButtonElement | null;
    expect(headerButton).not.toBeNull();
    headerButton!.click();
    expect(appOperations.viewSourceFromProfiler).toHaveBeenCalledWith(
      'HighlightDirective',
      selectedFrame,
      [0, 0],
      undefined,
    );
  });

  it('hides source links when no frame is selected', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [RecordingVisualizerComponent],
      providers: [
        {provide: ApplicationOperations, useValue: appOperations},
        {
          provide: FrameManager,
          useValue: {
            selectedFrame: () => null,
          },
        },
      ],
    });
    fixture = TestBed.createComponent(RecordingVisualizerComponent);

    await selectChildNode(false);

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.view-source-btn')).toBeNull();
    expect(el.querySelectorAll('button.source-link').length).toBe(0);
  });
});
