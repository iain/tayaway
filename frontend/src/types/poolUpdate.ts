import type { PoolObject, ObjectType } from './pool'

/** Reference to an object that's been deleted on the server. */
export interface DeletedObject {
  objectType: ObjectType
  id: string
}

/**
 * What `pool.applyUpdate()` takes, whatever the server's message looked
 * like, so the WebSocket protocol and the pool can change independently.
 *
 * - `replace`: the server's whole state of a scope. The pool replaces what
 *   it holds of that scope, except for local changes still on their way.
 * - `merge`: incremental update. New or updated objects in `objects` are
 *   imported; refs in `deleted` are cascade-removed.
 */
export type PoolUpdate =
  | { kind: 'replace'; objects: PoolObject[] }
  | { kind: 'merge'; objects?: PoolObject[]; deleted?: DeletedObject[] }
