/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

// Needed for the global `Zone` ambient types to be available.
import type {} from 'zone.js';

import {
  ApplicationRef,
  ɵChangeDetectionScheduler as ChangeDetectionScheduler,
  ComponentMirror,
  ComponentRef,
  createComponent,
  EnvironmentInjector,
  EventEmitter,
  ɵgetDirectives as getDirectives,
  Injector,
  ɵisViewDirty as isViewDirty,
  ɵmarkForRefresh as markForRefresh,
  NgZone,
  ɵNotificationSource as NotificationSource,
  OutputRef,
  reflectComponentType,
  Type,
  ɵViewRef as ViewRef,
} from '@angular/core';
import {merge, Observable, ReplaySubject} from 'rxjs';
import {switchMap} from 'rxjs/operators';

import {
  NgElementStrategy,
  NgElementStrategyEvent,
  NgElementStrategyFactory,
} from './element-strategy';
import {extractProjectableNodes} from './extract-projectable-nodes';
import {getHostDirectiveBindings, HostDirectiveOutputMetadata, scheduler} from './utils';

interface HostDirectiveInputTarget {
  directiveType: Type<unknown>;
  directivePropName: string;
}

/** Time in milliseconds to wait before destroying the component ref when disconnected. */
const DESTROY_DELAY = 10;

/**
 * Factory that creates new ComponentNgElementStrategy instance. Gets the component factory with the
 * constructor's injector's factory resolver and passes that factory to each strategy.
 */
export class ComponentNgElementStrategyFactory implements NgElementStrategyFactory {
  componentMirror: ComponentMirror<any>;

  inputMap: Map<string, string> = new Map<string, string>();
  hostDirectiveInputMap: Map<string, HostDirectiveInputTarget> = new Map();
  hostDirectiveOutputs: HostDirectiveOutputMetadata[] = [];

  constructor(private component: Type<any>) {
    this.componentMirror = reflectComponentType(component)!;
    const componentPropNames = new Set<string>();
    for (const input of this.componentMirror.inputs) {
      this.inputMap.set(input.propName, input.templateName);
      componentPropNames.add(input.propName);
    }

    const {inputs: hostInputs, outputs: hostOutputs} = getHostDirectiveBindings(component);
    for (const input of hostInputs) {
      if (
        !componentPropNames.has(input.propName) &&
        !this.hostDirectiveInputMap.has(input.propName)
      ) {
        this.inputMap.set(input.propName, input.templateName);
        this.hostDirectiveInputMap.set(input.propName, {
          directiveType: input.directiveType,
          directivePropName: input.directivePropName,
        });
      }
    }
    this.hostDirectiveOutputs = hostOutputs;
  }

  create(injector: Injector): ComponentNgElementStrategy {
    return new ComponentNgElementStrategy(
      this.component,
      injector,
      this.inputMap,
      this.hostDirectiveInputMap,
      this.hostDirectiveOutputs,
    );
  }
}

/**
 * Creates and destroys a component ref using a component factory and handles change detection
 * in response to input changes.
 */
export class ComponentNgElementStrategy implements NgElementStrategy {
  // Subject of `NgElementStrategyEvent` observables corresponding to the component's outputs.
  private eventEmitters = new ReplaySubject<Observable<NgElementStrategyEvent>[]>(1);

  /** Merged stream of the component's output events. */
  readonly events: Observable<NgElementStrategyEvent> = this.eventEmitters.pipe(
    switchMap((emitters) => merge(...emitters)),
  );

  /** Reference to the component that was created on connect. */
  private componentRef: ComponentRef<any> | null = null;

  /** Callback function that when called will cancel a scheduled destruction on the component. */
  private scheduledDestroyFn: (() => void) | null = null;

  /** Initial input values that were set before the component was created. */
  private readonly initialInputValues = new Map<string, any>();

  /** Service for setting zone context. */
  private readonly ngZone: NgZone;

  /** The zone the element was created in or `null` if Zone.js is not loaded. */
  private readonly elementZone: Zone | null;

  /**
   * The `ApplicationRef` shared by all instances of this custom element (and potentially others).
   */
  private readonly appRef: ApplicationRef;

  /**
   * Angular's change detection scheduler, which works independently of zone.js.
   */
  private cdScheduler: ChangeDetectionScheduler;

  /** Cached host directive instances keyed by directive type. */
  private hostDirectiveInstances: Map<Type<unknown>, any> | null = null;

  constructor(
    private component: Type<any>,
    private injector: Injector,
    private inputMap: Map<string, string>,
    private hostDirectiveInputMap: Map<string, HostDirectiveInputTarget> = new Map(),
    private hostDirectiveOutputs: readonly HostDirectiveOutputMetadata[] = [],
  ) {
    this.ngZone = this.injector.get(NgZone);
    this.appRef = this.injector.get(ApplicationRef);
    this.cdScheduler = injector.get(ChangeDetectionScheduler);
    this.elementZone = typeof Zone === 'undefined' ? null : this.ngZone.run(() => Zone.current);
  }

  /**
   * Initializes a new component if one has not yet been created and cancels any scheduled
   * destruction.
   */
  connect(element: HTMLElement): void {
    this.runInZone(() => {
      // If the element is marked to be destroyed, cancel the task since the component was
      // reconnected
      if (this.scheduledDestroyFn !== null) {
        this.scheduledDestroyFn();
        this.scheduledDestroyFn = null;
        return;
      }

      if (this.componentRef === null) {
        this.initializeComponent(element);
      }
    });
  }

