import { deleteDB } from 'idb'

const LIMIT_MS = 2_000

// Fails when a tab that doesn't let go has it open. The browser doesn't always
// say so: not when opening it waits for that tab already. It is still deleted
// then once that tab lets go.
export function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const blocked = () => reject(new Error(`Another tab uses ${name}`))
    const timer = setTimeout(blocked, LIMIT_MS)
    deleteDB(name, { blocked })
      .then(resolve, reject)
      .finally(() => clearTimeout(timer))
  })
}
