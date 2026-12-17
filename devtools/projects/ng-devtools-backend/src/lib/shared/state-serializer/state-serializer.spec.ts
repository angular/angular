/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {computed, signal} from '@angular/core';
import {NestedProp, PropType} from '../../../../../protocol';

import {getDescriptor, getKeys} from './object-utils';
import {deeplySerializeSelectedProperties, serializeDirectiveState} from './state-serializer';

const QUERY_1_1: any[] = [];

const QUERY_1_2 = [
  {
    name: 'nested',
    children: [
      {
        name: 'arr',
        children: [
          {
            name: 2,
            children: [
              {
                name: 0,
                children: [
                  {
                    name: 'two',
                    children: [],
                  },
                ],
              },
            ],
          },
          {
            name: 3,
            children: [
              {
                name: 0,
                children: [],
              },
            ],
          },
        ],
      },
    ],
  },
];

const dir1 = {
  one: 1,
  pi: 3.14159,
  nested: {
    arr: [
      {
        obj: 1,
      },
      2,
      [
        {
          two: 1,
        },
      ],
      new Set(['foo', 'bar']),
    ],
  },
};

const dir2 = {
  nested: {
    arr: [
      {
        obj: 1,
      },
      2,
      [
        {
          two: 1,
        },
      ],
    ],
  },
};

