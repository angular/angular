# Adding form logic

Signal Forms allow you to add logic to your form using schemas. Validation logic is covered in the [Validation guide](guide/forms/signals/validation), and this guide discusses other rules available in schemas. You can disable fields conditionally, hide them based on other values, make them readonly, debounce user input, link dependent field values, and attach metadata for custom controls.

This guide shows you how to use rules like `disabled()`, `hidden()`, `readonly()`, `debounce()`, `link()`, and `metadata()` to control field behavior.

## When to add form logic

Use rules when field behavior depends on other field values or needs to update reactively. For example:

- A coupon code field that's disabled when the order total is too low
- An address field that's hidden unless shipping is required
- A search field that debounces to reduce API calls

## How rules work

Rules bind reactive logic to specific fields in your form. Most conditional rules accept an options object with a `when` function. The `when` function automatically recomputes whenever the signals it references change, just like a `computed`.

```ts
const orderForm = form(this.orderModel, (schemaPath) => {
  disabled(schemaPath.couponCode, {when: ({valueOf}) => (valueOf(schemaPath.total) ?? 0) < 50});
  //~~~~~~ ~~~~~~~~~~~~~~~~~~~~~  ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
  //rule     path                   reactive logic function
});
```

Reactive logic functions receive a `FieldContext` object that provides access to field values and state through helper functions like `valueOf()` and `stateOf()`. It is often destructured to access these helpers directly.

NOTE: The schema callback parameter (`schemaPath` in these examples) is a `SchemaPathTree` object that provides paths to all fields in your form. You can name this parameter anything you like.

For complete details on `FieldContext` properties and methods, see the [Validation guide](guide/forms/signals/validation).

## Prevent field updates with `disabled()`

The `disabled()` rule configures a field's disabled state.

It works with the `[formField]` directive to automatically bind the `disabled` attribute based on the field's state, so you don't need to manually add `[disabled]="yourForm.fieldName().disabled()"` to your template.

NOTE: Disabled fields skip validation - they don't participate in form validation checks. The field's value is preserved but not validated. For details on validation behavior, see the [Validation guide](guide/forms/signals/validation).

### Always disabled

To disable a field permanently, call `disabled()` with just the field path:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, disabled} from '@angular/forms/signals';

@Component({
  selector: 'app-settings',
  imports: [FormField],
  template: `
    <label>
      System ID (cannot be changed)
      <input [formField]="settingsForm.systemId" />
    </label>
  `,
})
export class Settings {
  settingsModel = signal({
    systemId: 'SYS-12345',
    userName: '',
  });

  settingsForm = form(this.settingsModel, (schemaPath) => {
    disabled(schemaPath.systemId);
  });
}
```

### Conditional disabling

To disable a field based on conditions, provide a `when` function that returns `true` (disabled) or `false` (enabled):

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, disabled} from '@angular/forms/signals';

@Component({
  selector: 'app-order',
  imports: [FormField],
  template: `
    <label>
      Order Total
      <input type="number" [formField]="orderForm.total" />
    </label>

    <label>
      Coupon Code
      <input [formField]="orderForm.couponCode" />
    </label>
  `,
})
export class Order {
  orderModel = signal<{total: number | null; couponCode: string}>({
    total: 25,
    couponCode: '',
  });

  orderForm = form(this.orderModel, (schemaPath) => {
    disabled(schemaPath.couponCode, {when: ({valueOf}) => (valueOf(schemaPath.total) ?? 0) < 50});
  });
}
```

In this example, when the order total is less than $50, the coupon code field is disabled.

### Disabled reasons

When you disable a field, provide user-facing explanations by returning a string instead of `true`:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, disabled} from '@angular/forms/signals';

