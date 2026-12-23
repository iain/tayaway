import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisterSWOptions } from 'vite-plugin-pwa/types'

const updateSW = vi.fn(async () => {})
let options: RegisterSWOptions
vi.mock('virtual:pwa-register', () => ({
  registerSW: (given: RegisterSWOptions) => {
    options = given
    return updateSW
  },
}))

let apply: (targetUrl?: string) => Promise<void>
const reloadAt = vi.fn()
vi.mock('@/api/autoUpdate', () => ({
  reloadAt,
  scheduleAutoUpdate: (given: typeof apply) => {
    apply = given
  },
}))

describe('applying a downloaded update', () => {
  let serviceWorker: EventTarget

  beforeEach(async () => {
    vi.useFakeTimers()
    updateSW.mockClear()
    reloadAt.mockClear()
    serviceWorker = new EventTarget()
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: serviceWorker,
    })
    const { registerServiceWorker } = await import('./registerSW')
    registerServiceWorker()
  })

  afterEach(() => {
    vi.useRealTimers()
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
  })

  function register(waiting: object | null): void {
    const registration = Object.assign(new EventTarget(), { waiting })
    options.onRegisteredSW?.(
      '/sw.js',
      registration as unknown as ServiceWorkerRegistration
    )
    options.onNeedRefresh?.()
  }

  it('reloads once the new version is in control', async () => {
    register({})

    await apply('/tasks')
    expect(updateSW).toHaveBeenCalledOnce()
    expect(reloadAt).not.toHaveBeenCalled()

    serviceWorker.dispatchEvent(new Event('controllerchange'))
    expect(reloadAt).toHaveBeenCalledExactlyOnceWith('/tasks')
  })

  it('reloads at once when another tab already applied it', async () => {
    register(null)

    await apply('/tasks')

    expect(reloadAt).toHaveBeenCalledExactlyOnceWith('/tasks')
  })
})
