// Whether a request failed without an answer from the server. By
// specification fetch() only rejects with a TypeError when the network fails,
// so there is no need to match its message, which differs per browser and
// version.
export function isNetworkError(e: unknown): boolean {
  if (isNotJson(e)) {
    return true
  } else if (e instanceof DOMException) {
    return e.name === 'TimeoutError' || e.name === 'AbortError'
  } else {
    return e instanceof TypeError
  }
}

// An answer that isn't JSON comes from something in between, such as a captive
// portal. Safari rejects with a DOMException instead of a SyntaxError.
export function isNotJson(e: unknown): boolean {
  return (
    (e instanceof DOMException || e instanceof Error) &&
    e.name === 'SyntaxError'
  )
}

// The HTTP status a failed request was answered with, if it got an answer
export function statusOf(e: unknown): number | undefined {
  return (e as { status?: number } | null | undefined)?.status
}
