/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  DirectiveProfile,
  ElementProfile,
  type ProfilerFrame,
} from '../../../../../../../../protocol';

import {RecordFormatter} from '../record-formatter';

export interface BargraphNode {
  parents: ElementProfile[];
  value: number;
  label: string;
  original: ElementProfile;
  count: number; // number of merged nodes with the same label
  directives?: DirectiveProfile[];
}

export class BarGraphFormatter extends RecordFormatter<BargraphNode[]> {
  cache: WeakMap<object, any> = new WeakMap();

  override formatFrame(frame: ProfilerFrame): BargraphNode[] {
    if (this.cache.has(frame)) {
      return this.cache.get(frame);
    }

    const result: BargraphNode[] = [];
    this.addFrame(result, frame.directives);
    // Remove nodes with 0 value.
    const nodesWithValue = result.filter((element) => element.value > 0);

    // Merge nodes with the same label.
    const uniqueBarGraphNodes: {[key: string]: BargraphNode} = {};
    nodesWithValue.forEach((node) => {
      if (uniqueBarGraphNodes[node.label] === undefined) {
        uniqueBarGraphNodes[node.label] = {
          label: node.label,
          value: node.value,
          original: node.original,
          directives: [...node.original.directives],
          parents: [...node.parents],
          count: 1,
        };
      } else {
        // sum values of merged nodes
        uniqueBarGraphNodes[node.label].value += node.value;
        // merge directives of merged nodes
        uniqueBarGraphNodes[node.label].directives!.push(...node.original.directives);
        // keep parent hierarchy only when merged instances share the same chain of names
        if (!haveSameParentHierarchy(uniqueBarGraphNodes[node.label].parents, node.parents)) {
          uniqueBarGraphNodes[node.label].parents = [];
        }
        // increment count of merged nodes with the same label
        uniqueBarGraphNodes[node.label].count++;
      }
    });

    // Sort nodes by value.
    const out = Object.values(uniqueBarGraphNodes).sort((a, b) => b.value - a.value);
    this.cache.set(frame, out);
    return out;
  }

  override addFrame(
    nodes: BargraphNode[],
    elements: ElementProfile[],
    parents: ElementProfile[] = [],
  ): number {
    let timeSpent = 0;
    elements.forEach((element) => {
      // Possibly undefined because of the insertion on the backend.
      if (!element) {
        console.error('Unable to insert undefined element');
        return;
      }

      timeSpent += this.addFrame(nodes, element.children, parents.concat(element));
      timeSpent += super.getValue(element);

      element.directives.forEach((dir) => {
        const innerNode: BargraphNode = {
          parents,
          value: super.getDirectiveValue(dir),
          label: dir.name,
          original: element,
          count: 1,
        };
        nodes.push(innerNode);
      });
    });
    return timeSpent;
  }
}

function getPrimaryDirectiveName(element: ElementProfile): string | null {
  return (element.directives.find((d) => d.isComponent) ?? element.directives[0])?.name ?? null;
}

function getNamedParentChain(parents: ElementProfile[]): string[] {
  const names: string[] = [];
  for (const parent of parents) {
    const name = getPrimaryDirectiveName(parent);
    if (name !== null) {
      names.push(name);
    }
  }
  return names;
}

function haveSameParentHierarchy(a: ElementProfile[], b: ElementProfile[]): boolean {
  const chainA = getNamedParentChain(a);
  const chainB = getNamedParentChain(b);
  if (chainA.length !== chainB.length) {
    return false;
  }
  for (let i = 0; i < chainA.length; i++) {
    if (chainA[i] !== chainB[i]) {
      return false;
    }
  }
  return true;
}
