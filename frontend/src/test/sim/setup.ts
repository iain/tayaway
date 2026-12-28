// Setup for the sync simulation. The real network classes are kept here for
// the harness and transport before a simulated client replaces the globals.
// Sockets use `ws`: Node's built-in WebSocket dispatches Node events, which
// jsdom's Event global breaks.
import 'fake-indexeddb/auto'
import { AsyncLocalStorage } from 'node:async_hooks'
import NodeWebSocket from 'ws'

export const realFetch: typeof fetch = globalThis.fetch.bind(globalThis)
export const RealWebSocket = NodeWebSocket as unknown as typeof WebSocket

// What one start of the app reaches the outside world through. A crashed
// start's code can keep running (a timer, a callback), so each global below
// resolves to the device of the start whose code reads it: what a crashed
// start still does goes to its own dead transport and its own storage,
// never to the start that replaced it.
export type Device = {
  fetch: typeof fetch
  WebSocket: typeof WebSocket
  indexedDB: IDBFactory
  localStorage: Storage
  // How the start talks to the other tabs of its browser (see Browser)
  BroadcastChannel?: typeof BroadcastChannel
  locks?: LockManager
  // Whether the user is in this tab. A device without other tabs has them
  hasFocus?: () => boolean
}

const GLOBALS = [
  'fetch',
  'WebSocket',
  'indexedDB',
  'localStorage',
  'BroadcastChannel',
] as const

const running = new AsyncLocalStorage<Device>()
const real: Device = {
  fetch: realFetch,
  WebSocket: RealWebSocket,
  indexedDB: globalThis.indexedDB,
  localStorage: globalThis.localStorage,
}
let latest: Device = real
let registryOwner: Device = real

// The start whose code is running, or the latest
export function currentDevice(): Device {
  return running.getStore() ?? latest
}

// Code the harness calls outside any start, such as the test body, gets
// the latest start's device. The latest start owns the module registry,
// which it has just reset to load its own modules
export function startDevice(device: Device): void {
  latest = device
  registryOwner = device
}

// When each start last began work on its storage: under load the app takes
// a while from one IndexedDB transaction to the next, or to the request it
// sends after them, and is not quiet meanwhile
const storageWork = new WeakMap<Device, number>()

export function workedOnStorage(): void {
  storageWork.set(currentDevice(), Date.now())
}

export function lastStorageWork(device: Device): number {
  return storageWork.get(device) ?? 0
}

export function within<T>(device: Device, fn: () => T): T {
  return running.run(device, fn)
}

// A page's timers die with it: a crashed start's code is left with what is
// already under way, and starts nothing new on a timer. Not for tabs: they
// share one IndexedDB, whose callbacks can run as another tab
const ended = new WeakSet<Device>()

export function endDevice(device: Device): void {
  ended.add(device)
}

function whileAlive<A extends unknown[]>(
  callback: (...args: A) => void
): (...args: A) => void {
  const device = running.getStore()
  return (...args) => {
    if (device === undefined || !ended.has(device)) {
      callback(...args)
    }
  }
}

// Every start loads the app's modules again into the one module registry
// of the test (vi.resetModules), but a page has its own. What a start's
// code imports comes from the modules that start loaded: once a later
// start owns the registry, an earlier start that lives on gets its own
// copy back, and one that crashed gets nothing, as a dead page loads
// nothing more. Only a module a live start never loaded comes from the
// registry, as before.
type ModuleRunner = {
  cachedRequest(
    url: string,
    mod: { id: string },
    ...rest: unknown[]
  ): Promise<unknown>
}
const NEVER = new Promise<never>(() => {})
const loaded = new WeakMap<Device, Map<string, Promise<unknown>>>()

function modulesOf(device: Device): Map<string, Promise<unknown>> {
  if (!loaded.has(device)) loaded.set(device, new Map())
  return loaded.get(device)!
}

const runner = (
  globalThis as unknown as { __vitest_mocker__: { moduleRunner: ModuleRunner } }
).__vitest_mocker__.moduleRunner
const cachedRequest = runner.cachedRequest.bind(runner)
runner.cachedRequest = (url, mod, ...rest) => {
  const device = running.getStore() ?? latest
  const own = modulesOf(device).get(mod.id)
  if (ended.has(device)) {
    return NEVER
  } else if (device !== registryOwner && own) {
    return own
  } else {
    const exports = cachedRequest(url, mod, ...rest)
    if (device === registryOwner) {
      modulesOf(device).set(mod.id, exports)
    }
    return exports
  }
}

for (const target of new Set([globalThis, window])) {
  for (const name of ['setTimeout', 'setInterval'] as const) {
    const schedule = target[name] as (...args: unknown[]) => unknown
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      value: (callback: unknown, ...rest: unknown[]) => {
        if (typeof callback === 'function') {
          return schedule.call(
            target,
            whileAlive(callback as () => void),
            ...rest
          )
        } else {
          return schedule.call(target, callback, ...rest)
        }
      },
    })
  }
}

for (const target of new Set([globalThis, window])) {
  for (const name of GLOBALS) {
    Object.defineProperty(target, name, {
      configurable: true,
      get: () => currentDevice()[name],
    })
  }
}
Object.defineProperty(navigator, 'locks', {
  configurable: true,
  get: () => currentDevice().locks,
})

document.hasFocus = () => currentDevice().hasFocus?.() ?? true

// A crashed page's listeners die with it, but every start adds its own to
// the one jsdom document and window: each listener runs only while the
// start that added it is the latest, and as that start
function bindListeners(target: EventTarget): void {
  const add = target.addEventListener.bind(target)
  const remove = target.removeEventListener.bind(target)
  const bound = new Map<
    string,
    WeakMap<EventListenerOrEventListenerObject, EventListener>
  >()
  const boundFor = (type: string) => {
    if (!bound.has(type)) bound.set(type, new WeakMap())
    return bound.get(type)!
  }
  target.addEventListener = (type, listener, options) => {
    if (!listener) return
    const device = running.getStore() ?? latest
    const wrapper: EventListener = (event) => {
      if (device === latest) {
        within(device, () => {
          if (typeof listener === 'function') {
            listener.call(target, event)
          } else {
            listener.handleEvent(event)
          }
        })
      }
    }
    boundFor(type).set(listener, wrapper)
    add(type, wrapper, options)
  }
  target.removeEventListener = (type, listener, options) => {
    if (!listener) return
    remove(type, boundFor(type).get(listener) ?? listener, options)
  }
}
bindListeners(document)
bindListeners(window)

let visibility: DocumentVisibilityState = 'visible'
Object.defineProperty(document, 'visibilityState', {
  configurable: true,
  get: () => visibility,
})

// The user leaves the app and comes back to it: the latest start, or the
// one on `device` where several run side by side
export function hideAndShow(device: Device = latest): void {
  const before = latest
  latest = device
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  latest = before
}
