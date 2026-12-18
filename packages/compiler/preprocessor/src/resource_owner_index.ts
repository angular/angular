/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

const NO_OWNERS: ReadonlySet<string> = new Set();

/**
 * A bidirectional index between files and the resources their processed output read, so an
 * invalidated resource finds its owners without scanning every file.
 */
export class ResourceOwnerIndex {
  private readonly resourcesByOwner = new Map<string, readonly string[]>();
  private readonly ownersByResource = new Map<string, Set<string>>();

  /** Replaces the resources recorded for `owner`; an empty list forgets the owner. */
  set(owner: string, resources: readonly string[]): void {
    this.delete(owner);
    if (resources.length === 0) {
      return;
    }
    const unique = Array.from(new Set(resources));
    this.resourcesByOwner.set(owner, unique);
    for (const resource of unique) {
      let owners = this.ownersByResource.get(resource);
      if (owners === undefined) {
        owners = new Set();
        this.ownersByResource.set(resource, owners);
      }
      owners.add(owner);
    }
  }

  delete(owner: string): void {
    const resources = this.resourcesByOwner.get(owner);
    if (resources === undefined) {
      return;
    }
    this.resourcesByOwner.delete(owner);
    for (const resource of resources) {
      const owners = this.ownersByResource.get(resource);
      if (owners === undefined) {
        continue;
      }
      owners.delete(owner);
      if (owners.size === 0) {
        this.ownersByResource.delete(resource);
      }
    }
  }

  /** The files whose recorded resources include `resource`. */
  ownersOf(resource: string): ReadonlySet<string> {
    return this.ownersByResource.get(resource) ?? NO_OWNERS;
  }

  /** The resources recorded for `owner`, if any. */
  resourcesOf(owner: string): readonly string[] | undefined {
    return this.resourcesByOwner.get(owner);
  }

  clear(): void {
    this.resourcesByOwner.clear();
    this.ownersByResource.clear();
  }
}
