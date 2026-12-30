/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {DirectiveProfile, ElementPosition, ElementProfile} from '../../../../../../../../protocol';
import {ParentHierarchyItem, SelectedDirective} from '../recording-visualizer-types';

const ignore = /^([A-Z]|listener|\d|listener)/;

const formatOutput = (outputName: string) => {
  const parts = outputName.split('_');
  const output: string[] = [];
  let idx = parts.length;
  while (idx >= 0) {
    idx--;
    if (ignore.test(parts[idx]) && parts[idx] !== 'HostBindingHandler') {
      continue;
    }
    output.push(parts[idx]);
  }
  return output
    .filter((el) => !!el)
    .reverse()
    .join('-');
};

export const formatDirectiveProfile = (nodes: DirectiveProfile[]): SelectedDirective[] => {
  const graphData: SelectedDirective[] = [];
  nodes.forEach((node) => {
    Object.entries(node.lifecycle).forEach(([key, lifeCycleProfile]) => {
      graphData.push({
        directive: node.name,
        method: key,
        value: +lifeCycleProfile.toFixed(2),
        isLifecycleHook: true,
      });
    });
    Object.entries(node.outputs).forEach(([key, outputProfile]) => {
      graphData.push({
        directive: node.name,
        method: formatOutput(key),
        value: +outputProfile.toFixed(2),
        isLifecycleHook: false,
      });
    });
  });
  return graphData;
};

export const getElementPrimaryDirectiveName = (element: ElementProfile): string | null => {
  return (element.directives.find((d) => d.isComponent) ?? element.directives[0])?.name ?? null;
};

export const findElementContext = (
  elements: ElementProfile[],
  target: ElementProfile,
  parentPosition: ElementPosition = [],
  parentHierarchy: ParentHierarchyItem[] = [],
): {position: ElementPosition; parentHierarchy: ParentHierarchyItem[]} | null => {
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i];
    if (!element) {
      continue;
    }

    const position = [...parentPosition, i];
    if (element === target) {
      return {position, parentHierarchy};
    }

    const primaryName = getElementPrimaryDirectiveName(element);
    const nextHierarchy =
      primaryName !== null ? [...parentHierarchy, {name: primaryName, position}] : parentHierarchy;

    const match = findElementContext(element.children, target, position, nextHierarchy);
    if (match !== null) {
      return match;
    }
  }

  return null;
};
