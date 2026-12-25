// Whether a request failed without an answer from the server. By
// specification fetch() only rejects with a TypeError when the network fails,
// so there is no need to match its message, which differs per browser and
// version.
export function isNetworkError(e: unknown): boolean {
  if (isFromElsewhere(e)) {
    return true
  } else if (e instanceof DOMException) {
    return e.name === 'TimeoutError' || e.name === 'AbortError'
  } else {
    return e instanceof TypeError
  }
}

// Something between the app and the server answered instead, such as a captive
// portal. Its good answers aren't JSON; Safari rejects those with a
// DOMException instead of a SyntaxError.
export function isFromElsewhere(e: unknown): boolean {
  if (e instanceof AnsweredElsewhereError) {
    return true
  } else {
    return (
      (e instanceof DOMException || e instanceof Error) &&
      e.name === 'SyntaxError'
    )
  }
}

class AnsweredElsewhereError extends Error {
  constructor(status: number) {
    super(`Something other than the server answered with ${status}`)
    this.name = 'AnsweredElsewhereError'
  }
}

// Throws when an error answer isn't the server's, so that nobody takes it for
// the server's decision
export function requireOwnAnswer(response: Response): void {
  if (onlyServerDecides(response.status) && !isFromServer(response.headers)) {
    throw new AnsweredElsewhereError(response.status)
  }
}

// A proxy refuses these for what the request itself is, such as its size, so
// they are final whoever answers
const ABOUT_THE_REQUEST = [400, 413, 414, 431]
const NETWORK_AUTHENTICATION_REQUIRED = 511

// Not for a server error (5xx), which a proxy sends on the server's behalf
function onlyServerDecides(status: number): boolean {
  if (status >= 400 && status < 500) {
    return !ABOUT_THE_REQUEST.includes(status)
  } else {
    return status === NETWORK_AUTHENTICATION_REQUIRED
  }
}

// Every error of the server has a JSON body or, without a body, a request id
function isFromServer(headers: Headers): boolean {
  const type = headers.get('Content-Type') ?? ''
  return type.startsWith('application/json') || headers.has('X-Request-ID')
}

// The HTTP status a failed request was answered with, if it got an answer
export function statusOf(e: unknown): number | undefined {
  return (e as { status?: number } | null | undefined)?.status
}
