// Whether a request failed without an answer from the server. By
// specification fetch() only rejects with a TypeError when the network fails,
// so there is no need to match its message, which differs per browser and
// version. An answer that isn't JSON comes from something in between, such as
// a captive portal: a SyntaxError, in Safari as a DOMException.
export function isNetworkError(e: unknown): boolean {
  if (e instanceof DOMException) {
    return ['TimeoutError', 'AbortError', 'SyntaxError'].includes(e.name)
  } else {
    return e instanceof TypeError || e instanceof SyntaxError
  }
}

// The HTTP status a failed request was answered with, if it got an answer
export function statusOf(e: unknown): number | undefined {
  return (e as { status?: number } | null | undefined)?.status
}
