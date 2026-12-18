/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  afterRenderEffect,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Renderer2,
  Signal,
  viewChild,
} from '@angular/core';
import {DecimalPipe, DOCUMENT} from '@angular/common';

import {MatIcon} from '@angular/material/icon';
import {MatTooltip} from '@angular/material/tooltip';

import {FlatNode} from '../component-data-source';
import {
  getDirectivesArrayString,
  getFullNodeNameString,
  matchesDirectiveOrComponentId,
} from '../directive-forest-utils';
import {BlockType} from '../../../../shared/utils/control-flow';
import {APP_DATA} from '../../../../application-providers/app_data';
import {
  CdElementData,
  ForLoopBlock,
  DeferBlock,
  ControlFlowBlock,
} from '../../../../../../../protocol';
import {ExpansionModel} from '../expansion-model';

const PADDING_LEFT_STEP = 15; // px

export type NodeTextMatch = {
  startIdx: number;
  endIdx: number;
};

@Component({
  selector: 'ng-tree-node',
  templateUrl: './tree-node.component.html',
  styleUrls: ['./tree-node.component.scss'],
  imports: [MatIcon, MatTooltip, DecimalPipe],
  host: {
    '[style.padding-left]': 'paddingLeft()',
    '[class.selected]': 'isSelected',
    '[class.highlighted]': 'isHighlighted',
    '[class.new-node]': 'node().newItem',
    '[class.static]': 'node().static',
    '(click)': 'selectNode.emit(this.node())',
    '(dblclick)': 'selectDomElement.emit(this.node())',
    '(mouseenter)': 'highlightNode.emit(this.node())',
    '(mouseleave)': 'removeHighlight.emit()',
  },
})
export class TreeNodeComponent {
  private readonly renderer = inject(Renderer2);
  private readonly doc = inject(DOCUMENT);
  private readonly appData = inject(APP_DATA);

  protected readonly BlockType: {
    isDeferBlock(node: ControlFlowBlock | null): node is DeferBlock;
    isForLoopBlock(node: ControlFlowBlock | null): node is ForLoopBlock;
  } = BlockType;

  protected readonly nodeName: Signal<ElementRef<any>> = viewChild.required<ElementRef>('nodeName');

  protected readonly node: InputSignal<FlatNode> = input.required<FlatNode>();
  protected readonly selectedNode: InputSignal<FlatNode | null> = input.required<FlatNode | null>();
  protected readonly highlightedId: InputSignal<number | null> = input.required<number | null>();
  protected readonly expansionModel: InputSignal<ExpansionModel<FlatNode>> =
    input.required<ExpansionModel<FlatNode>>();
  protected readonly textMatches: InputSignal<NodeTextMatch[]> = input<NodeTextMatch[]>([]);
  protected readonly nodeCdData: InputSignal<CdElementData | undefined> = input<CdElementData>();

  protected readonly selectNode: OutputEmitterRef<FlatNode> = output<FlatNode>();
  protected readonly selectDomElement: OutputEmitterRef<FlatNode> = output<FlatNode>();
  protected readonly highlightNode: OutputEmitterRef<FlatNode> = output<FlatNode>();
  protected readonly removeHighlight: OutputEmitterRef<void> = output<void>();

  protected readonly paddingLeft: Signal<string> = computed(
    () => (this.node().level + 1) * PADDING_LEFT_STEP + 'px',
  );
  protected readonly isElement: Signal<boolean | null> = computed(() => {
    const cmp = this.node().original.component;
    return cmp && cmp.isElement;
  });
  protected readonly directivesArrayString: Signal<string> = computed(() =>
    getDirectivesArrayString(this.node()),
  );

  protected readonly changeDetection: Signal<'OnPush' | 'Eager' | undefined> = computed(() => {
    const cd = this.node().changeDetection;
    const majorVer = this.appData().majorVersion;

    // Based on the client app framework and version, we show the non-default
    // change detection strategy:
    // - Show "OnPush" or ACX
    // - Show "OnPush" for Angular pre-v22
    // - Show "Eager" for Angular v22+ (or v0)
    if (cd === 'acx-on-push' || (0 < majorVer && majorVer < 22 && cd === 'ng-on-push')) {
      return 'OnPush';
    }
    if ((majorVer >= 22 || majorVer === 0) && cd === 'ng-eager') {
      return 'Eager';
    }

    return undefined;
  });

  private readonly nodeNameString = computed(() => getFullNodeNameString(this.node()));

  private matchedText: HTMLElement | null = null;

  protected readonly FPS_60: number = 1000 / 60;

  constructor() {
    afterRenderEffect({write: () => this.handleMatchedText()});
  }

  protected get isSelected(): boolean {
    const selectedNode = this.selectedNode();
    return !!selectedNode && selectedNode.id === this.node().id;
  }

  protected get isHighlighted(): boolean {
    return matchesDirectiveOrComponentId(this.node(), this.highlightedId());
  }

  private handleMatchedText() {
    if (this.matchedText) {
      this.renderer.removeChild(this.nodeName().nativeElement, this.matchedText);
      this.matchedText = null;
    }

    const textMatches = this.textMatches();
    if (textMatches.length) {
      this.buildMatchedTextElement(textMatches);
    }
  }

  private buildMatchedTextElement(textMatches: NodeTextMatch[]) {
    const matchedText = this.renderer.createElement('span');
    this.renderer.addClass(matchedText, 'matched-text');

    const name = this.nodeNameString();
    let lastMatchEndIdx = 0;

    for (const {startIdx, endIdx} of textMatches) {
      if (lastMatchEndIdx < startIdx) {
        // Filler/non-marked text
        this.appendText(matchedText, name.slice(lastMatchEndIdx, startIdx), false);
      }
      this.appendText(matchedText, name.slice(startIdx, endIdx), true);
      lastMatchEndIdx = endIdx;
    }

    this.matchedText = matchedText;
    this.renderer.appendChild(this.nodeName().nativeElement, this.matchedText);
  }

  private appendText(parent: HTMLElement, text: string, markedText = false) {
    let textNode: Element | Text;
    if (!markedText) {
      textNode = this.doc.createTextNode(text);
    } else {
      textNode = this.renderer.createElement('mark');
      textNode.textContent = text;
    }
    this.renderer.appendChild(parent, textNode);
  }
}
