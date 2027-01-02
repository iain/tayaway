import { webcrypto } from 'node:crypto'
import { vi } from 'vitest'

// jsdom has no crypto.subtle. An object of its own for each test file, as
// untilQuiet replaces the function.
Object.defineProperty(crypto, 'subtle', {
  configurable: true,
  value: { digest: webcrypto.subtle.digest.bind(webcrypto.subtle) },
})

// Response is Node's own, so its json() throws Node's SyntaxError, which isn't an
// instanceof the Error in a test file. This one parses with the test file's JSON.
// A real fetch, AbortSignal or structuredClone that fails still gives Node's.
Response.prototype.json = async function () {
  return JSON.parse(await this.text())
}

// Node's BroadcastChannel reaches every test file that ran in the same worker,
// where a leftover command queue would answer as if it were another tab. So each
// file gets channels of its own.
const testFileId = crypto.randomUUID()
globalThis.BroadcastChannel = class extends BroadcastChannel {
  constructor(name: string) {
    super(`${testFileId} ${name}`)
  }
}

// Specs spy on these functions, which jsdom's own localStorage doesn't allow
const localStorageMock = (() => {
  let store: Record<string, string> = {}
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    // Storage keeps strings only, as browsers do: null becomes "null"
    setItem: vi.fn((key: string, value: string) => {
      store[key] = String(value)
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key]
    }),
    clear: vi.fn(() => {
      store = {}
    }),
    get length() {
      return Object.keys(store).length
    },
    key: vi.fn((index: number) => Object.keys(store)[index] ?? null),
  }
})()
Object.defineProperty(window, 'localStorage', {
  writable: true,
  value: localStorageMock,
})

// jsdom doesn't implement HTMLDialogElement.showModal / close yet. Polyfill
// them as minimal no-ops so components built on native <dialog> (BaseModal)
// can mount and we can dispatch the close/cancel events the real element
// would fire. Guarded so a future jsdom that ships the real methods isn't
// silently overridden.
if (typeof HTMLDialogElement !== 'undefined') {
  if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
    HTMLDialogElement.prototype.showModal = function () {
      if (this.hasAttribute('open')) return
      this.setAttribute('open', '')
    }
  }
  if (typeof HTMLDialogElement.prototype.close !== 'function') {
    HTMLDialogElement.prototype.close = function () {
      if (!this.hasAttribute('open')) return
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }
  }
}

// Mock window.matchMedia for components that use it (e.g., useDarkMode)
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})
