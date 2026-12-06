// Runs a change once, however many times it is asked for
export function once(change: () => void): {
  run: () => void
  ran: () => boolean
} {
  let done = false
  return {
    run: () => {
      if (!done) {
        done = true
        change()
      }
    },
    ran: () => done,
  }
}
