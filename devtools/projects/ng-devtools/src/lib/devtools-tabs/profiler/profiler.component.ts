/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Component, DestroyRef, inject, signal, WritableSignal} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {MatDialog} from '@angular/material/dialog';
import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';
import {MatProgressBar} from '@angular/material/progress-bar';
import {Events, MessageBus, ProfilerFrame} from '../../../../../protocol';
import {Subject} from 'rxjs';

import {FileApiService} from './file-api-service';
import {ProfilerImportDialogComponent} from './profiler-import-dialog/profiler-import-dialog.component';
import {RecordingTimelineComponent} from './recording-timeline/recording-timeline.component';
import {ButtonComponent} from '../../shared/button/button.component';

type State = 'idle' | 'recording' | 'visualizing';

const SUPPORTED_VERSIONS = [1];
const PROFILER_VERSION = 1;

@Component({
  selector: 'ng-profiler',
  templateUrl: './profiler.component.html',
  styleUrls: ['./profiler.component.scss'],
  imports: [MatTooltip, MatIcon, RecordingTimelineComponent, ButtonComponent, MatProgressBar],
})
export class ProfilerComponent {
  readonly state: WritableSignal<State> = signal<State>('idle');
  readonly isImported: WritableSignal<boolean> = signal<boolean>(false);
  stream: Subject<ProfilerFrame[]> = new Subject<ProfilerFrame[]>();

  // We collect this buffer so we can have it available for export.
  private buffer: ProfilerFrame[] = [];

  private fileApiService = inject(FileApiService);
  private messageBus = inject<MessageBus<Events>>(MessageBus);
  public dialog: MatDialog = inject(MatDialog);

  constructor() {
    // `FileApiService` is provided in root and outlives this component, which is destroyed and
    // recreated when another frame is inspected.
    this.fileApiService.uploadedData.pipe(takeUntilDestroyed()).subscribe((importedFile) => {
      if (importedFile.error) {
        console.error('Could not process uploaded file');
        console.error(importedFile.error);

        const errorMessage =
          importedFile.error instanceof Error
            ? `${importedFile.error.name}: ${importedFile.error.message}`
            : JSON.stringify(importedFile.error);

        this.dialog.open(ProfilerImportDialogComponent, {
          width: '600px',
          data: {status: 'ERROR', errorMessage},
        });

        return;
      }

      if (!SUPPORTED_VERSIONS.includes(importedFile.version)) {
        const processDataDialog = this.dialog.open(ProfilerImportDialogComponent, {
          width: '600px',
          data: {
            importedVersion: importedFile.version,
            profilerVersion: PROFILER_VERSION,
            status: 'INVALID_VERSION',
          },
        });

        processDataDialog.afterClosed().subscribe((result) => {
          if (result) {
            this.isImported.set(true);
            this.state.set('visualizing');
            this.buffer = importedFile.buffer;
            setTimeout(() => this.stream.next(importedFile.buffer));
          }
        });
      } else {
        this.isImported.set(true);
        this.state.set('visualizing');
        this.buffer = importedFile.buffer;
        setTimeout(() => this.stream.next(importedFile.buffer));
      }
    });

    const unlistenProfilerResults = this.messageBus.on('profilerResults', (remainingRecords) => {
      if (remainingRecords.duration > 0 && remainingRecords.source) {
        this.stream.next([remainingRecords]);
        this.buffer.push(remainingRecords);
      }
    });

    const unlistenProfilerChunk = this.messageBus.on(
      'sendProfilerChunk',
      (chunkOfRecords: ProfilerFrame) => {
        this.stream.next([chunkOfRecords]);
        this.buffer.push(chunkOfRecords);
      },
    );

    inject(DestroyRef).onDestroy(() => {
      unlistenProfilerResults();
      unlistenProfilerChunk();
    });
  }

  startRecording(): void {
    this.isImported.set(false);
    this.state.set('recording');
    this.messageBus.emit('startProfiling');
  }

  stopRecording(): void {
    this.state.set('visualizing');
    this.messageBus.emit('stopProfiling');
    this.stream.complete();
  }

  exportProfilerResults(): void {
    const fileToExport = {
      version: PROFILER_VERSION,
      buffer: this.buffer,
    };
    this.fileApiService.saveObjectAsJSON(fileToExport);
  }

  importProfilerResults(event: Event): void {
    this.fileApiService.publishFileUpload(event);
  }

  discardRecording(): void {
    this.stream = new Subject<ProfilerFrame[]>();
    this.isImported.set(false);
    this.state.set('idle');
    this.buffer = [];
  }
}