@Component({
  selector: 'app-order',
  imports: [FormField],
  template: `
    <label>
      Order Total
      <input type="number" [formField]="orderForm.total" />
    </label>

    <label>
      Coupon Code
      <input [formField]="orderForm.couponCode" />
    </label>

    @if (orderForm.couponCode().disabled()) {
      <div class="info">
        @for (reason of orderForm.couponCode().disabledReasons(); track reason) {
          <p>{{ reason.message }}</p>
        }
      </div>
    }
  `,
})
export class Order {
  orderModel = signal<{total: number | null; couponCode: string}>({
    total: 25,
    couponCode: '',
  });

  orderForm = form(this.orderModel, (schemaPath) => {
    disabled(schemaPath.couponCode, {
      when: ({valueOf}) =>
        (valueOf(schemaPath.total) ?? 0) < 50 ? 'Order must be $50 or more to use a coupon' : false,
    });
  });
}
```

The `when` function returns:

- A **string** to disable the field with a reason
- `false` to enable the field (not just any falsy value - use `false` explicitly)

Access the reasons through the `disabledReasons()` signal on the field state. Each reason has a `message` property containing the string you returned.

#### Multiple disabled reasons

You can also call `disabled()` multiple times on the same field, and all of the returned reasons accumulate:

```angular-ts
orderForm = form(this.orderModel, (schemaPath) => {
  disabled(schemaPath.promoCode, {
    when: ({valueOf}) =>
      !valueOf(schemaPath.hasAccount) ? 'You must have an account to use promo codes' : false,
  });
  disabled(schemaPath.promoCode, {
    when: ({valueOf}) =>
      (valueOf(schemaPath.total) ?? 0) < 25 ? 'Order must be at least $25' : false,
  });
});
```

If both conditions are true, the field shows both disabled reasons. This pattern is useful for complex availability rules that you want to keep separate.

## Configuring `hidden()` state on fields

The `hidden()` rule configures a field's hidden state. However, this only sets a programmatic state. **You control whether the field appears in the UI**.

IMPORTANT: Unlike `disabled` and `readonly`, there is no native DOM property for `hidden` state. The `[formField]` directive does not apply a `hidden` attribute to elements. You must use `@if` or CSS in your template to conditionally render fields based on the `hidden()` state.

NOTE: Like disabled fields, hidden fields also skip validation. See the [Validation guide](guide/forms/signals/validation) for details.

### Basic field hiding

Use `hidden()` with a `when` function that returns `true` (hidden) or `false` (visible):

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, hidden} from '@angular/forms/signals';

@Component({
  selector: 'app-profile',
  imports: [FormField],
  template: `
    <label>
      <input type="checkbox" [formField]="profileForm.isPublic" />
      Make profile public
    </label>

    @if (!profileForm.publicUrl().hidden()) {
      <label>
        Public URL
        <input [formField]="profileForm.publicUrl" />
      </label>
    }
  `,
})
export class Profile {
  profileModel = signal({
    isPublic: false,
    publicUrl: '',
  });

  profileForm = form(this.profileModel, (schemaPath) => {
    hidden(schemaPath.publicUrl, {when: ({valueOf}) => !valueOf(schemaPath.isPublic)});
  });
}
```

### Always hidden

To make a field permanently hidden, call `hidden()` with just the field path:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, hidden} from '@angular/forms/signals';

@Component({
  selector: 'app-profile',
  imports: [FormField],
  template: `
    <label>
      <input type="checkbox" [formField]="profileForm.isPublic" />
      Make profile public
    </label>

    <!-- The publicUrl is permanently hidden, so this block never renders -->
    @if (!profileForm.publicUrl().hidden()) {
      <label>
        Public URL
        <input [formField]="profileForm.publicUrl" />
      </label>
    }
  `,
})
export class Profile {
  profileModel = signal({
    isPublic: false,
    publicUrl: '',
  });

