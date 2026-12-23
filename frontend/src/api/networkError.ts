// Whether a request failed without an answer. By specification fetch() only
// rejects with a TypeError when the network fails, so there is no need to
// match its message, which differs per browser and version.
export function isNetworkError(e: unknown): boolean {
  if (e instanceof DOMException) {
    return e.name === 'TimeoutError' || e.name === 'AbortError'
  } else {
    return e instanceof TypeError
  }
}
