// One simulated device: the app's real modules and stores, started the way
// the app starts them (startSync), against the real server through a
// Transport. A crash discards every module and the transport, and starts
// again from what the device had stored.
import { vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { Transport } from './transport'
import { copyIndexedDb, memoryStorage, storageEntries } from './storage'
import type { SimUser } from './server'

async function loadApp() {
  const [
    pinia,
    auth,
    objectPool,
    commandQueue,
    websocket,
    workspace,
    taskLists,
    startSync,
  ] = await Promise.all([
    import('pinia'),
    import('@/stores/auth'),
    import('@/stores/objectPool'),
    import('@/stores/commandQueue'),
    import('@/stores/websocket'),
    import('@/stores/workspace'),
    import('@/stores/taskLists'),
    import('@/api/startSync'),
  ])
  pinia.setActivePinia(pinia.createPinia())
  return {
    auth: auth.useAuthStore(),
    pool: objectPool.useObjectPoolStore(),
    commandQueue: commandQueue.useCommandQueueStore(),
    websocket: websocket.useWebSocketStore(),
    workspace: workspace.useWorkspaceStore(),
    taskLists: taskLists.useTaskListsStore(),
    startSync: startSync.startSync,
  }
}

export type App = Awaited<ReturnType<typeof loadApp>>

export class SimClient {
  readonly user: SimUser
  transport!: Transport
  app!: App
  private indexedDb: IDBFactory = new IDBFactory()
  private storage: Storage = memoryStorage()

  private constructor(user: SimUser) {
    this.user = user
  }

  static async start(user: SimUser): Promise<SimClient> {
    const client = new SimClient(user)
    await client.boot()
    return client
  }

  // Starts the app as a page load does, delivering everything until started
  async boot(): Promise<void> {
    vi.resetModules()
    this.transport = new Transport(this.user.cookie)
    Object.assign(globalThis, {
      indexedDB: this.indexedDb,
      fetch: this.transport.fetch,
      WebSocket: this.transport.WebSocket,
    })
    Object.defineProperty(window, 'localStorage', {
      writable: true,
      value: this.storage,
    })
    this.app = await loadApp()
    let started = false
    const starting = (async () => {
      await this.app.auth.initialize()
      if (this.app.auth.isAuthenticated) {
        await this.app.startSync()
      }
    })().finally(() => {
      started = true
    })
    while (!started) {
      await this.transport.quiet()
      const next = this.transport.pending[0]
      if (next) {
        next.deliver()
      }
    }
    await starting
    await this.transport.deliverAll()
  }

  // Kills the app wherever it is, and starts it again from what it stored
  async crash(): Promise<void> {
    this.transport.kill()
    this.indexedDb = await copyIndexedDb(this.indexedDb)
    this.storage = memoryStorage(storageEntries(this.storage))
    await this.boot()
  }
}
