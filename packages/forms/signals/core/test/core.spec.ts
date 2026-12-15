/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {createWatch, type Watch} from '@angular/core/primitives/signals';
import {computed, signal, type WritableSignal} from '../src/primitives/signals';
import {
  apply,
  applyEach,
  applyWhen,
  applyWhenValue,
  type CoreFormFieldBinding,
  type CoreFormOptions,
  createForm,
  createManagedMetadataKey,
  createMetadataKey,
  createParser,
  debounce,
  disabled,
  email,
  EmailValidationError,
  FormRuntimeError,
  type FormsAdapter,
  hidden,
  IS_ASYNC_VALIDATION_RESOURCE,
  isFieldTree,
  max,
  maxDate,
  maxLength,
  metadata,
  min,
  minDate,
  minLength,
  NgValidationError,
  pattern,
  readonly,
  registerFieldBinding,
  required,
  requiredError,
  RequiredValidationError,
  RuntimeErrorCode,
  schema,
  type SchemaOrSchemaFn,
  submit,
  validate,
  validateTree,
  type ValidationError,
} from '../public_api';

interface TestScope {
  readonly parent: TestScope | undefined;
  readonly cleanups: Set<() => void>;
  readonly children: Set<TestScope>;
  destroyed: boolean;
  onCleanup(fn: () => void): void;
  destroy(): void;
}

function createTestScope(parent?: TestScope): TestScope {
  const scope: TestScope = {
    parent,
    cleanups: new Set(),
    children: new Set(),
    destroyed: false,
    onCleanup(fn: () => void) {
      if (scope.destroyed) {
        fn();
      } else {
        scope.cleanups.add(fn);
      }
    },
    destroy() {
      if (scope.destroyed) return;
      scope.destroyed = true;
      for (const child of Array.from(scope.children)) {
        child.destroy();
      }
      scope.children.clear();
      for (const cleanup of Array.from(scope.cleanups)) {
        cleanup();
      }
      scope.cleanups.clear();
      parent?.children.delete(scope);
    },
  };
  parent?.children.add(scope);
  return scope;
}

function createTestAdapter(namePrefix = 'form') {
  const rootScope = createTestScope();
  const dirtyWatches = new Set<Watch>();
  let currentScope: TestScope | undefined;

  const runInScope = <T>(scope: TestScope, fn: () => T): T => {
    const prev = currentScope;
    currentScope = scope;
    try {
      return fn();
    } finally {
      currentScope = prev;
    }
  };

  const adapter: FormsAdapter<TestScope> = {
    runInScope,
    createChildScope: (parent) => createTestScope(parent),
    destroyScope: (scope) => scope.destroy(),
    createEffect: (scope, effectFn) => {
      const watch = createWatch(
        () => {
          runInScope(scope, effectFn);
        },
        (w) => dirtyWatches.add(w),
        true,
      );
      scope.onCleanup(() => {
        dirtyWatches.delete(watch);
        watch.destroy();
      });
      watch.notify();
    },
    createRootName: (_scope, nextId) => `${namePrefix}${nextId}`,
  };

  return {
    adapter,
    rootScope,
    form<TModel>(
      model: WritableSignal<TModel>,
      schemaFn?: SchemaOrSchemaFn<TModel>,
      options?: CoreFormOptions<TModel>,
    ) {
      return createForm(adapter, rootScope, model, schemaFn, options);
    },
    onCleanup(fn: () => void) {
      currentScope?.onCleanup(fn);
    },
    flush() {
      while (dirtyWatches.size > 0) {
        const batch = Array.from(dirtyWatches);
        dirtyWatches.clear();
        for (const w of batch) {
          w.run();
        }
      }
    },
    destroy() {
      dirtyWatches.clear();
      rootScope.destroy();
    },
  };
}

