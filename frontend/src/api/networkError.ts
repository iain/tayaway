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

// The HTTP status a failed request was answered with, if it got an answer
export function statusOf(e: unknown): number | undefined {
  const status = (e as { status?: unknown } | null | undefined)?.status
  if (typeof status === 'number') {
    return status
  } else {
    return undefined
  }
}
