import { deleteDB } from 'idb'

export function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // Else it would wait for as long as a tab that doesn't let go has it open
    const blocked = () => reject(new Error(`Another tab uses ${name}`))
    deleteDB(name, { blocked }).then(resolve, reject)
  })
}
