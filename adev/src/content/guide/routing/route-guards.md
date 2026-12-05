# Control route access with guards

CRITICAL: Never rely on client-side guards as the sole source of access control. All JavaScript that runs in a web browser can be modified by the user running the browser. Always enforce user authorization server-side, in addition to any client-side guards.

Route guards are functions that control whether a user can navigate to or leave a particular route. They are like checkpoints that manage whether a user can access specific routes. Common examples of using route guards include authentication and access control.

## Creating a route guard

You can generate a route guard using the Angular CLI:

```bash
ng generate guard CUSTOM_NAME
```

This will prompt you to select which [type of route guard](#types-of-route-guards) to use and then create the corresponding `CUSTOM_NAME-guard.ts` file.

TIP: You can also create a route guard manually by creating a separate TypeScript file in your Angular project. Developers typically add a suffix of `-guard.ts` in the filename to distinguish it from other files.

## Route guard return types

All route guards share the same possible return types. This gives you flexibility in how you control navigation:

| Return types                    | Description                                                                       |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `boolean`                       | `true` allows navigation, `false` blocks it (see note for `CanMatch` route guard) |
| `UrlTree` or `RedirectCommand`  | Redirects to another route instead of blocking                                    |
| `Promise<T>` or `Observable<T>` | Router uses the first emitted value and then unsubscribes                         |

NOTE: A route guard must emit a value. An `Observable` that completes without emitting, such as `EMPTY` or any `Observable<never>`, leaves the router without a result, so the navigation fails with an RxJS `EmptyError`. This often comes from a request that an interceptor cancels. If your source can complete empty, give it a value with `defaultIfEmpty(false)`.

NOTE: `CanMatch` is different. When it returns `false`, Angular tries other matching routes instead of blocking navigation.

## Types of route guards

Angular provides four types of route guards, each serving different purposes:

<docs-pill-row>
  <docs-pill href="#canactivate" title="CanActivate"/>
  <docs-pill href="#canactivatechild" title="CanActivateChild"/>
  <docs-pill href="#candeactivate" title="CanDeactivate"/>
  <docs-pill href="#canmatch" title="CanMatch"/>
</docs-pill-row>

All the guards have access to [services provided at the route level](guide/di/defining-dependency-providers#route-providers) as well as route-specific information via the `route` argument.

### CanActivate

The `CanActivate` guard determines whether a user can access a route. It is most commonly used for authentication and authorization.

It has access to the following default arguments:

- `route`: `ActivatedRouteSnapshot` - Contains information about the route being activated
- `state`: `RouterStateSnapshot` - Contains the state the router is navigating to, not the current state (use `Router.routerState` for that)

It can return the [standard return guard types](#route-guard-return-types).

```ts
export const authGuard: CanActivateFn = (
  route: ActivatedRouteSnapshot,
  state: RouterStateSnapshot,
) => {
  const authService = inject(AuthService);
  return authService.isAuthenticated();
};
```

TIP: If you need to redirect the user, return a [`URLTree`](api/router/UrlTree) or [`RedirectCommand`](api/router/RedirectCommand). Do **not** return `false` and then programmatically `navigate` the user.

For more information, check out the [API docs for CanActivateFn](api/router/CanActivateFn).

### CanActivateChild

The `CanActivateChild` guard determines whether a user can access child routes of a particular parent route. This is useful when you want to protect an entire section of nested routes. In other words, `canActivateChild` runs for _all_ children. If there is a child component with another child component underneath of it, `canActivateChild` will run once for each of them.

It has access to the following default arguments:

- `childRoute`: `ActivatedRouteSnapshot` - Contains information about the "future" snapshot (i.e., state the router is attempting to navigate to) of the child route being activated
- `state`: `RouterStateSnapshot` - Contains the state the router is navigating to, not the current state (use `Router.routerState` for that)

It can return the [standard return guard types](#route-guard-return-types).

```ts
export const adminChildGuard: CanActivateChildFn = (
  childRoute: ActivatedRouteSnapshot,
  state: RouterStateSnapshot,
) => {
  const authService = inject(AuthService);
  return authService.hasRole('admin');
};
```

For more information, check out the [API docs for CanActivateChildFn](api/router/CanActivateChildFn).

### CanDeactivate

The `CanDeactivate` guard determines whether a user can leave a route. A common scenario is preventing navigation away from unsaved forms.

It has access to the following default arguments:

- `component`: `T` - The component instance being deactivated
- `currentRoute`: `ActivatedRouteSnapshot` - Contains information about the current route
- `currentState`: `RouterStateSnapshot` - Contains the current router state
- `nextState`: `RouterStateSnapshot` - Contains the next router state being navigated to

It can return the [standard return guard types](#route-guard-return-types).

```ts
export const unsavedChangesGuard: CanDeactivateFn<Form> = (
  component: Form,
  currentRoute: ActivatedRouteSnapshot,
  currentState: RouterStateSnapshot,
  nextState: RouterStateSnapshot,
) => {
  return component.hasUnsavedChanges()
    ? confirm('You have unsaved changes. Are you sure you want to leave?')
    : true;
};
```

For more information, check out the [API docs for CanDeactivateFn](api/router/CanDeactivateFn).

### CanMatch

The `CanMatch` guard determines whether a route can be matched during path matching. Unlike other guards, rejection falls through to try other matching routes instead of blocking navigation entirely. This can be useful for feature flags, A/B testing, or conditional route loading.

It has access to the following default arguments:

- `route`: `Route` - The route configuration being evaluated
- `segments`: `UrlSegment[]` - The URL segments that have not been consumed by previous parent route evaluations
- `currentSnapshot: PartialMatchRouteSnapshot` - The current route snapshot up to this point in the matching process

It can return the [standard return guard types](#route-guard-return-types), but when it returns `false`, Angular tries other matching routes instead of completely blocking navigation.

```ts
export const featureToggleGuard: CanMatchFn = (
  route: Route,
  segments: UrlSegment[],
  currentSnapshot: PartialMatchRouteSnapshot,
) => {
  const featureService = inject(FeatureService);
  return featureService.isFeatureEnabled('newDashboard');
};
```

It can also allow you to use different components for the same path.

```ts {header: "routes.ts"}
const routes: Routes = [
  {
    path: 'dashboard',
    component: AdminDashboard,
    canMatch: [adminGuard],
  },
  {
    path: 'dashboard',
    component: UserDashboard,
    canMatch: [userGuard],
  },
];
```

In this example, when the user visits `/dashboard`, the first one that matches the correct guard will be used.

For more information, check out the [API docs for CanMatchFn](api/router/CanMatchFn).

## Applying guards to routes

Once you've created your route guards, you need to configure them in your route definitions.

Guards are specified as arrays in the route configuration in order to allow you to apply multiple guards to a single route. The router starts the guards in the order they appear in the array, but it does not wait for one guard to finish before starting the next. Guards that return a `Promise` or an `Observable` therefore run concurrently.

The array order determines which result takes priority. Navigation continues only if every guard returns `true`. Otherwise the router uses the result of the first guard in the array that did not return `true`, even if a later guard finished earlier.

NOTE: Because asynchronous guards run concurrently, a guard must not rely on work done by an earlier guard in the same array, such as loading the current user. Put that work in a service that both guards use, or combine the checks into a single guard.

```ts
import {Routes} from '@angular/router';
import {authGuard} from './guards/auth.guard';
import {adminGuard} from './guards/admin.guard';
import {canDeactivateGuard} from './guards/can-deactivate.guard';
import {featureToggleGuard} from './guards/feature-toggle.guard';

const routes: Routes = [
  // Basic CanActivate - requires authentication
  {
    path: 'dashboard',
    component: Dashboard,
    canActivate: [authGuard],
  },

  // Multiple CanActivate guards - requires authentication AND admin role
  {
    path: 'admin',
    component: Admin,
    canActivate: [authGuard, adminGuard],
  },

  // CanActivate + CanDeactivate - protected route with unsaved changes check
  {
    path: 'profile',
    component: Profile,
    canActivate: [authGuard],
    canDeactivate: [canDeactivateGuard],
  },

  // CanActivateChild - protects all child routes
  {
    path: 'users', // /user - NOT protected
    canActivateChild: [authGuard],
    children: [
      // /users/list - PROTECTED
      {path: 'list', component: UserList},
      // /users/detail/:id - PROTECTED
      {path: 'detail/:id', component: UserDetail},
    ],
  },

  // CanMatch - conditionally matches route based on feature flag
  {
    path: 'beta-feature',
    component: BetaFeature,
    canMatch: [featureToggleGuard],
  },

  // Fallback route if beta feature is disabled
  {
    path: 'beta-feature',
    component: ComingSoon,
  },
];
```

## How guards run across parent and child routes

When a navigation leaves one route and activates several nested routes, the router runs their guards in a fixed order. For example, consider an app with the following routes, where the user is editing their profile and clicks a link to `/admin/users`:

```ts
const routes: Routes = [
  {
    path: 'profile/edit',
    component: EditProfile,
    canDeactivate: [unsavedChangesGuard],
  },
  {
    path: 'admin',
    component: Admin,
    canMatch: [isAdminGuard],
    canActivate: [authGuard],
    canActivateChild: [adminChildGuard],
    children: [{path: 'users', component: UserList, canActivate: [usersGuard]}],
  },
  {path: '**', component: NotFound},
];
```

The following diagram shows the order in which the router runs these guards:

```mermaid
---
config:
  flowchart:
    wrappingWidth: 320
---
flowchart TD
  request([Click a link to /admin/users]):::entryNode
  request --> match["<b>canMatch</b><br>isAdminGuard<br><small>(admin)</small>"]
  match -. "false" .-> next([Try the next route, here **]):::mutedNode
  match -- "true" --> guards

  subgraph guards [Guard checks]
    deact["<b>canDeactivate</b><br>unsavedChangesGuard<br><small>(profile/edit)</small>"] --> adminAct["<b>canActivate</b><br>authGuard<br><small>(admin)</small>"]
    adminAct --> child["<b>canActivateChild</b><br>adminChildGuard<br><small>(admin, for users)</small>"]
    child --> usersAct["<b>canActivate</b><br>usersGuard<br><small>(users)</small>"]
  end

  guards -- "false" --> cancel([NavigationCancel]):::warningNode
  usersAct -- "All true" --> done([Resolvers run, then NavigationEnd]):::successNode

  class guards groupBox
  class match,deact,adminAct,child,usersAct stepNode
  classDef sameWidth width:192px,x:-96px
  class match,deact,adminAct,child,usersAct sameWidth
```

- The router runs `canMatch` guards while it matches the URL to a route. If `isAdminGuard` returns `false`, the router doesn't cancel the navigation. It skips the `admin` route and tries the next one, so the user sees `NotFound`. Because `canMatch` runs before lazy loading, the router doesn't download a route's `loadChildren` code when its `canMatch` guard returns `false`.
- After matching, the router runs the `canDeactivate` guards of the routes the user is leaving. Then it runs the guards of the new routes from parent to child. For each route, it first runs the `canActivateChild` guards of its parent routes, then the route's own `canActivate` guards.
- The router stops at the first guard that doesn't return `true`. When a guard returns `false`, the router emits `NavigationCancel`. When it returns a `UrlTree` or a `RedirectCommand`, the router redirects to that URL. When it throws an error, the router emits `NavigationError`.

If the user then navigates from `/admin/users` to `/admin/settings`, the `admin` route stays active, so the router doesn't run `authGuard` again. It still runs `adminChildGuard` for the new child route. You can change when guards run again with the [`runGuardsAndResolvers`](api/router/RunGuardsAndResolvers) route option.