  /**
   * Schedules the component to be destroyed after some small delay in case the element is just
   * being moved across the DOM.
   */
  disconnect(): void {
    this.runInZone(() => {
      // Return if there is no componentRef or the component is already scheduled for destruction
      if (this.componentRef === null || this.scheduledDestroyFn !== null) {
        return;
      }

      // Schedule the component to be destroyed after a small timeout in case it is being
      // moved elsewhere in the DOM
      this.scheduledDestroyFn = scheduler.schedule(() => {
        if (this.componentRef !== null) {
          this.componentRef.destroy();
          this.componentRef = null;
          this.hostDirectiveInstances = null;
        }
      }, DESTROY_DELAY);
    });
  }

  /**
   * Returns the component property value. If the component has not yet been created, the value is
   * retrieved from the cached initialization values.
   */
  getInputValue(property: string): any {
    return this.runInZone(() => {
      if (this.componentRef === null) {
        return this.initialInputValues.get(property);
      }

      const hostInput = this.hostDirectiveInputMap.get(property);
      if (hostInput) {
        return this.getHostDirectiveInstance(hostInput.directiveType)?.[
          hostInput.directivePropName
        ];
      }

      return this.componentRef.instance[property];
    });
  }

  /**
   * Sets the input value for the property. If the component has not yet been created, the value is
   * cached and set when the component is created.
   */
  setInputValue(property: string, value: any): void {
    if (this.componentRef === null) {
      this.initialInputValues.set(property, value);
      return;
    }

    this.runInZone(() => {
      this.componentRef!.setInput(this.inputMap.get(property) ?? property, value);

      // `setInput` won't mark the view dirty if the input didn't change from its previous value.
      if (isViewDirty(this.componentRef!.hostView as ViewRef<unknown>)) {
        // `setInput` will have marked the view dirty already, but also mark it for refresh. This
        // guarantees the view will be checked even if the input is being set from within change
        // detection. This provides backwards compatibility, since we used to unconditionally
        // schedule change detection in addition to the current zone run.
        markForRefresh(this.componentRef!.changeDetectorRef as ViewRef<unknown>);

        // Notifying the scheduler with `NotificationSource.CustomElement` causes a `tick()` to be
        // scheduled unconditionally, even if the scheduler is otherwise disabled.
        this.cdScheduler.notify(NotificationSource.CustomElement);
      }
    });
  }

  /**
   * Creates a new component through the component factory with the provided element host and
   * sets up its initial inputs, listens for outputs changes, and runs an initial change detection.
   */
  protected initializeComponent(element: HTMLElement): void {
    const childInjector = Injector.create({providers: [], parent: this.injector});
    const projectableNodes = extractProjectableNodes(
      element,
      reflectComponentType(this.component)!.ngContentSelectors as string[],
    );
    this.componentRef = createComponent(this.component, {
      environmentInjector: this.injector as EnvironmentInjector,
      elementInjector: childInjector,
      hostElement: element,
      projectableNodes,
    });

    this.initializeInputs();
    this.initializeOutputs(this.componentRef);

    this.appRef.attachView(this.componentRef.hostView);
    this.componentRef.hostView.detectChanges();
  }

  /** Set any stored initial inputs on the component's properties. */
  protected initializeInputs(): void {
    for (const [propName, value] of this.initialInputValues) {
      this.setInputValue(propName, value);
    }

    this.initialInputValues.clear();
  }

  /** Sets up listeners for the component's outputs so that the events stream emits the events. */
  protected initializeOutputs(componentRef: ComponentRef<any>): void {
    const componentOutputs: Observable<NgElementStrategyEvent>[] = reflectComponentType(
      this.component,
    )!.outputs.map(({propName, templateName}) => {
      const emitter: EventEmitter<any> | OutputRef<any> = componentRef.instance[propName];
      return new Observable((observer) => {
        const sub = emitter.subscribe((value) => observer.next({name: templateName, value}));
        return () => sub.unsubscribe();
      });
    });

    const hostDirectiveEmitters: Observable<NgElementStrategyEvent>[] = [];
    for (const {directiveType, directivePropName, templateName} of this.hostDirectiveOutputs) {
      const directiveInstance = this.getHostDirectiveInstance(directiveType);
      const emitter: EventEmitter<any> | OutputRef<any> | undefined =
        directiveInstance?.[directivePropName];
      if (!emitter) {
        continue;
      }
      hostDirectiveEmitters.push(
        new Observable((observer) => {
          const sub = emitter.subscribe((value) => observer.next({name: templateName, value}));
          return () => sub.unsubscribe();
        }),
      );
    }

    this.eventEmitters.next([...componentOutputs, ...hostDirectiveEmitters]);
  }

  /** Lazily resolves and caches a host directive instance applied to the component host. */
  private getHostDirectiveInstance(directiveType: Type<unknown>): any {
    if (this.componentRef === null) {
      return undefined;
    }

    if (this.hostDirectiveInstances === null) {
      this.hostDirectiveInstances = new Map();
      const directives = getDirectives(this.componentRef.location.nativeElement);
      for (const directive of directives) {
        this.hostDirectiveInstances.set(directive.constructor as Type<unknown>, directive);
      }
    }

    if (!this.hostDirectiveInstances.has(directiveType)) {
      const instance = this.componentRef.injector.get(directiveType, null);
      this.hostDirectiveInstances.set(directiveType, instance);
    }

    return this.hostDirectiveInstances.get(directiveType);
  }

  /** Runs in the angular zone, if present. */
  private runInZone(fn: () => unknown) {
    return this.elementZone && Zone.current !== this.elementZone ? this.ngZone.run(fn) : fn();
  }
}
