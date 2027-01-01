// Every timer set since the last stop, by the app or by a test
const timers = new Set<ReturnType<typeof setTimeout>>()

for (const name of ['setTimeout', 'setInterval'] as const) {
  const schedule = globalThis[name] as unknown as (
    ...args: unknown[]
  ) => ReturnType<typeof setTimeout>
  globalThis[name] = ((...args: unknown[]) => {
    const timer = schedule(...args)
    timers.add(timer)
    return timer
  }) as never
}

// A page's timers end with it. Here they would go off in a later test, such as
// the one that sends a deletion once its Undo is gone, and work on its stores.
export function stopTimers(): void {
  timers.forEach((timer) => clearTimeout(timer))
  timers.clear()
}
