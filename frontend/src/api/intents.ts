import type { PoolObject } from '@/types/pool'

// Named intents (doc/sync/protocol-redesign.md, section 5): what a pending
// change means, so its effect can be recomputed against the latest server
// state (SYNC-G-404) instead of kept as a snapshot. `apply` must be pure and
// deterministic (SYNC-G-405): same input, same output, nothing changed.
//
// A name is never removed or changed in meaning while a supported client
// may have queued it (SYNC-G-101); a changed argument shape is a new name.
export interface IntentRef {
  name: string
  args: unknown
}

type Apply = (current: PoolObject, args: never) => Partial<PoolObject>

const registry = new Map<string, Apply>()

function register<A>(
  name: string,
  apply: (current: PoolObject, args: A) => Partial<PoolObject>
): void {
  registry.set(name, apply as Apply)
}

// The intent's effect on `current`, or undefined when this build doesn't
// know the intent or can't recompute it (the recorded changes stand in for
// it then, and the change stays pending until the server decides)
export function applyIntent(
  intent: IntentRef,
  current: PoolObject
): Partial<PoolObject> | undefined {
  const apply = registry.get(intent.name)
  if (!apply) return undefined
  try {
    return apply(current, intent.args as never)
  } catch {
    return undefined
  }
}

function dateRangeIds(current: PoolObject): string[] {
  return (current as unknown as { dateRangeIds?: string[] }).dateRangeIds ?? []
}

register<{ dateRangeId: string }>(
  'datePoll.addDateRange',
  (current, { dateRangeId }) => {
    const ids = dateRangeIds(current)
    if (ids.includes(dateRangeId)) {
      return { dateRangeIds: ids } as Partial<PoolObject>
    }
    return { dateRangeIds: [...ids, dateRangeId] } as Partial<PoolObject>
  }
)

register<{ dateRangeId: string }>(
  'datePoll.removeDateRange',
  (current, { dateRangeId }) =>
    ({
      dateRangeIds: dateRangeIds(current).filter((id) => id !== dateRangeId),
    }) as Partial<PoolObject>
)

// Every intent this build knows, for tests that cover them all
export function knownIntents(): string[] {
  return [...registry.keys()]
}
