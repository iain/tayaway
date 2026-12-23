// A copy of JSON data without Vue's reactive proxies, which IndexedDB can't
// store
export function plainCopy<T>(value: T): T {
  if (value === undefined) {
    return value
  } else {
    return JSON.parse(JSON.stringify(value)) as T
  }
}
