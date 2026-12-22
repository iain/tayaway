let count = 0

export function countSignIn(): void {
  count++
}

// Call it when sending a request: the function it returns tells whether
// someone signed in since. A refusal is then about an earlier session and
// says nothing about the current one (SYNC-G-115).
export function watchForSignIn(): () => boolean {
  const countAtStart = count
  return () => count !== countAtStart
}

// Not an ApiError with status 401, because the current session wasn't refused
export class EarlierSessionError extends Error {
  constructor() {
    super('This request was sent before the latest sign-in')
    this.name = 'EarlierSessionError'
  }
}
