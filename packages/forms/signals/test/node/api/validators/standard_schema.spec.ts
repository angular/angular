/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {ApplicationRef, computed, Injector, linkedSignal, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import * as z from 'zod';
import {
  disabled,
  form,
  hidden,
  schema,
  validateHttp,
  validateStandardSchema,
} from '../../../../public_api';

interface Flight {
  id: number;
  from: string;
  to: string;
  date: string;
  delayed: boolean;
  delay: number;
  delayReason: string;
}

interface Trip {
  departure: Flight;
  return: Flight;
}

describe('standard schema integration', () => {
  it('should evaluate an async schema once per value across sync and async rules and recover', async () => {
    const validator = z.string().refine(async (value) => value === 'valid');
    const check = spyOn(validator['~standard'], 'validate').and.callThrough();
    const model = signal('invalid');
    const f = form(model, (path) => validateStandardSchema(path, validator), {
      injector: TestBed.inject(Injector),
    });
    const appRef = TestBed.inject(ApplicationRef);
    await appRef.whenStable();
    expect(f().invalid()).toBeTrue();
    expect(f().errors()[0].kind).toBe('standardSchema');
    expect(check).toHaveBeenCalledOnceWith('invalid');
    model.set('valid');
    await appRef.whenStable();
    expect(f().valid()).toBeTrue();
    expect(check.calls.allArgs()).toEqual([['invalid'], ['valid']]);
  });

  it('should perform sync validation using a standard schema', async () => {
    const injector = TestBed.inject(Injector);

    const zodName = z.object({
      first: z.string().min(2),
      last: z.string().min(3),
    });

    const nameForm = form(
      signal({first: '', last: ''}),
      (p) => {
        validateStandardSchema(p, zodName);
      },
      {injector},
    );

    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: 'Too small: expected string to have >=2 characters',
        }),
      }),
    ]);
    expect(nameForm.last().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: 'Too small: expected string to have >=3 characters',
        }),
      }),
    ]);
  });

  it('should perform async validation using a standard schema', async () => {
    const injector = TestBed.inject(Injector);

    const zodNameAsync = z
      .object({
        first: z.string().min(2),
        last: z.string().min(3),
      })
      .refine(() => Promise.resolve());

    const nameForm = form(
      signal({first: '', last: ''}),
      (p) => {
        validateStandardSchema(p, zodNameAsync);
      },
      {injector},
    );

    expect(nameForm.first().errors()).toEqual([]);
    expect(nameForm.last().errors()).toEqual([]);

    await TestBed.inject(ApplicationRef).whenStable();

    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: 'Too small: expected string to have >=2 characters',
        }),
      }),
    ]);
    expect(nameForm.last().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: 'Too small: expected string to have >=3 characters',
        }),
      }),
    ]);
  });

  it('should support a partial schema', () => {
    const zodFlight = z.object({
      from: z.string().min(3),
      to: z.string().min(3),
    });

    const s = schema<Flight>((p) => {
      validateStandardSchema(p, zodFlight);
    });

    // Just expect schema to be defined, really just interested in testing the typing.
    expect(s).toBeDefined();
  });

  it('should support zod looseObject', () => {
    const zodFlight = z.looseObject({
      from: z.string().min(3),
      to: z.string().min(3),
    });

    const s = schema<Flight>((p) => {
      validateStandardSchema(p, zodFlight);
    });

    // Just expect schema to be defined, really just interested in testing the typing.
    expect(s).toBeDefined();
  });

  it('should support zod looseObject on child', () => {
    const zodFlight = z.looseObject({
      from: z.string().min(3),
      to: z.string().min(3),
    });

    const zodTrip = z.object({
      departure: zodFlight,
      return: zodFlight,
    });

    const s = schema<Trip>((p) => {
      validateStandardSchema(p, zodTrip);
    });

    // Just expect schema to be defined, really just interested in testing the typing.
    expect(s).toBeDefined();
  });

  it('should type error on incompatible zod schema', () => {
    const zodFlight = z.looseObject({
      from: z.string().min(3),
      to: z.string().min(3),
      invalid: z.string(),
    });

    const s = schema<Flight>((p) => {
      // @ts-expect-error
      validateStandardSchema(p, zodFlight);
    });

    // Just expect schema to be defined, really just interested in testing the typing.
    expect(s).toBeDefined();
  });

  it('should not allow unknown path', () => {
    const zodName = z.object({
      first: z.string().min(2),
      last: z.string().min(3),
    });

    const s = schema((p) => {
      //@ts-expect-error
      validateStandardSchema(p, zodName);
    });

    // Just expect schema to be defined, really just interested in testing the typing.
    expect(s).toBeDefined();
  });

  it('should treat empty value as subject to the given standard schema', () => {
    const model = signal('');
    const f = form(
      model,
      (p) => {
        validateStandardSchema(p, z.string().min(10));
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f().errors().length).toBe(1);
  });

  it('should set the error message from the schema issue', () => {
    const model = signal({age: -5});
    const f = form(
      model,
      (p) => {
        validateStandardSchema(p.age, z.number().min(0, {message: 'Age must be non-negative'}));
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f.age().errors()[0].message).toBe('Age must be non-negative');
  });

  it('should report an issue with an unknown path on the validated field', () => {
    const model = signal({name: ''});
    const f = form(
      model,
      (p) => {
        validateStandardSchema(
          p,
          z.object({name: z.string()}).superRefine((_, ctx) => {
            ctx.addIssue({code: 'custom', message: 'Wrong.', path: ['ghost']});
          }),
        );
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f().errors()).toEqual([
      jasmine.objectContaining({kind: 'standardSchema', message: 'Wrong.', fieldTree: f}),
    ]);
  });

  it('should report an issue whose path runs through an unknown key on the validated field', () => {
    const model = signal({name: ''});
    const f = form(
      model,
      (p) => {
        validateStandardSchema(
          p,
          z.object({name: z.string()}).superRefine((_, ctx) => {
            ctx.addIssue({code: 'custom', message: 'Wrong.', path: ['ghost', 'name']});
          }),
        );
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f().errors()).toEqual([
      jasmine.objectContaining({kind: 'standardSchema', message: 'Wrong.', fieldTree: f}),
    ]);
    expect(f.name().errors()).toEqual([]);
  });

  it('should report an issue for a missing nested key on the deepest existing field', () => {
    const model = signal<{address: {street?: string}; name: string}>({
      address: {},
      name: 'Alice',
    });
    const f = form(
      model,
      (p) => {
        validateStandardSchema(
          p,
          z
            .object({
              address: z.object({street: z.string().optional()}),
              name: z.string(),
            })
            .superRefine((_, ctx) => {
              ctx.addIssue({
                code: 'custom',
                message: 'Street is required.',
                path: ['address', 'street'],
              });
            }),
        );
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    const expectedError = jasmine.objectContaining({
      kind: 'standardSchema',
      message: 'Street is required.',
      fieldTree: f.address,
    });
    expect(f.address().errors()).toEqual([expectedError]);
    expect(f.address().valid()).toBe(false);
    expect(f().errors()).toEqual([]);
    expect(f().errorSummary()).toEqual([expectedError]);
  });

  it('should suppress an issue for a missing nested key when its sub-group is disabled', () => {
    const model = signal<{address: {street?: string}; name: string}>({
      address: {},
      name: 'Alice',
    });
    const f = form(
      model,
      (p) => {
        disabled(p.address);
        validateStandardSchema(
          p,
          z
            .object({
              address: z.object({street: z.string().optional()}),
              name: z.string(),
            })
            .superRefine((_, ctx) => {
              ctx.addIssue({
                code: 'custom',
                message: 'Street is required.',
                path: ['address', 'street'],
              });
            }),
        );
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f.address().errors()).toEqual([]);
    expect(f().valid()).toBe(true);
    expect(f().errorSummary()).toEqual([]);
  });

  it('should suppress an issue for a missing nested key when its sub-group is hidden', () => {
    const model = signal<{address: {street?: string}; name: string}>({
      address: {},
      name: 'Alice',
    });
    const f = form(
      model,
      (p) => {
        hidden(p.address);
        validateStandardSchema(
          p,
          z
            .object({
              address: z.object({street: z.string().optional()}),
              name: z.string(),
            })
            .superRefine((_, ctx) => {
              ctx.addIssue({
                code: 'custom',
                message: 'Street is required.',
                path: ['address', 'street'],
              });
            }),
        );
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f.address().errors()).toEqual([]);
    expect(f().valid()).toBe(true);
    expect(f().errorSummary()).toEqual([]);
  });

  it('should move an issue to the nested field once the missing key appears', () => {
    const model = signal<{address: {street?: string}}>({address: {}});
    const f = form(
      model,
      (p) => {
        validateStandardSchema(
          p,
          z
            .object({
              address: z.object({street: z.string().optional()}),
            })
            .superRefine((_, ctx) => {
              ctx.addIssue({
                code: 'custom',
                message: 'Street is required.',
                path: ['address', 'street'],
              });
            }),
        );
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f.address().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        message: 'Street is required.',
        fieldTree: f.address,
      }),
    ]);

    model.set({address: {street: ''}});

    expect(f.address().errors()).toEqual([]);
    expect(f.address.street).toBeDefined();
    expect(f.address.street!().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        message: 'Street is required.',
        fieldTree: f.address.street,
      }),
    ]);
  });

  it('should report an issue targeting an array proxy property on the array field', () => {
    const model = signal({items: ['a']});
    const f = form(
      model,
      (p) => {
        validateStandardSchema(
          p,
          z.object({items: z.array(z.string())}).superRefine((_, ctx) => {
            ctx.addIssue({
              code: 'custom',
              message: 'Invalid length.',
              path: ['items', 'length'],
            });
          }),
        );
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f.items().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        message: 'Invalid length.',
        fieldTree: f.items,
      }),
    ]);
    expect(f().errors()).toEqual([]);
    expect(f().valid()).toBe(false);
  });

  it('should handle path segments and symbol keys without throwing', () => {
    const secretKey = Symbol('secret');
    const customSchema = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: () => ({
          issues: [
            {message: 'Segment issue.', path: [{key: 'address'}, {key: 'street'}]},
            {message: 'Symbol issue.', path: [secretKey, 'nested']},
          ],
        }),
      },
    };
    const model = signal<{address: {street?: string}}>({address: {}});
    const f = form(
      model,
      (p) => {
        validateStandardSchema(p, () => customSchema);
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f.address().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        message: 'Segment issue.',
        fieldTree: f.address,
      }),
    ]);
    expect(f().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        message: 'Symbol issue.',
        fieldTree: f,
      }),
    ]);
  });

  it('should report an async issue for a missing nested key on the deepest existing field', async () => {
    const asyncSchema = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: () =>
          Promise.resolve({
            issues: [{message: 'Async missing street.', path: ['address', 'street']}],
          }),
      },
    };
    const model = signal<{address: {street?: string}; name: string}>({
      address: {},
      name: 'Alice',
    });
    const f = form(
      model,
      (p) => {
        validateStandardSchema(p, () => asyncSchema);
      },
      {
        injector: TestBed.inject(Injector),
      },
    );

    expect(f.address().errors()).toEqual([]);

    await TestBed.inject(ApplicationRef).whenStable();

    expect(f.address().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        message: 'Async missing street.',
        fieldTree: f.address,
      }),
    ]);
    expect(f().errors()).toEqual([]);
  });

  it('should support reactive schema using computed signal', () => {
    const minLength = signal(2);

    const zodSchema = computed(() =>
      z.object({
        first: z.string().min(minLength()),
        last: z.string().min(3),
      }),
    );

    const nameForm = form(
      signal({first: 'A', last: 'B'}),
      (p) => {
        validateStandardSchema(p, () => zodSchema());
      },
      {injector: TestBed.inject(Injector)},
    );

    // Initially, first name should have error (length 1, min 2)
    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 2 character/),
        }),
      }),
    ]);

    // Change minLength to 1, should remove error
    minLength.set(1);
    expect(nameForm.first().errors()).toEqual([]);

    // Change minLength to 3, should add error again
    minLength.set(3);
    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 3 character/),
        }),
      }),
    ]);
  });

  it('should support reactive schema using signal', () => {
    const minLength = signal(2);

    const nameForm = form(
      signal({first: 'A', last: 'B'}),
      (p) => {
        validateStandardSchema(p, () =>
          z.object({
            first: z.string().min(minLength()),
            last: z.string().min(3),
          }),
        );
      },
      {injector: TestBed.inject(Injector)},
    );

    // Initially, first name should have error (length 1, min 2)
    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 2 character/),
        }),
      }),
    ]);

    // Change minLength to 1, should remove error
    minLength.set(1);
    expect(nameForm.first().errors()).toEqual([]);

    // Change minLength to 5, should add error again
    minLength.set(5);
    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 5 character/),
        }),
      }),
    ]);
  });

  it('should support reactive schema using linkedSignal', () => {
    const minFirstLength = signal(2);
    const minLastLength = linkedSignal(() => minFirstLength() + 1);

    const nameForm = form(
      signal({first: 'A', last: 'BB'}),
      (p) => {
        validateStandardSchema(p, () =>
          z.object({
            first: z.string().min(minFirstLength()),
            last: z.string().min(minLastLength()),
          }),
        );
      },
      {injector: TestBed.inject(Injector)},
    );

    // Initially, first needs 2 chars, last needs 3 chars (2+1)
    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 2 character/),
        }),
      }),
    ]);
    expect(nameForm.last().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 3 character/),
        }),
      }),
    ]);

    // Change minFirstLength to 1, linkedSignal auto-updates to 2
    minFirstLength.set(1);
    expect(nameForm.first().errors()).toEqual([]);
    expect(nameForm.last().errors()).toEqual([]);

    // Change minFirstLength to 4, linkedSignal auto-updates to 5
    minFirstLength.set(4);
    expect(nameForm.first().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 4 character/),
        }),
      }),
    ]);
    expect(nameForm.last().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 5 character/),
        }),
      }),
    ]);
  });

  it('should support reactive schema using LogicFn with field context', () => {
    type FormModel = {
      type: 'email' | 'phone';
      value: string;
    };

    const model = signal<FormModel>({type: 'email', value: 'invalid'});
    const nameForm = form(
      model,
      (p) => {
        validateStandardSchema(p, (ctx) => {
          const formValue = ctx.value();
          if (formValue.type === 'email') {
            return z.object({
              type: z.literal('email'),
              value: z.email(),
            });
          } else {
            return z.object({
              type: z.literal('phone'),
              value: z.string().regex(/^\d{3}-\d{3}-\d{4}$/),
            });
          }
        });
      },
      {injector: TestBed.inject(Injector)},
    );

    // Initially type is 'email', value should have email error
    expect(nameForm.value().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Invalid email/),
        }),
      }),
    ]);

    // Change to phone type, should validate as phone number
    model.set({type: 'phone', value: '123-456-7890'});
    expect(nameForm.value().errors()).toEqual([]);

    // Invalid phone number
    model.set({type: 'phone', value: 'invalid-phone'});
    expect(nameForm.value().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Invalid/),
        }),
      }),
    ]);
  });

  it('should support returning undefined to skip validation conditionally', () => {
    type FormModel = {
      validationEnabled: boolean;
      name: string;
    };

    const model = signal<FormModel>({validationEnabled: true, name: 'A'});
    const nameForm = form(
      model,
      (p) => {
        validateStandardSchema(p, (ctx) => {
          const formValue = ctx.value();
          // Skip validation when disabled
          if (!formValue.validationEnabled) {
            return undefined;
          }
          return z.object({
            validationEnabled: z.boolean(),
            name: z.string().min(3),
          });
        });
      },
      {injector: TestBed.inject(Injector)},
    );

    // Initially validation is enabled, name should have error (length 1, min 3)
    expect(nameForm.name().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 3 character/),
        }),
      }),
    ]);

    // Disable validation - should skip validation entirely
    model.set({validationEnabled: false, name: 'A'});
    expect(nameForm.name().errors()).toEqual([]);

    // Re-enable validation - errors should appear again
    model.set({validationEnabled: true, name: 'A'});
    expect(nameForm.name().errors()).toEqual([
      jasmine.objectContaining({
        kind: 'standardSchema',
        issue: jasmine.objectContaining({
          message: jasmine.stringMatching(/Too small|String must contain at least 3 character/),
        }),
      }),
    ]);
  });

  it('should support an async validator alongside validateStandardSchema', () => {
    const Schema = z.object({code: z.string().min(1)});

    const injector = TestBed.inject(Injector);
    const model = signal({code: ''});

    function createForm() {
      form(
        model,
        (p) => {
          validateStandardSchema(p, Schema); // (A) schema validation
          validateHttp(p.code, {
            request: ({value}) => `/api/check?code=${value()}`,
            onSuccess: () => null,
            onError: () => null,
          });
        },
        {injector},
      );
    }

    expect(createForm).not.toThrow();
  });
});
