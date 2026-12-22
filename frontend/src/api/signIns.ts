let count = 0
let endedCount = 0

export function countSignIn(): void {
  count++
}

export function countSessionEnd(): void {
  endedCount++
}

// Call it when sending a request: the function it returns tells whether
// someone signed in since. A refusal is then about an earlier session and
// says nothing about the current one (SYNC-G-115).
export function watchForSignIn(): () => boolean {
  const countAtStart = count
  return () => count !== countAtStart
}

// Likewise, but also tells whether the session ended. An answer then holds
// the data of a user who may not be the current one (SYNC-G-106).
export function watchForSessionChange(): () => boolean {
  const signedInSince = watchForSignIn()
  const endedCountAtStart = endedCount
  return () => signedInSince() || endedCount !== endedCountAtStart
}

// Not an ApiError with status 401, because the current session wasn't refused
export class EarlierSessionError extends Error {
  constructor() {
    super('You signed in again before this was done. Try again.')
    this.name = 'EarlierSessionError'
  }
}