  profileForm = form(this.profileModel, (schemaPath) => {
    // This field is now permanently hidden and excluded from active validation
    hidden(schemaPath.publicUrl);
  });
}
```

## Display uneditable fields with `readonly()`

The `readonly()` rule prevents users from updating a field. The `FormField` directive automatically binds this state to the HTML `readonly` attribute, which prevents editing while still allowing users to focus and select text.

NOTE: Readonly fields skip [validation](guide/forms/signals/validation).

### Always readonly

To make a field permanently readonly, call `readonly()` with just the field path:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, readonly} from '@angular/forms/signals';

@Component({
  selector: 'app-account',
  imports: [FormField],
  template: `
    <label>
      Username (cannot be changed)
      <input [formField]="accountForm.username" />
    </label>

    <label>
      Email
      <input [formField]="accountForm.email" />
    </label>
  `,
})
export class Account {
  accountModel = signal({
    username: 'johndoe',
    email: 'john@example.com',
  });

  accountForm = form(this.accountModel, (schemaPath) => {
    readonly(schemaPath.username);
  });
}
```

The `FormField` directive automatically binds the `readonly` attribute based on the field's state.

### Conditional readonly

To make a field readonly based on conditions, provide a `when` function:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, readonly} from '@angular/forms/signals';

@Component({
  selector: 'app-document',
  imports: [FormField],
  template: `
    <label>
      <input type="checkbox" [formField]="documentForm.isLocked" />
      Lock document
    </label>

    <label>
      Document Title
      <input [formField]="documentForm.title" />
    </label>
  `,
})
export class Document {
  documentModel = signal({
    isLocked: false,
    title: 'Untitled',
  });

  documentForm = form(this.documentModel, (schemaPath) => {
    readonly(schemaPath.title, {when: ({valueOf}) => valueOf(schemaPath.isLocked)});
  });
}
```

When `isLocked` is true, the title field becomes readonly.

## Choose between hidden, disabled, and readonly

These three configuration functions control field availability in different ways:

Choose `hidden()` when the field:

- Should not appear in the UI at all
- Is irrelevant to the current form state
- Example: Shipping address fields when "same as billing" is checked

Choose `disabled()` when the field:

- Should be visible but not editable
- Needs to show why it's unavailable (using disabled reasons)
- Should be excluded from HTML form submission
- Example: Submit button disabled until form is valid, approval fields disabled for non-admin users

Choose `readonly()` when the field:

- Should be visible but not editable
- Contains data users need to see, select, or copy
- Should be included in HTML form submission
- Example: Order confirmation number, system-generated reference codes

All three skip validation and prevent user editing while active. The key differences:

| Feature                          | `hidden()` | `disabled()` | `readonly()` |
| -------------------------------- | ---------- | ------------ | ------------ |
| Visible in UI                    | No         | Yes          | Yes          |
| Users can focus/select           | No         | No           | Yes          |
| Included in HTML form submission | No         | No           | Yes          |

## Delay input operations with `debounce()`

The `debounce()` rule delays updating the form model. This is useful for performance optimization and reducing unnecessary operations during rapid input.

### What debouncing does

Without debouncing, every keystroke immediately updates the form model. This can trigger:

- Expensive computed signals that recalculate on every change
- Validation checks after each character
- API calls or other side effects tied to the model value

Debouncing delays these updates and reduces unnecessary work.

### Basic debouncing

You can debounce a field by specifying a delay in milliseconds:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, debounce} from '@angular/forms/signals';

@Component({
  selector: 'app-search',
  imports: [FormField],
  template: `
    <label>
      Search
      <input [formField]="searchForm.query" />
    </label>

    <p>Searching for: {{ searchForm.query().value() }}</p>
  `,
})
export class Search {
  searchModel = signal({
    query: '',
  });

  searchForm = form(this.searchModel, (schemaPath) => {
    debounce(schemaPath.query, 300);
  });
}
```

With a 300ms debounce:

- User types in the input field
- Form model updates only after 300ms of typing inactivity
- If user keeps typing, the timer resets with each keystroke
- Once user pauses for 300ms, the model updates with the final value

### Timing guarantees

The `debounce()` function ensures users don't lose data through these mechanisms:

