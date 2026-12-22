// How often someone signed in since the page loaded. A request notes it when
// sent: if it has gone up by the time a 401 arrives, the 401 is about an
// earlier session and says nothing about the current one (SYNC-G-115).
let count = 0

export function signInCount(): number {
  return count
}

export function countSignIn(): void {
  count++
}