describe('@angular/forms/signals/core (framework-agnostic)', () => {
  it('creates a reactive form with a custom FormsAdapter without Angular', () => {
    const env = createTestAdapter('app.form');
    const model = signal({first: 'Ada', last: 'Lovelace'});
    const f = env.form(model);

    expect(isFieldTree(f)).toBeTrue();
    expect(isFieldTree(f.first)).toBeTrue();
    expect(isFieldTree(f())).toBeFalse();
    expect(f().name()).toMatch(/^app\.form\d+$/);
    expect(f.first().name()).toBe(`${f().name()}.first`);

    const fullName = computed(() => `${f.first().value()} ${f.last().value()}`);
    expect(fullName()).toBe('Ada Lovelace');

    f.first().value.set('Grace');
    expect(model()).toEqual({first: 'Grace', last: 'Lovelace'});
    expect(fullName()).toBe('Grace Lovelace');

    env.destroy();
  });

  it('supports built-in sync validators and error classes', () => {
    const env = createTestAdapter();
    const minD = new Date('2025-01-01T00:00:00Z');
    const maxD = new Date('2025-12-31T00:00:00Z');
    const model = signal({
      name: '',
      email: 'not-an-email',
      age: 5,
      score: 150,
      code: 'ab',
      tag: 'toolongtag',
      slug: 'INVALID!',
      date: new Date('2024-06-01T00:00:00Z'),
      endDate: new Date('2026-06-01T00:00:00Z'),
    });

    const f = env.form(model, (p) => {
      required(p.name, {message: 'Name is required'});
      email(p.email);
      min(p.age, 18);
      max(p.score, 100);
      minLength(p.code, 3);
      maxLength(p.tag, 5);
      pattern(p.slug, /^[a-z0-9-]+$/);
      minDate(p.date, minD);
      maxDate(p.endDate, maxD);
    });

    expect(f().valid()).toBeFalse();
    expect(f().invalid()).toBeTrue();

    const nameErr = f.name().errors()[0];
    expect(nameErr instanceof NgValidationError).toBeTrue();
    expect(nameErr instanceof RequiredValidationError).toBeTrue();
    expect(nameErr.message).toBe('Name is required');

    const emailErr = f.email().errors()[0];
    expect(emailErr instanceof EmailValidationError).toBeTrue();

    expect(f.age().getError('min')?.min).toBe(18);
    expect(f.score().getError('max')?.max).toBe(100);
    expect(f.code().getError('minLength')?.minLength).toBe(3);
    expect(f.tag().getError('maxLength')?.maxLength).toBe(5);
    expect(f.slug().getError('pattern')?.kind).toBe('pattern');
    expect(f.date().getError('minDate')?.minDate).toBe(minD);
    expect(f.endDate().getError('maxDate')?.maxDate).toBe(maxD);

    model.set({
      name: 'Ada',
      email: 'ada@example.com',
      age: 30,
      score: 95,
      code: 'abc',
      tag: 'ok',
      slug: 'valid-slug',
      date: new Date('2025-06-01T00:00:00Z'),
      endDate: new Date('2025-07-01T00:00:00Z'),
    });

    expect(f().valid()).toBeTrue();
    expect(f().errorSummary()).toEqual([]);

    env.destroy();
  });

  it('supports schema composition (schema, apply, applyEach, applyWhen, applyWhenValue, validateTree)', () => {
    const env = createTestAdapter();
    const itemSchema = schema<{label: string}>((p) => {
      required(p.label);
    });

    const model = signal<{
      kind: 'guest' | 'member';
      password: string;
      confirm: string;
      extra: string | null;
      items: Array<{label: string}>;
    }>({
      kind: 'member',
      password: 'secret',
      confirm: 'wrong',
      extra: '',
      items: [{label: ''}, {label: 'ok'}],
    });

    const f = env.form(model, (p) => {
      applyEach(p.items, itemSchema);
      applyWhen(
        p.password,
        ({valueOf}) => valueOf(p.kind) === 'member',
        (pw) => {
          minLength(pw, 8);
        },
      );
      applyWhenValue(
        p.extra,
        (v): v is string => v !== null,
        (extra) => {
          required(extra);
        },
      );
      validateTree(p, ({valueOf, fieldTreeOf}) => {
        if (valueOf(p.password) !== valueOf(p.confirm)) {
          return {kind: 'mismatch', fieldTree: fieldTreeOf(p.confirm)};
        }
        return undefined;
      });
    });

    expect(f.items[0].label().invalid()).toBeTrue();
    expect(f.items[1].label().valid()).toBeTrue();
    expect(f.password().getError('minLength')?.minLength).toBe(8);
    expect(f.confirm().getError('mismatch')).toBeDefined();
    expect(f.extra().getError('required')).toBeDefined();

    // Switching kind disables the conditional password schema
    f.kind().value.set('guest');
    expect(f.password().valid()).toBeTrue();

    // Setting extra to null disables the applyWhenValue narrowed schema
    f.extra().value.set(null);
    expect(f.extra().valid()).toBeTrue();

    env.destroy();
  });

  it('supports disabled, hidden, readonly, and skips validation on non-interactive fields', () => {
    const env = createTestAdapter();
    const isDisabled = signal(true);
    const isHidden = signal(false);
    const isReadonly = signal(false);

    const model = signal({a: '', b: '', c: ''});
    const f = env.form(model, (p) => {
      required(p.a);
      disabled(p.a, {when: () => (isDisabled() ? 'Locked by admin' : false)});

      required(p.b);
      hidden(p.b, {when: () => isHidden()});

      required(p.c);
      readonly(p.c, {when: () => isReadonly()});
    });

    expect(f.a().disabled()).toBeTrue();
    expect(
      f
        .a()
        .disabledReasons()
        .map((r) => r.message),
    ).toEqual(['Locked by admin']);
    expect(f.a().valid()).toBeTrue(); // skipped while disabled

    isDisabled.set(false);
    expect(f.a().disabled()).toBeFalse();
    expect(f.a().invalid()).toBeTrue();

    isHidden.set(true);
    expect(f.b().hidden()).toBeTrue();
    expect(f.b().valid()).toBeTrue();

    isReadonly.set(true);
    expect(f.c().readonly()).toBeTrue();
    expect(f.c().valid()).toBeTrue();

    env.destroy();
  });

  it('cleans up orphaned child scopes via env.flush() and reloads async validation resources', () => {
    const env = createTestAdapter();
    const destroyedItems: string[] = [];
    let reloadCount = 0;

    const ASYNC_KEY = createManagedMetadataKey<{reload: () => void; label: () => string}, string>(
      (_state, data) => {
        let cachedLabel = 'unknown';
        const label = () => {
          cachedLabel = data() ?? 'unknown';
          return cachedLabel;
        };
        env.onCleanup(() => {
          destroyedItems.push(cachedLabel);
        });
        return {
          label,
          reload: () => {
            reloadCount++;
          },
        };
      },
    );
    (ASYNC_KEY as {[IS_ASYNC_VALIDATION_RESOURCE]?: true})[IS_ASYNC_VALIDATION_RESOURCE] = true;

    const TAG_KEY = createMetadataKey<string>();
    const first = {id: 'first'};
    const second = {id: 'second'};
    const model = signal([first, second]);

    const f = env.form(model, (p) => {
      applyEach(p, (item) => {
        metadata(item, ASYNC_KEY, ({value}) => value().id);
        metadata(item, TAG_KEY, ({value}) => `tag:${value().id}`);
      });
    });

    expect(f[0]().metadata(ASYNC_KEY)?.label()).toBe('first');
    expect(f[1]().metadata(ASYNC_KEY)?.label()).toBe('second');
    expect(f[0]().metadata(TAG_KEY)?.()).toBe('tag:first');
    expect(f[1]().metadata(TAG_KEY)?.()).toBe('tag:second');

    // Reloading validation calls reload() on all async validation resources in subtree
    f().reloadValidation();
    expect(reloadCount).toBe(2);

    // Reorder keeps both items alive
    model.set([second, first]);
    env.flush();
    expect(destroyedItems).toEqual([]);

    // Removing `first` destroys only its child scope when flushed
    model.set([second]);
    env.flush();
    expect(destroyedItems).toEqual(['first']);

    // Destroying root host cleans up remaining live scopes
    env.destroy();
    expect(destroyedItems).toEqual(['first', 'second']);
  });

  it('supports registerFieldBinding for parseErrors, focusBoundControl, and reset', () => {
    const env = createTestAdapter();
    const model = signal({amount: 10});
    const f = env.form(model);

    const parseErrors = signal<ValidationError.WithFormField[]>([]);
    let focusedCount = 0;
    let resetCount = 0;

    const binding: CoreFormFieldBinding = {
      element: undefined!,
      get injector(): never {
        throw new Error('No injector in framework-agnostic test');
      },
      state: computed(() => f.amount()),
      parseErrors,
      focus: () => {
        focusedCount++;
      },
      reset: () => {
        resetCount++;
        parseErrors.set([]);
      },
    };

    const unregister = registerFieldBinding(f.amount, binding);
    expect(f.amount().formFieldBindings()).toEqual([binding]);

    parseErrors.set([
      {kind: 'parse', message: 'Bad number', fieldTree: f.amount, formField: binding as any},
    ]);
    expect(f.amount().invalid()).toBeTrue();
    expect(
      f
        .amount()
        .errors()
        .map((e) => e.kind),
    ).toEqual(['parse']);
    expect(
      f()
        .errorSummary()
        .map((e) => e.kind),
    ).toEqual(['parse']);

    f().focusBoundControl();
    expect(focusedCount).toBe(1);

    f.amount().markAsTouched();
    f.amount().markAsDirty();
    f().reset({amount: 0});
    expect(resetCount).toBe(1);
    expect(f.amount().value()).toBe(0);
    expect(f.amount().touched()).toBeFalse();
    expect(f.amount().dirty()).toBeFalse();
    expect(f.amount().errors()).toEqual([]);

    unregister();
    expect(f.amount().formFieldBindings()).toEqual([]);

    env.destroy();
  });

  it('supports debounce and flushes pending sync on markAsTouched', () => {
    const env = createTestAdapter();
    const model = signal({query: 'init'});
    let resolveDebounce!: () => void;

    const f = env.form(model, (p) => {
      debounce(p.query, () => new Promise<void>((r) => (resolveDebounce = r)));
    });

    f.query().controlValue.set('typed');
    expect(f.query().dirty()).toBeTrue();
    expect(f.query().value()).toBe('init'); // still debounced

    // Marking touched flushes pending debounced value immediately
    f.query().markAsTouched();
    expect(f.query().value()).toBe('typed');
    expect(model().query).toBe('typed');

    resolveDebounce();
    env.destroy();
  });

  it('supports createParser for raw-to-model parsing and parse error lifecycle', () => {
    const model = signal<number | null>(42);
    const parser = createParser(model, model.set, (raw: string) => {
      const n = Number(raw);
      return Number.isNaN(n) ? {error: {kind: 'nan', message: 'Not a number'}} : {value: n};
    });

    parser.setRawValue('abc');
    expect(model()).toBe(42);
    expect(parser.errors()).toEqual([{kind: 'nan', message: 'Not a number'}]);

    parser.setRawValue('100');
    expect(model()).toBe(100);
    expect(parser.errors()).toEqual([]);

    parser.setRawValue('bad');
    expect(parser.errors().length).toBe(1);
    parser.reset();
    expect(parser.errors()).toEqual([]);
  });

  it('supports submit lifecycle, server errors, and FormRuntimeError codes', async () => {
    const env = createTestAdapter();
    const model = signal({username: ''});
    let invalidCalls = 0;

    const f = env.form(model, (p) => {
      required(p.username);
      validate(p.username, ({value}) => (value() === 'banned' ? {kind: 'banned'} : undefined));
    });

    // Missing submit action throws FormRuntimeError(MISSING_SUBMIT_ACTION)
    let caught: unknown;
    try {
      await submit(f);
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof FormRuntimeError).toBeTrue();
    expect((caught as FormRuntimeError).code).toBe(RuntimeErrorCode.MISSING_SUBMIT_ACTION);

    // Invalid form triggers onInvalid and returns false
    const invalidResult = await submit(f, {
      action: async () => undefined,
      onInvalid: () => {
        invalidCalls++;
      },
    });
    expect(invalidResult).toBeFalse();
    expect(invalidCalls).toBe(1);
    expect(f.username().touched()).toBeTrue();

    // Valid form runs action and applies returned server errors
    f.username().value.set('alice');
    const serverErrResult = await submit(f, async () => [
      requiredError({fieldTree: f.username, message: 'Taken on server'}),
    ]);
    expect(serverErrResult).toBeFalse();
    expect(
      f
        .username()
        .errors()
        .map((e) => e.message),
    ).toEqual(['Taken on server']);

    // Updating the model clears submission errors
    f.username().value.set('bob');
    expect(f.username().errors()).toEqual([]);

    const okResult = await submit(f, async () => undefined);
    expect(okResult).toBeTrue();

    env.destroy();
  });

  it('throws FormRuntimeError when using a schema path outside its schema', () => {
    const env = createTestAdapter();
    let leakedPath: any;
    env.form(signal({a: ''}), (p) => {
      leakedPath = p.a;
    });

    expect(() => required(leakedPath)).toThrowMatching(
      (err) => err instanceof FormRuntimeError && err.code === RuntimeErrorCode.PATH_OUTSIDE_SCHEMA,
    );

    env.destroy();
  });
});
