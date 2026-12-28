// One browser profile, as the tabs of the app open in it share it: its
// IndexedDB and localStorage, a BroadcastChannel between its tabs, and Web
// Locks, which hold a lock for one tab at a time and pass it on when that
// tab closes. Some browsers have no Web Locks; a Browser made without them
// offers none.
//
// A tab that closes, or crashes, stops at once: its channels go quiet and
// its locks pass on, whatever its code still had running.
import { IDBFactory } from 'fake-indexeddb'
import { memoryStorage } from './storage'
import { MutationLedger } from './transport'
import { within } from './setup'
import type { Device } from './setup'

type Channel = {
  name: string
  device: Device
  receive(data: unknown): void
}

type Waiter = { device: Device; grant: () => void }

type LockWork = (lock: Lock | null) => Promise<unknown>

export class Browser {
  readonly indexedDb: IDBFactory = new IDBFactory()
  readonly storage: Storage = memoryStorage()
  // Every mutation any tab sent again after its success reached it: they
  // share one client id and one count of mutations (SYNC-G-111)
  readonly ledger = new MutationLedger()
  readonly webLocks: boolean
  private channels = new Set<Channel>()
  private focused: Device | null = null
  private closed = new WeakSet<Device>()
  private holders = new Map<string, Device>()
  private waiting = new Map<string, Waiter[]>()

  constructor({ webLocks = true } = {}) {
    this.webLocks = webLocks
  }

  // Gives a tab, on `device`, its view of the browser
  open(device: Device): void {
    this.focus(device)
    device.hasFocus = () => this.focused === device
    device.BroadcastChannel = this.channelFor(device)
    if (this.webLocks) {
      device.locks = this.locksFor(device)
    }
  }

  // The user goes to a tab
  focus(device: Device): void {
    this.focused = device
  }

  close(device: Device): void {
    this.closed.add(device)
    for (const channel of [...this.channels]) {
      if (channel.device === device) {
        this.channels.delete(channel)
      }
    }
    for (const [name, holder] of [...this.holders]) {
      if (holder === device) {
        this.holders.delete(name)
        this.grantNext(name)
      }
    }
  }

  // The tab holding a lock, if any
  holder(name: string): Device | undefined {
    return this.holders.get(name)
  }

  private channelFor(device: Device): typeof BroadcastChannel {
    const isClosed = () => this.closed.has(device)
    const join = (entry: Channel) => this.channels.add(entry)
    const leave = (entry: Channel) => this.channels.delete(entry)
    const broadcast = (from: Channel, data: unknown) =>
      this.broadcast(from, data)
    class SimBroadcastChannel {
      readonly name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      private entry: Channel

      constructor(name: string) {
        this.name = name
        this.entry = {
          name,
          device,
          receive: (data) => this.onmessage?.({ data } as MessageEvent),
        }
        if (!isClosed()) {
          join(this.entry)
        }
      }

      postMessage(data: unknown): void {
        if (!isClosed()) {
          broadcast(this.entry, data)
        }
      }

      close(): void {
        leave(this.entry)
      }
    }
    return SimBroadcastChannel as unknown as typeof BroadcastChannel
  }

  // To every other open channel of that name, in a later task, as the tab
  // that owns it
  private broadcast(from: Channel, data: unknown): void {
    const copy = structuredClone(data)
    for (const channel of this.channels) {
      if (channel !== from && channel.name === from.name) {
        setTimeout(() => {
          if (this.channels.has(channel)) {
            within(channel.device, () => channel.receive(copy))
          }
        }, 0)
      }
    }
  }

  private locksFor(device: Device): LockManager {
    const wait = (name: string, callback: LockWork): Promise<unknown> =>
      new Promise((resolve) => {
        const grant = () => {
          within(device, () => {
            void Promise.resolve(callback({ name, mode: 'exclusive' })).then(
              (result) => {
                if (this.holders.get(name) === device) {
                  this.holders.delete(name)
                  this.grantNext(name)
                }
                resolve(result)
              }
            )
          })
        }
        const queue = this.waiting.get(name) ?? []
        queue.push({ device, grant })
        this.waiting.set(name, queue)
        if (!this.holders.has(name)) {
          this.grantNext(name)
        }
      })
    const request = (
      name: string,
      ...rest: [LockWork] | [LockOptions, LockWork]
    ): Promise<unknown> => {
      let options: LockOptions = {}
      let work: LockWork
      if (rest.length === 2) {
        ;[options, work] = rest
      } else {
        ;[work] = rest
      }
      if (options.ifAvailable && this.holders.has(name)) {
        return work(null)
      } else {
        return wait(name, work)
      }
    }
    return { request } as unknown as LockManager
  }

  // In a later task, as a browser grants it
  private grantNext(name: string): void {
    const queue = this.waiting.get(name) ?? []
    let next = queue.shift()
    while (next && this.closed.has(next.device)) {
      next = queue.shift()
    }
    if (next) {
      const waiter = next
      this.holders.set(name, waiter.device)
      setTimeout(() => {
        if (this.holders.get(name) === waiter.device) {
          waiter.grant()
        }
      }, 0)
    }
  }
}
