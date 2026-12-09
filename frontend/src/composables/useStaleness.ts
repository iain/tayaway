// Thresholds for cache staleness tiers (in milliseconds)
export const STALENESS_THRESHOLDS = {
  // Under 5 minutes: data is fresh, no indicator needed
  STALE_MS: 5 * 60 * 1000,
  // 5 minutes – 24 hours: subtle "Last synced X ago" indicator
  WARNING_MS: 24 * 60 * 60 * 1000,
  // Over a day, however long: amber banner warning
} as const

export type StalenessLevel = 'fresh' | 'stale' | 'warning'

/**
 * Compute the staleness level of cached data given its syncedAt timestamp.
 *
 * - fresh:   < 5 minutes old — show nothing
 * - stale:   5 min – 24 hours old — show "Last synced X ago" in connection badge
 * - warning: a day old or more — show amber banner
 */
export function getStaleness(
  syncedAt: string,
  now: number = Date.now()
): StalenessLevel {
  const ageMs = now - new Date(syncedAt).getTime()

  if (ageMs < STALENESS_THRESHOLDS.STALE_MS) return 'fresh'
  if (ageMs < STALENESS_THRESHOLDS.WARNING_MS) return 'stale'
  return 'warning'
}

/**
 * Return the number of full days since syncedAt (clamped to 0).
 * Used for the warning banner copy: "offline for X days".
 *
 * Accepts an optional `now` so callers that re-render on a ticking clock
 * (e.g. the AuthenticatedLayout staleness banner) can pass their reactive
 * value and make the result update as time passes. Defaults to Date.now()
 * for one-shot callers.
 */
export function staleDays(syncedAt: string, now: number = Date.now()): number {
  const ageMs = now - new Date(syncedAt).getTime()
  return Math.max(0, Math.floor(ageMs / 86400000))
}