- **When marked as touched:** The value syncs immediately, aborting any pending debounce delay. This happens when the field loses focus (blur) or when explicitly marked as touched.
- **On form submission:** All fields are marked as touched before validation, which ensures all debounced values sync immediately.

This means users can type quickly, tab away, or submit the form without waiting for debounce delays to expire.

### Custom debounce logic

For advanced control, provide a debouncer function that controls when to synchronize the value. This function is called every time the control value is updated and can return either `undefined` to synchronize immediately, or a Promise that prevents synchronization until it resolves:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, debounce} from '@angular/forms/signals';

@Component({
  selector: 'app-search',
  imports: [FormField],
  template: `
    <label>
      Search
      <input [formField]="searchForm.query" />
    </label>
  `,
})
export class Search {
  searchModel = signal({
    query: '',
  });

  searchForm = form(this.searchModel, (schemaPath) => {
    debounce(schemaPath.query, (context, abortSignal) => {
      // Return a promise that resolves after 500ms, or right away when the debounce is aborted
      return new Promise<void>((resolve) => {
        const timeoutId = setTimeout(resolve, 500);
        abortSignal.addEventListener(
          'abort',
          () => {
            clearTimeout(timeoutId);
            resolve();
          },
          {once: true},
        );
      });
    });
  });
}
```

The debouncer function can return:

- `undefined` to synchronize the value immediately
- A `Promise<void>` that prevents synchronization until it resolves

Use cases for custom debounce logic:

- Implementing custom timing logic beyond simple delays
- Coordinating synchronization with external events
- Conditional debouncing based on application state

### When to use debouncing

Debouncing is most useful when:

- You have expensive computed signals that depend on the field value
- The field triggers API calls or other side effects
- You want to reduce validation overhead during rapid typing
- Performance profiling shows model updates are causing slowdowns

Don't use debouncing if:

- The field needs immediate updates for good UX (such as calculator inputs)
- The performance benefit is negligible
- Users expect real-time feedback

## Associate data with a field using `metadata()`

Metadata attaches reactive data to a field. Validation rules use this system internally, and you can publish your own keys for application-specific information like help text, configuration, or computed display values.

Signal Forms provides pre-defined metadata keys that built-in validators populate automatically:

| Key          | Populated by         | Read via              |
| ------------ | -------------------- | --------------------- |
| `REQUIRED`   | `required()`         | `field().required()`  |
| `MIN`        | `min()`, `minDate()` | `field().min()`       |
| `MAX`        | `max()`, `maxDate()` | `field().max()`       |
| `MIN_LENGTH` | `minLength()`        | `field().minLength()` |
| `MAX_LENGTH` | `maxLength()`        | `field().maxLength()` |
| `PATTERN`    | `pattern()`          | `field().pattern()`   |

The `[formField]` directive automatically binds five of these (`REQUIRED`, `MIN`, `MAX`, `MIN_LENGTH`, and `MAX_LENGTH`) to the corresponding HTML attribute on a native form control. `PATTERN` is the exception, because Signal Forms supports multiple patterns per field but the HTML `pattern` attribute accepts only a single regular expression.

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, required, min, max} from '@angular/forms/signals';

@Component({
  selector: 'app-age',
  imports: [FormField],
  template: `
    <label>
      Age (between {{ ageForm.age().min?.() }} and {{ ageForm.age().max?.() }})
      <input type="number" [formField]="ageForm.age" />
    </label>

    @if (ageForm.age().required()) {
      <span class="required-indicator">*</span>
    }
  `,
})
export class Age {
  ageModel = signal<{age: number | null}>({age: 0});

  ageForm = form(this.ageModel, (schemaPath) => {
    required(schemaPath.age);
    min(schemaPath.age, 18);
    max(schemaPath.age, 120);
  });
}
```

### Reactive metadata

Validation rules can derive their constraints from other fields, making the published metadata reactive:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, max} from '@angular/forms/signals';

