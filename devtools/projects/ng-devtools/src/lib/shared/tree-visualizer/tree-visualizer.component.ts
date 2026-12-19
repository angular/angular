/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  afterNextRender,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  output,
  Signal,
  OutputEmitterRef,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {
  TreeD3Node,
  TreeNode,
  TreeNodeEqualityFn,
  TreeVisualizer,
  TreeVisualizerConfig,
} from './tree-visualizer';

let instanceIdx = 0;

@Component({
  selector: 'ng-tree-visualizer',
  template: `
    <svg
      #container
      [class.panning]="panning()"
      (pointerdown)="panning.set(true)"
      (pointerup)="panning.set(false)"
      [attr.aria-labelledby]="a11yTitleId"
    >
      <title [id]="a11yTitleId">{{ this.a11yTitle() }}</title>
      <g #group></g>
    </svg>
  `,
  styleUrl: 'tree-visualizer.component.scss',
})
export class TreeVisualizerComponent<T extends TreeNode = TreeNode> {
  protected readonly container: Signal<ElementRef<any>> =
    viewChild.required<ElementRef>('container');
  protected readonly group: Signal<ElementRef<any>> = viewChild.required<ElementRef>('group');

  readonly root: InputSignal<T> = input.required<T>();
  protected readonly nodeEqualityFn: InputSignal<TreeNodeEqualityFn<T> | null> =
    input<TreeNodeEqualityFn<T> | null>(null);
  protected readonly config: InputSignal<Partial<TreeVisualizerConfig<T>> | undefined> =
    input<Partial<TreeVisualizerConfig<T>>>();
  protected readonly a11yTitle: InputSignal<string> = input.required<string>();
  protected readonly a11yTitleId: string = `tree-vis-host-${++instanceIdx}`;

  protected readonly ready: OutputEmitterRef<void> = output<void>();
  protected readonly render: OutputEmitterRef<{
    initial: boolean;
  }> = output<{initial: boolean}>();
  protected readonly nodeClick: OutputEmitterRef<TreeD3Node<T>> = output<TreeD3Node<T>>();
  protected readonly nodeMouseout: OutputEmitterRef<TreeD3Node<T>> = output<TreeD3Node<T>>();
  protected readonly nodeMouseover: OutputEmitterRef<TreeD3Node<T>> = output<TreeD3Node<T>>();

  readonly panning: WritableSignal<boolean> = signal(false);
  private readonly visualizer = signal<TreeVisualizer<T> | null>(null);

  private initialRender: boolean = true;

  constructor() {
    afterNextRender({
      write: () => this.visualizer()?.cleanup(), // Cleans up the visualization DOM
      read: () => {
        this.visualizer.set(
          new TreeVisualizer<T>(
            this.container().nativeElement,
            this.group().nativeElement,
            this.nodeEqualityFn(),
            this.config(),
          ),
        );
        this.ready.emit();
      },
    });

    effect(() => {
      this.renderGraph(this.root());
    });

    inject(DestroyRef).onDestroy(() => {
      this.visualizer()?.dispose();
    });
  }

  get svg(): HTMLElement {
    return this.container().nativeElement;
  }

  snapToRoot(scale?: number): void {
    this.visualizer()?.snapToRoot(scale);
  }

  snapToNode(node: T, scale?: number): void {
    this.visualizer()?.snapToNode(node, scale);
  }

  highlightNode(node: T | null): void {
    this.visualizer()?.highlightNode(node);
  }

  getNodeById(id: string): TreeD3Node<T> | null | undefined {
    return this.visualizer()?.getInternalNodeById(id);
  }

  private renderGraph(root: T): void {
    const visualizer = this.visualizer();
    if (!visualizer) {
      return;
    }

    visualizer.render(root);
    visualizer.onNodeClick((_, node) => this.nodeClick.emit(node));
    visualizer.onNodeMouseout((_, node) => this.nodeMouseout.emit(node));
    visualizer.onNodeMouseover((_, node) => this.nodeMouseover.emit(node));

    this.render.emit({initial: this.initialRender});
    if (this.initialRender) {
      this.initialRender = false;
    }
  }
}
