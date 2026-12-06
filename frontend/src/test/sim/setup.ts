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
}

const GLOBALS = ['fetch', 'WebSocket', 'indexedDB', 'localStorage'] as const

const running = new AsyncLocalStorage<Device>()
const real: Device = {
  fetch: realFetch,
  WebSocket: RealWebSocket,
  indexedDB: globalThis.indexedDB,
  localStorage: globalThis.localStorage,
}
let latest: Device = real

// Code the harness calls outside any start, such as the test body, gets
// the latest start's device
export function startDevice(device: Device): void {
  latest = device
}

export function within<T>(device: Device, fn: () => T): T {
  return running.run(device, fn)
}

for (const target of new Set([globalThis, window])) {
  for (const name of GLOBALS) {
    Object.defineProperty(target, name, {
      configurable: true,
      get: () => (running.getStore() ?? latest)[name],
    })
  }
}