@Component({
  selector: 'app-inventory',
  imports: [FormField],
  template: `
    <label>
      Item
      <select [formField]="inventoryForm.item">
        <option value="widget">Widget</option>
        <option value="gadget">Gadget</option>
      </select>
    </label>

    <label>
      Quantity (max: {{ inventoryForm.quantity().max?.() }})
      <input type="number" [formField]="inventoryForm.quantity" />
    </label>
  `,
})
export class Inventory {
  inventoryModel = signal<{item: string; quantity: number | null}>({
    item: 'widget',
    quantity: 0,
  });

  inventoryForm = form(this.inventoryModel, (schemaPath) => {
    max(schemaPath.quantity, ({valueOf}) => {
      const item = valueOf(schemaPath.item);
      return item === 'widget' ? 100 : 50;
    });
  });
}
```

The `max()` validation rule sets the `MAX` metadata reactively based on the selected item, so any template or control reading `field().max()` updates whenever the item changes.

For deeper coverage, including how to define custom keys, combine contributions with reducers, and use managed metadata for lifecycle-aware objects, see the [Field metadata guide](guide/forms/signals/field-metadata).

## Link field values with `link()`

The `link()` rule reactively updates a field's value when other fields or external signals change, following Angular's [`linkedSignal`](guide/signals/linked-signal) mental model. The target field remains writable: manual edits stay intact until the tracked dependencies change again.

NOTE: `link()` is experimental. Unlike validation rules, `link()` continues running when the target field is `readonly`, `disabled`, or `hidden`.

### Computing a linked value

Pass a reactive function directly to `link()` to write a calculated value back to the target field whenever any signal read inside it changes:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, link} from '@angular/forms/signals';

@Component({
  selector: 'app-order',
  imports: [FormField],
  template: `
    <label>
      Quantity
      <input type="number" [formField]="orderForm.quantity" />
    </label>

    <label>
      Unit price
      <input type="number" [formField]="orderForm.unitPrice" />
    </label>

    <label>
      Total
      <input type="number" [formField]="orderForm.total" />
    </label>
  `,
})
export class Order {
  orderModel = signal({
    quantity: 1,
    unitPrice: 25,
    total: 25,
  });

  orderForm = form(this.orderModel, (schemaPath) => {
    link(
      schemaPath.total,
      ({valueOf}) => valueOf(schemaPath.quantity) * valueOf(schemaPath.unitPrice),
    );
  });
}
```

Whenever `quantity` or `unitPrice` changes, `total` updates automatically. If the user manually overrides `total`, that value stays intact until `quantity` or `unitPrice` changes again.

### Resetting dependent fields on change

For cascading fields, conditional links, or access to previous values, pass an options object with `source` and `computation`:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, link} from '@angular/forms/signals';

const STATES_BY_COUNTRY: Record<string, string[]> = {
  US: ['CA', 'NY', 'TX'],
  CA: ['ON', 'QC', 'BC'],
};

@Component({
  selector: 'app-location',
  imports: [FormField],
  template: `
    <label>
      Country
      <select [formField]="locationForm.country">
        <option value="US">United States</option>
        <option value="CA">Canada</option>
      </select>
    </label>

    <label>
      State / Province
      <select [formField]="locationForm.state">
        <option value="">Select one</option>
        @for (state of statesForCountry(); track state) {
          <option [value]="state">{{ state }}</option>
        }
      </select>
    </label>
  `,
})
export class Location {
  locationModel = signal({
    country: 'US',
    state: 'CA',
  });

  locationForm = form(this.locationModel, (schemaPath) => {
    link(schemaPath.state, {
      source: ({valueOf}) => valueOf(schemaPath.country),
      on: 'change',
      fieldState: 'reset',
      computation: (country, {previous}) =>
        STATES_BY_COUNTRY[country]?.includes(previous.value) ? previous.value : '',
    });
  });

