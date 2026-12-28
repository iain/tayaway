// One simulated device: the app's real modules and stores, started the way
// the app starts them (startSync), against the real server through a
// Transport. A crash discards every module and the transport, and starts
// again from what the device had stored.
import { vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { MutationLedger, Transport } from './transport'
import type { SentReport } from './transport'
import {
  copyIndexedDb,
  loadIndexedDb,
  memoryStorage,
  storageEntries,
} from './storage'
import type { DatabaseDump } from './storage'
import { CrashPoints } from './crashPoints'
import { endDevice, hideAndShow, startDevice, within } from './setup'
import type { Device } from './setup'
import type { SimUser } from './server'
import { OBJECT_TYPES, type PoolObject } from '@/types/pool'
import { Scope } from '@/api/scope'
import type { StoredCommand } from '@/api/commandDb'
import { Browser } from './browser'

const COMMAND_QUEUE = 'tayaway-command-queue'
const SYNC_REPORTS = 'tayaway_sync_reports'
// A start needs two answers in a row, the greeting and the pull's, and the
// transport waits up to 3 s for each
const CATCH_UP_LIMIT_MS = 8_000

// What a crash that struck mid-step left behind: what the user saw at that
// moment, and the commands the disk held
export type Strike = {
  shown: PoolObject[]
  commands: StoredCommand[]
}

function commandsOn(disk: DatabaseDump[]): StoredCommand[] {
  const queue = disk.find((dump) => dump.name === COMMAND_QUEUE)
  const commands = queue?.stores.find((store) => store.name === 'commands')
  return (commands?.values ?? []) as StoredCommand[]
}

async function loadApp() {
  const [
    pinia,
    auth,
    objectPool,
    commandQueue,
    websocket,
    workspace,
    taskLists,
    syncStatus,
    startSync,
    tabs,
  ] = await Promise.all([
    import('pinia'),
    import('@/stores/auth'),
    import('@/stores/objectPool'),
    import('@/stores/commandQueue'),
    import('@/stores/websocket'),
    import('@/stores/workspace'),
    import('@/stores/taskLists'),
    import('@/stores/syncStatus'),
    import('@/api/startSync'),
    import('@/api/tabCoordinator'),
  ])
  pinia.setActivePinia(pinia.createPinia())
  return {
    auth: auth.useAuthStore(),
    pool: objectPool.useObjectPoolStore(),
    commandQueue: commandQueue.useCommandQueueStore(),
    websocket: websocket.useWebSocketStore(),
    workspace: workspace.useWorkspaceStore(),
    taskLists: taskLists.useTaskListsStore(),
    syncStatus: syncStatus.useSyncStatusStore(),
    startSync: startSync.startSync,
    // This start's place among the tabs of its browser
    tabs: tabs.tabCoordinator,
  }
}

export type App = Awaited<ReturnType<typeof loadApp>>

export class SimClient {
  user: SimUser
  transport!: Transport
  app!: App
  private device!: Device
  private crashPoints!: CrashPoints
  private atStrike: {
    shown: PoolObject[]
    storage: [string, string][]
  } | null = null
  // Every sync report the server accepted from any start of the app
  readonly reportsSent: SentReport[] = []
  // Every mutation any start of the app sent again after its success
  // reached it (SYNC-G-111)
  readonly ledger: MutationLedger
  private indexedDb: IDBFactory = new IDBFactory()
  private storage: Storage = memoryStorage()
  // Where the app runs. A client given a browser is one tab of it, sharing
  // its storage with the others; one without has a browser to itself,
  // without Web Locks, so it sends as soon as it starts
  private browser: Browser
  private readonly tab: boolean

  private constructor(user: SimUser, browser?: Browser) {
    this.user = user
    if (browser) {
      this.browser = browser
      this.tab = true
      this.indexedDb = browser.indexedDb
      this.storage = browser.storage
      this.ledger = browser.ledger
    } else {
      this.browser = new Browser({ webLocks: false })
      this.tab = false
      this.ledger = new MutationLedger()
    }
  }

  // With `browser`, opens a tab of it
  static async start(
    user: SimUser,
    { browser }: { browser?: Browser } = {}
  ): Promise<SimClient> {
    const client = new SimClient(user, browser)
    await client.boot()
    return client
  }

  // Starts on a device that already holds what an earlier build stored.
  // With `crashAfter`, a crash is armed for that start (see armCrash)
  static async startFrom(
    user: SimUser,
    indexedDb: IDBFactory,
    storage: Storage,
    crashAfter: number | null = null
  ): Promise<SimClient> {
    const client = new SimClient(user)
    client.indexedDb = indexedDb
    client.storage = storage
    await client.boot({ crashAfter })
    return client
  }

  // Starts the app as a page load does, delivering everything until
  // started, or until a crash armed with `crashAfter` strikes (see armCrash).
  // Without `settle`, what arrives after the start stays pending
  async boot({
    blockWrites = false,
    crashAfter = null as number | null,
    settle = true,
  } = {}): Promise<void> {
    vi.resetModules()
    this.transport = new Transport(this.user.cookie, {
      blockWrites,
      reports: this.reportsSent,
      ledger: this.ledger,
    })
    this.crashPoints = new CrashPoints(this.indexedDb)
    if (crashAfter !== null) {
      this.armCrash(crashAfter)
    }
    if (this.device) {
      this.browser.close(this.device)
    }
    this.device = {
      fetch: this.transport.fetch,
      WebSocket: this.transport.WebSocket,
      indexedDB: this.crashPoints.factory,
      localStorage: this.storage,
    }
    this.browser.open(this.device)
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
    // A start a crash cut short may never settle; it must not fail the run
    starting.catch(() => undefined)
    while (!started && !this.struck) {
      await this.transport.quiet()
      const next = this.transport.pending[0]
      if (next) {
        next.deliver()
      }
    }
    if (this.struck) {
      return
    }
    await starting
    if (settle) {
      await this.transport.deliverAll()
    }
  }

  // Delivers everything until the app has the personal scope and the
  // workspace up to date. The network going quiet doesn't tell: under load
  // the server's answer can come after that
  async untilCaughtUp(
    workspaceId: string,
    { limitMs = CATCH_UP_LIMIT_MS } = {}
  ): Promise<void> {
    const behind = () =>
      [Scope.personal(), Scope.workspace(workspaceId)].filter(
        (scope) => !this.app.websocket.caughtUpScopes.includes(scope)
      )
    // The app keeps what it caught up on until its next connection is greeted
    const connected = () => this.app.websocket.state === 'authenticated'
    const caughtUp = () => connected() && behind().length === 0
    await this.deliverUntil(caughtUp, limitMs)
    if (!caughtUp()) {
      throw new Error(
        `The app did not catch up in ${limitMs} ms: ${this.app.websocket.state}, behind on [${behind().join(', ')}]`
      )
    }
  }

  // Delivers everything until the queue is empty. The app starts sending by
  // itself, which can be after it caught up
  async untilSent(): Promise<void> {
    const sent = () => this.app.commandQueue.pendingCount === 0
    await this.deliverUntil(sent, CATCH_UP_LIMIT_MS)
  }

  private async deliverUntil(
    done: () => boolean,
    limitMs: number
  ): Promise<void> {
    const giveUpAt = Date.now() + limitMs
    do {
      await this.transport.deliverAll()
    } while (!done() && Date.now() < giveUpAt)
  }

  // Runs code as this start of the app, as a user's tap does
  run<T>(fn: () => T): T {
    this.browser.focus(this.device)
    return within(this.device, fn)
  }

  // Kills the app wherever it is, and starts it again from what it stored,
  // less the databases it is told to forget. With `crashAfter`, a crash is
  // armed for the new start as it starts. A tab closes and opens again on
  // what its browser holds, which its other tabs may go on changing
  async crash({
    forget = [] as string[],
    blockWrites = false,
    crashAfter = null as number | null,
    settle = true,
  } = {}): Promise<void> {
    this.crashPoints.disarm()
    this.transport.kill()
    if (this.tab) {
      this.close()
    } else {
      endDevice(this.device)
      this.indexedDb = await copyIndexedDb(this.indexedDb, forget)
      this.storage = memoryStorage(storageEntries(this.storage))
    }
    // The server finishes what it was sent, whether the client lives or not
    await this.transport.drained()
    await this.boot({ blockWrites, crashAfter, settle })
  }

  // Signs in again with a new session after the last one ended, as the
  // login page does, and starts from what the app stored
  async signInAgain(cookie: string): Promise<void> {
    this.user = { ...this.user, cookie }
    await this.crash()
  }

  // Kills the app just before it begins its IndexedDB transaction after
  // the next `after` ones, wherever it is then: in the middle of a tap, of
  // handling a response, of a drain
  armCrash(after: number): void {
    this.crashPoints.arm(after, () => {
      this.atStrike = {
        shown: this.localState(),
        storage: storageEntries(this.storage),
      }
      this.transport.kill()
      if (this.tab) {
        this.close()
      } else {
        endDevice(this.device)
      }
    })
  }

  // Closes the tab for good, wherever its code is
  close(): void {
    this.crashPoints.kill()
    this.transport.kill()
    this.browser.close(this.device)
  }

  // The user leaves this start of the app and comes back to it
  hideAndShow(): void {
    this.browser.focus(this.device)
    hideAndShow(this.device)
  }

  disarm(): void {
    this.crashPoints.disarm()
  }

  get armed(): boolean {
    return this.crashPoints.armed
  }

  get struck(): boolean {
    return this.crashPoints.struck
  }

  // Starts the app again from what it stored when the armed crash struck
  async finishCrash(): Promise<Strike> {
    const disk = await this.crashPoints.diskAtStrike()
    const { shown, storage } = this.atStrike!
    this.atStrike = null
    if (!this.tab) {
      this.indexedDb = await loadIndexedDb(disk)
      this.storage = memoryStorage(storage)
    }
    await this.transport.drained()
    await this.boot()
    return { shown, commands: commandsOn(disk) }
  }

  // Every sync report this device made: those sent, and those still stored
  reports(): SentReport[] {
    const stored = this.storage.getItem(SYNC_REPORTS) ?? '[]'
    return [...this.reportsSent, ...(JSON.parse(stored) as SentReport[])]
  }

  // The commands this start of the app has stored
  async storedCommands(): Promise<StoredCommand[]> {
    return this.run(async () => {
      const { getPendingCommands } = await import('@/api/commandDb')
      return getPendingCommands()
    })
  }

  // What the pool cache holds of a scope
  async cached(
    scope: Scope
  ): Promise<{ cursor?: string | null; objects: PoolObject[] }> {
    return within(this.device, async () => {
      const { loadMeta, loadObjectsByType } = await import('@/api/poolDb')
      const { cursors } = await loadMeta()
      const objects = await Promise.all(
        OBJECT_TYPES.map((type) => loadObjectsByType(scope, type))
      )
      return { cursor: cursors.get(scope), objects: objects.flat() }
    })
  }

  // What the user sees: every object with its pending changes applied
  localState(): PoolObject[] {
    const pool = this.app.pool
    return OBJECT_TYPES.flatMap((type) => pool.getAll(type))
  }
}
