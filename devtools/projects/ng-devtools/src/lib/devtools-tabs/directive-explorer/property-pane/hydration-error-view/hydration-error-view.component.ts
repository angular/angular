/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  Component,
  computed,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
} from '@angular/core';
import {MatIcon} from '@angular/material/icon';
import {MatToolbar} from '@angular/material/toolbar';
import {MatTooltip} from '@angular/material/tooltip';
import {HydrationStatus} from '../../../../../../../protocol';
import {ButtonComponent} from '../../../../shared/button/button.component';
import {DocsRefButtonComponent} from '../../../../shared/docs-ref-button/docs-ref-button.component';

const AT_THIS_LOCATION_MARKER = '<-- AT THIS LOCATION';
const ERROR_CODE_PATTERN = /^NG\d+$/;

export type HydrationDocsKey = 'hydration' | 'NG0500' | 'NG0501' | 'NG0502';
const HYDRATION_ERROR_DOCS: ReadonlySet<string> = new Set<HydrationDocsKey>([
  'NG0500',
  'NG0501',
  'NG0502',
]);

export type MismatchedHydrationStatus = Extract<HydrationStatus, {status: 'mismatched'}>;

export interface SnippetLine {
  text: string;
  highlighted: boolean;
}

function splitSnippetLines(details: string | null): SnippetLine[] {
  if (!details) {
    return [];
  }
  return details
    .replace(/\n+$/, '')
    .split('\n')
    .map((text) => ({
      text,
      highlighted: text.includes(AT_THIS_LOCATION_MARKER),
    }));
}

@Component({
  selector: 'ng-hydration-error-view',
  templateUrl: './hydration-error-view.component.html',
  styleUrls: ['./hydration-error-view.component.scss', '../styles/view-tab.scss'],
  imports: [MatToolbar, MatIcon, MatTooltip, ButtonComponent, DocsRefButtonComponent],
})
export class HydrationErrorViewComponent {
  readonly hydration: InputSignal<MismatchedHydrationStatus> =
    input.required<MismatchedHydrationStatus>();

  readonly inspectDomNode: OutputEmitterRef<void> = output<void>();
  readonly logDomNode: OutputEmitterRef<void> = output<void>();
  readonly highlightDomNode: OutputEmitterRef<void> = output<void>();
  readonly unhighlightDomNode: OutputEmitterRef<void> = output<void>();

  protected readonly errorCode: Signal<string | null> = computed(() => {
    const code = this.hydration().errorCode;
    return code && ERROR_CODE_PATTERN.test(code) ? code : null;
  });

  protected readonly docsKey: Signal<HydrationDocsKey> = computed<HydrationDocsKey>(() => {
    const code = this.errorCode();
    return code && HYDRATION_ERROR_DOCS.has(code) ? (code as HydrationDocsKey) : 'hydration';
  });

  protected readonly inspectLabel: Signal<string> = computed(() => {
    const status = this.hydration();
    if (!status.hasActualNode) {
      return 'Inspect host';
    }
    return status.isParentFallback ? 'Inspect parent' : 'Inspect DOM node';
  });

  protected readonly inspectTooltip: Signal<string> = computed(() => {
    const status = this.hydration();
    if (!status.hasActualNode) {
      return 'Reveal component host element in the Elements panel';
    }
    return status.isParentFallback
      ? 'Reveal parent element of the missing node in the Elements panel'
      : 'Reveal mismatched DOM node in the Elements panel';
  });

  protected readonly logTooltip: Signal<string> = computed(() => {
    const status = this.hydration();
    if (!status.hasActualNode) {
      return 'Log component host element to the console';
    }
    return status.isParentFallback
      ? 'Log parent element of the missing node to the console'
      : 'Log mismatched DOM node to the console';
  });

  protected readonly expectedLines: Signal<SnippetLine[]> = computed(() =>
    splitSnippetLines(this.hydration().expectedNodeDetails),
  );

  protected readonly actualLines: Signal<SnippetLine[]> = computed(() =>
    splitSnippetLines(this.hydration().actualNodeDetails),
  );
}