  statesForCountry() {
    return STATES_BY_COUNTRY[this.locationForm.country().value()] ?? [];
  }
}
```

The source-driven options work together to handle real-world cascading inputs:

- **`source`**: Accepts a reactive logic function or an Angular `Signal`. Only changes to `source` trigger `computation`.
- **`computation`**: Executes **untracked**, so reading `ctx.value()` or sibling fields inside `computation` does not cause unintended self-triggers.
- **`on: 'change'`**: Preserves initial or hydrated values on setup, on `reset()`, and on external model replacements (such as `linkedSignal` hydration or entity switching), and narrows `ctx.previous` (`{source, value}`) to be guaranteed defined.
- **`fieldState: 'reset'`**: Clears `dirty`, `touched`, and parse errors on the target field and its descendants whenever the rule triggers — even if the newly computed value equals the current value.

### Configuration options

| Option         | Type                           | Default        | Description                                                                                                                                |
| -------------- | ------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `source`       | `LogicFn` or `Signal<TSource>` | Required       | Explicitly tracks dependencies and passes `(source, ctx)` to an untracked `computation`.                                                   |
| `computation`  | `(source, ctx) => TValue`      | Required       | Computes the next value for the target field (executes untracked).                                                                         |
| `when`         | `LogicFn<TValue, boolean>`     | `undefined`    | Reactive predicate controlling whether the rule is active.                                                                                 |
| `on`           | `'always' \| 'change'`         | `'always'`     | `'always'` runs on activation and changes; `'change'` only writes on subsequent changes while active.                                      |
| `onReactivate` | `'rebaseline' \| 'compare'`    | `'rebaseline'` | `'rebaseline'` drops the baseline when `when`/`applyWhen` turns `false`; `'compare'` remembers the last active source across deactivation. |
| `sourceEqual`  | `ValueEqualityFn<TSource>`     | `Object.is`    | Compares consecutive `source` values; skips `computation` and `fieldState` reset when equal (useful for tuple/object sources).             |
| `equal`        | `ValueEqualityFn<TValue>`      | `Object.is`    | Compares the current and computed values; skips writing to the model when equal.                                                           |
| `fieldState`   | `'preserve' \| 'reset'`        | `'preserve'`   | Controls whether `dirty`, `touched`, and parse errors are preserved or reset when triggered.                                               |

When `source` bundles multiple fields into a fresh object or tuple, pass `sourceEqual` so unchanged values do not trigger redundant recomputations or spurious `fieldState: 'reset'` resets:

```ts
link(schemaPath.discount, {
  source: ({valueOf}) => ({
    bulk: valueOf(schemaPath.quantity) > 10,
    price: valueOf(schemaPath.unitPrice),
  }),
  sourceEqual: (a, b) => a.bulk === b.bulk && a.price === b.price,
  fieldState: 'reset',
  computation: ({bulk, price}) => (bulk ? price * 0.1 : 0),
});
```

When gating a link on async state (such as a `resource` reloading options while the parent field changes), pass `onReactivate: 'compare'` so the rule remembers the last active `source` while `when` is `false` and fires once the resource settles:

```ts
link(schemaPath.addons, {
  source: ({valueOf}) => valueOf(schemaPath.plan),
  when: () => optionsResource.hasValue(),
  on: 'change',
  onReactivate: 'compare',
  computation: () => optionsResource.value()!,
});
```

### Bidirectional links with rounding

When two fields link to each other through a lossy transformation such as currency rounding, editing one field can bounce back and overwrite the value the user just typed (for example, `gross = 100` rounds `net` to `84.75`, which then recomputes `gross` as `100.01`).

Use `previous.value` with `on: 'change'` to check whether the incoming source already matches the target's current value before writing back:

```ts
const round2 = (x: number) => Math.round(x * 100) / 100;

link(schemaPath.gross, {
  source: ({valueOf}) => valueOf(schemaPath.net),
  on: 'change',
  computation: (net, {previous}) =>
    round2(previous.value / 1.18) === net ? previous.value : round2(net * 1.18),
});

