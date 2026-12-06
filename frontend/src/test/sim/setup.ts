// Setup for the sync simulation. The real network classes are kept here for
// the harness and transport before a simulated client replaces the globals.
// Sockets use `ws`: Node's built-in WebSocket dispatches Node events, which
// jsdom's Event global breaks.
import 'fake-indexeddb/auto'
import NodeWebSocket from 'ws'

export const realFetch: typeof fetch = globalThis.fetch.bind(globalThis)
export const RealWebSocket = NodeWebSocket as unknown as typeof WebSocket
