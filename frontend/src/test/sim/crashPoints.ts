// Lets a crash strike just before any IndexedDB transaction one start of the
// app begins, not only when it is quiet. Between transactions the disk
// doesn't change, so these are every point a crash can leave a different
// disk behind.
//
// What the disk holds at the strike is read by a readonly transaction begun
// on each of the app's open connections at that moment: IndexedDB runs
// transactions over the same stores in the order they were begun, so it
// sees every transaction begun before the strike, committed, and none
// begun after it. The app's code keeps running after the strike, as a
// crashed start's may; it can't open a database any more, and what it
// writes lands after what was read.
import { IDBOpenDBRequest } from 'fake-indexeddb'
import { dumpDatabase, readStores } from './storage'
import { workedOnStorage } from './setup'
import type { DatabaseDump } from './storage'

// A request that never succeeds or fails, as one made by a dead page
function deadRequest(): IDBOpenDBRequest {
  return new IDBOpenDBRequest()
}

export class CrashPoints {
  // The factory to hand the app
  readonly factory: IDBFactory
  private real: IDBFactory
  private connections = new Set<IDBDatabase>()
  private countdown: number | null = null
  private onStrike: () => void = () => {}
  private reads: Promise<DatabaseDump>[] | null = null
  private killed = false

  constructor(real: IDBFactory) {
    this.real = real
    this.factory = new Proxy(real, {
      get: (target, name) => {
        if (name === 'open') {
          return (dbName: string, version?: number) =>
            this.open(dbName, version)
        } else if (name === 'deleteDatabase') {
          return (dbName: string) => this.deleteDatabase(dbName)
        }
        const value = Reflect.get(target, name, target)
        if (typeof value === 'function') {
          return value.bind(target)
        }
        return value
      },
    })
  }

  // Strikes just before the app begins its transaction after the next
  // `after` ones
  arm(after: number, onStrike: () => void): void {
    this.countdown = after
    this.onStrike = onStrike
  }

  disarm(): void {
    this.countdown = null
  }

  // The start's tab is gone: whatever of its code still runs can't open a
  // database or begin a transaction any more, as a closed tab's can't
  kill(): void {
    this.killed = true
  }

  get armed(): boolean {
    return this.countdown !== null
  }

  get struck(): boolean {
    return this.reads !== null
  }

  // Every database as it stood at the strike
  async diskAtStrike(): Promise<DatabaseDump[]> {
    const read = await Promise.all(this.reads!)
    const readNames = new Set(read.map((dump) => dump.name))
    // Databases the app had no connection to couldn't change after the
    // strike: it can't open them any more
    const unread: DatabaseDump[] = []
    for (const { name } of await this.real.databases()) {
      if (name && !readNames.has(name)) {
        unread.push(await dumpDatabase(this.real, name))
      }
    }
    return [...read, ...unread]
  }

  private open(name: string, version?: number): IDBOpenDBRequest {
    if (this.struck || this.killed) {
      return deadRequest()
    }
    const request = this.real.open(name, version)
    // Added before the app's own listeners, so the app only ever sees the
    // connection with its transactions watched
    request.addEventListener('success', () => this.watch(request.result))
    return request
  }

  private deleteDatabase(name: string): IDBOpenDBRequest {
    if (this.struck || this.killed) {
      return deadRequest()
    }
    return this.real.deleteDatabase(name)
  }

  private watch(db: IDBDatabase): void {
    this.connections.add(db)
    const transaction = db.transaction.bind(db)
    const close = db.close.bind(db)
    db.transaction = ((...args: Parameters<IDBDatabase['transaction']>) => {
      this.beforeTransaction()
      workedOnStorage()
      const begun = transaction(...args)
      begun.addEventListener('complete', workedOnStorage)
      return begun
    }) as IDBDatabase['transaction']
    db.close = () => {
      this.connections.delete(db)
      close()
    }
    db.addEventListener('close', () => this.connections.delete(db))
  }

  private beforeTransaction(): void {
    if (this.countdown !== null && this.countdown > 0) {
      this.countdown -= 1
    } else if (this.countdown !== null) {
      this.countdown = null
      this.strike()
    }
    if (this.killed) {
      throw new DOMException('The tab is gone', 'InvalidStateError')
    }
  }

  private strike(): void {
    this.reads = [...this.connections].map(async (db) => ({
      name: db.name,
      version: db.version,
      stores: await readStores(db),
    }))
    this.onStrike()
  }
}