link(schemaPath.net, {
  source: ({valueOf}) => valueOf(schemaPath.gross),
  on: 'change',
  computation: (gross, {previous}) =>
    round2(previous.value * 1.18) === gross ? previous.value : round2(gross / 1.18),
});
```

If you edit `gross` to `100`, `net` updates to `84.75`, and the `gross` rule preserves `100` because `round2(100 / 1.18)` equals `84.75`. A genuine edit to `net` (such as `84.76`) still propagates to `gross`.

### Error handling in `link()` rules

Each `link()` rule is isolated from unrelated rules in the same form. If one rule throws during evaluation, other independent rules continue to run and stay reactive, and the failing rule recovers automatically once its inputs become valid again.

If a `computation` can encounter expected invalid input (such as a partial currency code while the user is typing), handle the fallback inside `computation` or guard the rule with `when` so it does not throw:

```ts
link(schemaPath.displayPrice, ({valueOf}) => {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: valueOf(schemaPath.currency),
    }).format(valueOf(schemaPath.price));
  } catch {
    return '';
  }
});
```

### Timing and choosing the right tool

Writes that go through the form (`field().value.set()`, `field().value.update()`, and `[formField]` UI controls) flush dependent `link()` rules **synchronously** before returning. Reading the target field's `value()`, checking `valid()`, or inspecting `model()` immediately after a form write returns the settled value with no intermediate torn state.

Direct writes to the underlying `model` signal (`model.set()` / `model.update()`), external `Signal` changes, and initial `on: 'always'` evaluation flush through a form-level coordinator effect—avoiding eager reads during `form()` construction. When you call `submit()`, Angular flushes all pending `link()` rules synchronously right after flushing debounced inputs so validation and your submit handler always observe settled values.

TIP: When you want synchronous linking (and single-pass batching across multiple fields) from programmatic code, write through `myForm().value.update(...)` instead of `model.update(...)`:

```ts
// Synchronous write-through: `total` updates immediately in the same turn
orderForm().value.update((m) => ({...m, quantity: 5, unitPrice: 20}));
orderForm.total().value(); // 100
```

IMPORTANT: Because `form()` does not intercept direct writes to the raw `model` signal or external signals, reading a linked field right after `model.set()` or an external signal update returns the previous value until effects flush (for example, during change detection or after `TestBed.tick()` in tests). External model replacements (direct `model.set()` / `model.update()` calls or `linkedSignal` recomputations such as `resource` hydration or switching entities) automatically **re-baseline** model-driven `on: 'change'` rules without firing, while `on: 'always'` rules and external `Signal`-source rules continue to evaluate normally. Use `myForm().value.set()` / `update()` for programmatic edits that should trigger `on: 'change'` rules.

If you need **synchronous reads even for direct `model.set()` or external signal writes**, express that relationship at the signal or model layer instead of in a schema rule:

- **Pure derived values:** Keep read-only calculations (such as an order total) out of the writable form model and derive them with `computed()`.
- **Synchronous dependent writable values:** Wrap your model in a [`linkedSignal`](guide/signals/linked-signal) (using its `set` option) or a custom `WritableSignal` that updates dependent fields synchronously whenever the model is written:

```ts
import {linkedSignal, signal} from '@angular/core';
import {form} from '@angular/forms/signals';

const rawModel = signal({country: 'US', state: 'CA'});

const locationModel = linkedSignal(() => rawModel(), {
  set: (next) => {
    const prev = rawModel();
    rawModel.set(next.country !== prev.country ? {...next, state: ''} : next);
  },
});

