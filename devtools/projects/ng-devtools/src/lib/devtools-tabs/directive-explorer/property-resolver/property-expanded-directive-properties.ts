/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {Descriptor, NestedProp, PropType} from '../../../../../../protocol';
import {FlatNode} from '../../../shared/object-tree-explorer/object-tree-types';

export const getExpandedDirectiveProperties = (data: FlatNode[]): NestedProp[] => {
  const toNestedProp = (name: string | number, prop: Descriptor): NestedProp => {
    if ((prop.type !== PropType.Object && prop.type !== PropType.Array) || !prop.value) {
      return {name, children: []};
    }

    return {
      name,
      // An expanded object/array might be empty. Without the flag,
      // it would look the same as a prop that hasn't been expanded.
      expanded: true,
      children: Object.entries(prop.value).map(([k, v]: [string, any]) =>
        toNestedProp(prop.type === PropType.Array ? parseInt(k, 10) : k, v),
      ),
    };
  };

  const getExpandedProperties = (props: {[name: string]: Descriptor}) => {
    return Object.keys(props).map((name) => toNestedProp(name, props[name]));
  };

  const parents: {[name: string]: Descriptor} = {};

  for (const node of data) {
    let prop = node.prop;
    while (prop.parent) {
      prop = prop.parent;
    }
    parents[prop.name] = prop.descriptor;
  }

  return getExpandedProperties(parents);
};
