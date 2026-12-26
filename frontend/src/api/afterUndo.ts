/**
 * Requests that go straight to the server, held back while the user can
 * still undo them. Signing out, leaving the page and closing the app send
 * them at once, as the user was told it's done.
 *
 * Changes to pool objects use `useUndoDelete` instead, which also works
 * offline.
 */
interface Waiting {
  send: () => Promise<void>
  timer: ReturnType<typeof setTimeout>
}

const waiting = new Set<Waiting>()
const underway = new Set<Promise<void>>()

/** Gives a function that takes it back, and says whether that was in time. */
export function sendAfterUndo(
  send: () => Promise<void>,
  delayMs: number
): () => boolean {
  const request: Waiting = {
    send,
    timer: setTimeout(() => start(request), delayMs),
  }
  waiting.add(request)

  return () => {
    clearTimeout(request.timer)
    return waiting.delete(request)
  }
}

/** Sends everything still waiting, and is done once all of it is answered. */
export async function sendWithoutUndo(): Promise<void> {
  for (const request of [...waiting]) {
    start(request)
  }
  await Promise.all(underway)
}

function start(request: Waiting): void {
  clearTimeout(request.timer)
  waiting.delete(request)
  const answered = untilAnswered(request)
  underway.add(answered)
  void answered.then(() => underway.delete(answered))
}

async function untilAnswered({ send }: Waiting): Promise<void> {
  try {
    await send()
  } catch {
    // The API client has told the user
  }
}

// The best a closing page can do: the browser may still drop the request
window.addEventListener('pagehide', () => void sendWithoutUndo())