const locationForm = form(locationModel);
locationModel.update((m) => ({...m, country: 'CA'}));
// Immediately '' even when writing directly to the model signal
locationForm.state().value();
```

Reach for `link()` when dependent field updates need to compose inside reusable `schema()`, `applyEach()`, or `applyWhen()` blocks, or when you want to reset field interaction state (`dirty`, `touched`, and parse errors) automatically with `fieldState: 'reset'`.

## Combining rules

You can apply multiple rules to the same field, and you can use conditional logic to apply entire groups of rules based on form state.

### Multiple rules on one field

Apply multiple rules to configure all aspects of a field's behavior:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, disabled, hidden, debounce, metadata} from '@angular/forms/signals';
import {PLACEHOLDER} from './metadata-keys';

@Component({
  selector: 'app-promo',
  imports: [FormField],
  template: `
    @if (!promoForm.promoCode().hidden()) {
      <label>
        Promo Code
        <input [formField]="promoForm.promoCode" />
      </label>
    }
  `,
})
export class Promo {
  promoModel = signal({
    hasAccount: false,
    subscriptionType: 'free' as 'free' | 'premium',
    promoCode: '',
  });

  promoForm = form(this.promoModel, (schemaPath) => {
    disabled(schemaPath.promoCode, {
      when: ({valueOf}) => (!valueOf(schemaPath.hasAccount) ? 'You must have an account' : false),
    });
    hidden(schemaPath.promoCode, {
      when: ({valueOf}) => valueOf(schemaPath.subscriptionType) === 'free',
    });
    debounce(schemaPath.promoCode, 300);
    metadata(schemaPath.promoCode, PLACEHOLDER, () => 'Enter promo code');
  });
}
```

These rules work together:

- Hidden takes precedence - if the field is hidden, disabled state doesn't matter
- Disabled prevents editing regardless of readonly state
- Debouncing affects model updates regardless of other state
- Metadata is independent and always available

### Conditional logic with applyWhen

Use `applyWhen()` to conditionally apply entire groups of rules:

```angular-ts
import {Component, signal} from '@angular/core';
import {form, FormField, applyWhen, required, pattern} from '@angular/forms/signals';

@Component({
  selector: 'app-address',
  imports: [FormField],
  template: `
    <label>
      Country
      <select [formField]="addressForm.country">
        <option value="US">United States</option>
        <option value="CA">Canada</option>
      </select>
    </label>

    <label>
      Zip/Postal Code
      <input [formField]="addressForm.zipCode" />
    </label>
  `,
})
export class Address {
  addressModel = signal({
    country: 'US',
    zipCode: '',
  });

  addressForm = form(this.addressModel, (schemaPath) => {
    applyWhen(
      schemaPath,
      ({valueOf}) => valueOf(schemaPath.country) === 'US',
      (schemaPath) => {
        // Only applied when country is US
        required(schemaPath.zipCode);
        pattern(schemaPath.zipCode, /^\d{5}(-\d{4})?$/);
      },
    );
  });
}
```

The `applyWhen()` function receives:

1. A path to apply logic to (often the root form path)
2. A reactive logic function that returns `true` (apply) or `false` (don't apply)
3. A schema function that defines the conditional rules

The conditional rules only run when the condition is true. This is useful for complex forms where validation rules or behavior changes based on user choices.

### Reusable schema functions

Extract common rule configurations into reusable functions:

```ts
import {SchemaPath, debounce, metadata, maxLength, form} from '@angular/forms/signals';
import {PLACEHOLDER} from './metadata-keys';

function emailFieldConfig(path: SchemaPath<string>) {
  debounce(path, 300);
  metadata(path, PLACEHOLDER, () => 'user@example.com');
  maxLength(path, 255);
}

// Use in multiple forms
const contactForm = form(contactModel, (schemaPath) => {
  emailFieldConfig(schemaPath.email);
  emailFieldConfig(schemaPath.alternateEmail);
});

const registrationForm = form(registrationModel, (schemaPath) => {
  emailFieldConfig(schemaPath.email);
});
```

This pattern is useful when you have standard field configurations that you use across multiple forms in your application.

## Next steps

To learn more about Signal Forms, check out these related guides:

- [Field State Management](guide/forms/signals/field-state-management) - Learn how to use the state signals created by these functions in your templates and component logic
- [Validation](guide/forms/signals/validation) - Learn about validation rules and error handling
- [Custom Controls](guide/forms/signals/custom-controls) - Learn how custom controls can read metadata and state to configure themselves automatically