describe('deeplySerializeSelectedProperties', () => {
  it('should work with empty queries', () => {
    const result = deeplySerializeSelectedProperties(dir1, QUERY_1_1);
    expect(result).toEqual({
      one: {
        type: PropType.Number,
        expandable: false,
        editable: true,
        preview: '1',
        value: 1,
        containerType: null,
      },
      pi: {
        type: PropType.Number,
        expandable: false,
        editable: true,
        preview: '3.14159',
        value: 3.14159,
        containerType: null,
      },
      nested: {
        type: PropType.Object,
        editable: false,
        expandable: true,
        preview: '{...}',
        value: {
          arr: {
            type: PropType.Array,
            expandable: true,
            editable: false,
            preview: 'Array(4)',
            containerType: null,
          },
        },
        containerType: null,
      },
    });
  });

  it('should collect not specified but existing props below level', () => {
    const result = deeplySerializeSelectedProperties(dir1, QUERY_1_2);
    expect(result).toEqual({
      one: {
        type: PropType.Number,
        expandable: false,
        editable: true,
        preview: '1',
        value: 1,
        containerType: null,
      },
      pi: {
        type: PropType.Number,
        expandable: false,
        editable: true,
        preview: '3.14159',
        value: 3.14159,
        containerType: null,
      },
      nested: {
        type: PropType.Object,
        editable: false,
        expandable: true,
        preview: '{...}',
        value: {
          arr: {
            type: PropType.Array,
            editable: false,
            expandable: true,
            preview: 'Array(4)',
            value: [
              {
                type: PropType.Object,
                editable: false,
                expandable: true,
                preview: '{...}',
                containerType: null,
              },
              {
                type: PropType.Number,
                expandable: false,
                editable: true,
                preview: '2',
                value: 2,
                containerType: null,
              },
              {
                type: PropType.Array,
                editable: false,
                expandable: true,
                preview: 'Array(1)',
                value: [
                  {
                    type: PropType.Object,
                    editable: false,
                    expandable: true,
                    preview: '{...}',
                    value: {
                      two: {
                        type: PropType.Number,
                        expandable: false,
                        editable: true,
                        preview: '1',
                        value: 1,
                        containerType: null,
                      },
                    },
                    containerType: null,
                  },
                ],
                containerType: null,
              },
              {
                type: PropType.Set,
                editable: false,
                expandable: false,
                preview: 'Set(2)',
                containerType: null,
              },
            ],
            containerType: null,
          },
        },
        containerType: null,
      },
    });
  });

  it('should handle deletions even of the query asks for such props', () => {
    const result = deeplySerializeSelectedProperties(dir2, [
      {
        name: 'one',
        children: [],
      },
      {
        name: 'nested',
        children: [],
      },
    ]);
    expect(result).toEqual({
      nested: {
        type: PropType.Object,
        editable: false,
        expandable: true,
        preview: '{...}',
        value: {
          arr: {
            type: PropType.Array,
            editable: false,
            expandable: true,
            preview: 'Array(3)',
            containerType: null,
          },
        },
        containerType: null,
      },
    });
  });

  it('should work with getters with specified query', () => {
    const result = deeplySerializeSelectedProperties(
      {
        get foo(): any {
          return {
            baz: {
              qux: 3,
            },
          };
        },
      },
      [
        {
          name: 'foo',
          children: [
            {
              name: 'baz',
              children: [],
            },
          ],
        },
      ],
    );
    expect(result).toEqual({
      foo: {
        type: PropType.Object,
        editable: false,
        expandable: false,
        preview: '(...)',
        value: {
          baz: {
            type: PropType.Object,
            editable: false,
            expandable: true,
            preview: '{...}',
            containerType: null,
          },
        },
        containerType: null,
      },
    });
  });

  it('should work with getters without specified query', () => {
    const result = deeplySerializeSelectedProperties(
      {
        get foo(): any {
          return {
            baz: {
              qux: {
                cos: 3,
              },
            },
          };
        },
      },
      [],
    );
    expect(result).toEqual({
      foo: {
        type: PropType.Object,
        editable: false,
        expandable: false,
        preview: '(...)',
        value: {
          baz: {
            type: PropType.Object,
            editable: false,
            expandable: true,
            preview: '{...}',
            containerType: null,
          },
        },
        containerType: null,
      },
    });
  });

  it('both getters and setters should be readonly', () => {
    const result = deeplySerializeSelectedProperties(
      {
        get foo(): number {
          return 42;
        },
        get bar(): number {
          return 42;
        },
        set bar(val: number) {},
      },
      [],
    );

    // Neither getter and setter is editable
    expect(result).toEqual({
      foo: {
        type: PropType.Number,
        expandable: false,
        editable: false,
        preview: '(...)',
        value: 42,
        containerType: null,
      },
      bar: {
        type: PropType.Number,
        expandable: false,
        editable: false,
        preview: '(...)',
        value: 42,
        containerType: null,
      },
    });
  });

  it('should return the precise path requested', () => {
    const result = deeplySerializeSelectedProperties(
      {
        state: {
          nested: {
            props: {
              foo: 1,
              bar: 2,
            },
            [Symbol(3)](): number {
              return 1.618;
            },
            get foo(): number {
              return 42;
            },
          },
        },
      },
      [
        {
          name: 'state',
          children: [
            {
              name: 'nested',
              children: [
                {
                  name: 'props',
                  children: [
                    {
                      name: 'foo',
                      children: [],
                    },
                    {
                      name: 'bar',
                      children: [],
                    },
                  ],
                },
                {
                  name: 'foo',
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    );
    expect(result).toEqual({
      state: {
        type: PropType.Object,
        editable: false,
        expandable: true,
        preview: '{...}',
        value: {
          nested: {
            type: PropType.Object,
            editable: false,
            expandable: true,
            preview: '{...}',
            value: {
              props: {
                type: PropType.Object,
                editable: false,
                expandable: true,
                preview: '{...}',
                value: {
                  foo: {
                    type: PropType.Number,
                    expandable: false,
                    editable: true,
                    preview: '1',
                    value: 1,
                    containerType: null,
                  },
                  bar: {
                    type: PropType.Number,
                    expandable: false,
                    editable: true,
                    preview: '2',
                    value: 2,
                    containerType: null,
                  },
                },
                containerType: null,
              },
              foo: {
                type: PropType.Number,
                expandable: false,
                editable: false,
                preview: '(...)',
                value: 42,
                containerType: null,
              },
            },
            containerType: null,
          },
        },
        containerType: null,
      },
    });
  });

  it('both setter and getter would get a (...) as preview', () => {
    const result = deeplySerializeSelectedProperties(
      {
        set foo(_: any) {},
        get bar(): Object {
          return {foo: 1};
        },
      },
      [],
    );
    expect(result).toEqual({
      foo: {
        type: PropType.Undefined,
        editable: false,
        expandable: false,
        preview: '(...)',
        containerType: null,
      },
      bar: {
        type: PropType.Object,
        editable: false,
        expandable: false,
        preview: '(...)',
        containerType: null,
        value: {
          foo: {
            type: PropType.Number,
            expandable: false,
            editable: true,
            preview: '1',
            value: 1,
            containerType: null,
          },
        },
      },
    });
  });

  it('should preview the undefined values correctly', () => {
    const result = deeplySerializeSelectedProperties({obj: undefined}, []);
    expect(result).toEqual({
      obj: {
        type: PropType.Undefined,
        editable: true,
        expandable: false,
        preview: 'undefined',
        containerType: null,
      },
    });
  });

  it('should preview objects without prototypes as plain objects', () => {
    const grouped = Object.create(null);
    grouped.foo = 1;

    const result = serializeDirectiveState({grouped});

    expect(result['grouped']).toEqual({
      type: PropType.Object,
      editable: false,
      expandable: true,
      preview: '{...}',
      containerType: null,
    });
  });

  it('should deeply serialize selected properties from objects without prototypes', () => {
    const grouped = Object.create(null);
    grouped.foo = 1;

    const result = deeplySerializeSelectedProperties({grouped}, [
      {name: 'grouped', children: [{name: 'foo', children: []}]},
    ]);

    expect(result).toEqual({
      grouped: {
        type: PropType.Object,
        editable: false,
        expandable: true,
        preview: '{...}',
        value: {
          foo: {
            type: PropType.Number,
            expandable: false,
            editable: true,
            preview: '1',
            value: 1,
            containerType: null,
          },
        },
        containerType: null,
      },
    });
  });

  it('getDescriptor should get the descriptors for both getters and setters correctly from the prototype', () => {
    const instance = {
      __proto__: {
        get foo(): number {
          return 42;
        },
        set bar(newNum: number) {},
        get baz(): number {
          return 42;
        },
        set baz(newNum: number) {},
      },
    };

    const descriptorFoo = getDescriptor(instance, 'foo');
    expect(descriptorFoo).not.toBeNull();
    expect(descriptorFoo!.get).not.toBeNull();
    expect(descriptorFoo!.set).toBeUndefined();
    expect(descriptorFoo!.value).toBeUndefined();
    expect(descriptorFoo!.enumerable).toBe(true);
    expect(descriptorFoo!.configurable).toBe(true);

    const descriptorBar = getDescriptor(instance, 'bar');
    expect(descriptorBar).not.toBeNull();
    expect(descriptorBar!.get).toBeUndefined();
    expect(descriptorBar!.set).not.toBeNull();
    expect(descriptorBar!.value).toBeUndefined();
    expect(descriptorBar!.enumerable).toBe(true);
    expect(descriptorBar!.configurable).toBe(true);

    const descriptorBaz = getDescriptor(instance, 'baz');
    expect(descriptorBaz).not.toBeNull();
    expect(descriptorBaz!.get).not.toBeNull();
    expect(descriptorBaz!.set).not.toBeNull();
    expect(descriptorBaz!.value).toBeUndefined();
    expect(descriptorBaz!.enumerable).toBe(true);
    expect(descriptorBaz!.configurable).toBe(true);
  });

  it('getKeys should all keys including getters and setters', () => {
    const instance = {
      baz: 2,
      __proto__: {
        get foo(): number {
          return 42;
        },
        set foo(newNum: number) {},
        set bar(newNum: number) {},
      },
    };

    expect(getKeys(instance)).toEqual(['baz', 'foo', 'bar']);
  });

  it('getKeys should not throw on empty object without prototype', () => {
    // creates an object without a prototype
    const instance = Object.create(null);

    expect(getKeys(instance)).toEqual([]);
  });

  it('getKeys would ignore getters and setters for "__proto__"', () => {
    const instance = {
      baz: 2,
      __proto__: {
        set __proto__(newObj: Object) {},
        get __proto__(): Object {
          return {};
        },
      },
    };

    expect(getKeys(instance)).toEqual(['baz']);
  });
});

describe('deeplySerializeSelectedProperties with an outdated query', () => {
  const prop = (name: string | number, children: NestedProp[] = []): NestedProp => ({
    name,
    children,
  });
  const expandedProp = (name: string | number, children: NestedProp[] = []): NestedProp => ({
    name,
    children,
    expanded: true,
  });

  const previewsOf = (descriptor: {value?: unknown}) =>
    Object.values(descriptor.value as {}).map((d: any) => d.preview);

  it('should serialize the requested children of an object wrapped in a signal', () => {
    const cmp = {store: {params: signal({search: 'foo'})}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [prop('params', [prop('search')])]),
    ]);

    expect(result['store'].value.params).toEqual({
      type: PropType.Object,
      editable: false,
      expandable: true,
      preview: 'Signal({...})',
      containerType: 'WritableSignal',
      value: {
        search: {
          type: PropType.String,
          expandable: false,
          editable: true,
          preview: '"foo"',
          value: 'foo',
          containerType: null,
        },
      },
    });
  });

  it('should not serialize the items that an expanded array no longer has', () => {
    const cmp = {store: {users: computed(() => ['foo', 'bar'])}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [prop('users', [prop(0), prop(1), prop(2), prop(3)])]),
    ]);

    expect(previewsOf(result['store'].value.users)).toEqual(['"foo"', '"bar"']);
  });

  it('should serialize the items added to an expanded array', () => {
    const cmp = {store: {users: computed(() => ['foo', 'bar', 'baz'])}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [prop('users', [prop(0)])]),
    ]);

    expect(previewsOf(result['store'].value.users)).toEqual(['"foo"', '"bar"', '"baz"']);
  });

  it('should keep the expanded items of an array that has changed', () => {
    const cmp = {store: {users: [{id: 1}, {id: 2}, {id: 3}]}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [prop('users', [prop(0), prop(1, [prop('id')])])]),
    ]);

    const users = result['store'].value.users.value;
    expect(users.length).toBe(3);
    expect(users[0].value).toBeUndefined();
    expect(users[1].value).toEqual({
      id: jasmine.objectContaining({type: PropType.Number, value: 2}),
    });
    expect(users[2].value).toBeUndefined();
  });

  it('should serialize the props added to and omit the props removed from an expanded object', () => {
    const cmp = {store: {state: {current: 1, added: 2}}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [prop('state', [prop('current'), prop('removed')])]),
    ]);

    expect(Object.keys(result['store'].value.state.value)).toEqual(['current', 'added']);
  });

  it('should serialize the children of an expanded prop that used to be empty', () => {
    const cmp = {store: {users: ['foo'], state: {foo: 1}}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [expandedProp('users'), expandedProp('state')]),
    ]);

    expect(previewsOf(result['store'].value.users)).toEqual(['"foo"']);
    expect(previewsOf(result['store'].value.state)).toEqual(['1']);
  });

  it('should serialize an expanded prop that has become empty', () => {
    const cmp = {store: {users: [], state: {}}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [expandedProp('users', [prop(0)]), expandedProp('state', [prop('foo')])]),
    ]);

    expect(result['store'].value.users.value).toEqual([]);
    expect(result['store'].value.state.value).toEqual({});
  });

  it('should not serialize the children of a prop that is not expanded', () => {
    const cmp = {store: {users: ['foo'], state: {foo: 1}}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [prop('users'), prop('state')]),
    ]);

    expect(result['store'].value.users.value).toBeUndefined();
    expect(result['store'].value.state.value).toBeUndefined();
  });

  it('should serialize the getters of an expanded class instance', () => {
    class State {
      foo = 1;

      get bar(): number {
        return 2;
      }

      get baz(): number {
        throw new Error('Cannot read baz');
      }
    }
    const cmp = {store: {state: new State()}};

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('store', [prop('state', [prop('foo'), prop('bar'), prop('baz')])]),
    ]);

    const state = result['store'].value.state.value;
    expect(Object.keys(state)).toEqual(['foo', 'bar', 'baz']);
    expect(state.bar).toEqual(jasmine.objectContaining({type: PropType.Number, value: 2}));
    expect(state.baz.type).toBe(PropType.Error);
  });

  it('should serialize the signals that throw without failing', () => {
    const throwing = () =>
      computed<string[]>(() => {
        throw new Error('Cannot compute');
      });
    const cmp = {
      broken: throwing(),
      store: {
        broken: throwing(),
        state: {broken: throwing(), foo: 1},
      },
    };

    const result = deeplySerializeSelectedProperties(cmp, [
      prop('broken', [prop(0)]),
      prop('store', [prop('broken', [prop(0)]), prop('state', [prop('broken'), prop('foo')])]),
    ]);

    const brokenSignal = jasmine.objectContaining({
      preview: 'Signal(⚠️ Error): Cannot compute',
      expandable: false,
    });
    expect(result['broken']).toEqual(brokenSignal);
    expect(result['store'].value.broken).toEqual(brokenSignal);
    expect(result['store'].value.state.value.broken).toEqual(brokenSignal);
    expect(result['store'].value.state.value.foo.value).toBe(1);
  });
});
