// One simulated device: the app's real modules and stores, started the way
// the app starts them (startSync), against the real server through a
// Transport. A crash discards every module and the transport, and starts
// again from what the device had stored.
import { vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { Transport } from './transport'
import { copyIndexedDb, memoryStorage, storageEntries } from './storage'
import { startDevice, within } from './setup'
import type { Device } from './setup'
import type { SimUser } from './server'
import type { PoolObject } from '@/types/pool'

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
  private device!: Device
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

  // Starts on a device that already holds what an earlier build stored
  static async startFrom(
    user: SimUser,
    indexedDb: IDBFactory,
    storage: Storage
  ): Promise<SimClient> {
    const client = new SimClient(user)
    client.indexedDb = indexedDb
    client.storage = storage
    await client.boot()
    return client
  }

  // Starts the app as a page load does, delivering everything until started
  async boot({ blockWrites = false } = {}): Promise<void> {
    vi.resetModules()
    this.transport = new Transport(this.user.cookie, { blockWrites })
    this.device = {
      fetch: this.transport.fetch,
      WebSocket: this.transport.WebSocket,
      indexedDB: this.indexedDb,
      localStorage: this.storage,
    }
    this.transport.device = this.device
    startDevice(this.device)
    this.app = await this.run(loadApp)
    let started = false
    const starting = this.run(async () => {
      await this.app.auth.initialize()
      if (this.app.auth.isAuthenticated) {
        await this.app.startSync()
      }
    }).finally(() => {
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

  // Runs code as this start of the app, as a user's tap does
  run<T>(fn: () => T): T {
    return within(this.device, fn)
  }

  // Kills the app wherever it is, and starts it again from what it stored,
  // less the databases it is told to forget
  async crash({
    forget = [] as string[],
    blockWrites = false,
  } = {}): Promise<void> {
    this.transport.kill()
    this.indexedDb = await copyIndexedDb(this.indexedDb, forget)
    this.storage = memoryStorage(storageEntries(this.storage))
    // The server finishes what it was sent, whether the client lives or not
    await this.transport.drained()
    await this.boot({ blockWrites })
  }

  // What the user sees: every object with its pending changes applied
  localState(): PoolObject[] {
    const pool = this.app.pool
    return [...pool.objects.keys()].flatMap((type) => pool.getAll(type))
  }
}
