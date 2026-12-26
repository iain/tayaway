/**
 * The fields of `data` whose values differ from what the user saw; one that is
 * undefined counts as unchanged. When one field of a group changed, the whole
 * group is given, for fields the server takes only together.
 */
export function changedFields<T extends object>(
  seen: object | undefined,
  data: T,
  groups: (keyof T)[][] = []
): Partial<T> {
  const before = (seen ?? {}) as Partial<T>
  const keys = Object.keys(data) as (keyof T)[]
  const changed = new Set(
    keys.filter((key) => data[key] !== undefined && data[key] !== before[key])
  )
  for (const group of groups) {
    if (group.some((key) => changed.has(key))) {
      for (const key of group) {
        if (data[key] !== undefined) changed.add(key)
      }
    }
  }

  const fields: Partial<T> = {}
  for (const key of changed) {
    fields[key] = data[key]
  }
  return fields
}
