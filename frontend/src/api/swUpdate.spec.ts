import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkForUpdate, onUpdateDownloaded } from './swUpdate'

function withServiceWorker(getRegistration: () => Promise<unknown>): void {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: vi.fn(getRegistration) },
  })
}

function withRegistration(registration: object | undefined): void {
  withServiceWorker(async () => registration)
}

// A new version's worker, which the test moves through its install
function installingWorker() {
  const worker = new EventTarget() as EventTarget & { state: string }
  worker.state = 'installing'
  return {
    worker,
    finish(state: 'installed' | 'redundant') {
      worker.state = state
      worker.dispatchEvent(new Event('statechange'))
    },
  }
}

describe('checkForUpdate', () => {
  afterEach(() => {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
  })

  it('downloads a new version the check finds, saying so while it does', async () => {
    const { worker, finish } = installingWorker()
    const registration = {
      installing: null as object | null,
      waiting: null,
      update: vi.fn(async () => {
        registration.installing = worker
      }),
    }
    withRegistration(registration)
    const onDownloading = vi.fn()

    const checked = checkForUpdate(onDownloading)
    await vi.waitFor(() => expect(onDownloading).toHaveBeenCalledOnce())
    finish('installed')

    expect(await checked).toBe('downloaded')
  })

  it('says so when the new version fails to download', async () => {
    const { worker, finish } = installingWorker()
    withRegistration({ installing: worker, waiting: null, update: vi.fn() })

    const onDownloading = vi.fn()

    const checked = checkForUpdate(onDownloading)
    await vi.waitFor(() => expect(onDownloading).toHaveBeenCalledOnce())
    finish('redundant')

    expect(await checked).toBe('download-failed')
  })

  it('finds one that has downloaded already', async () => {
    withRegistration({ installing: null, waiting: {}, update: vi.fn() })

    expect(await checkForUpdate()).toBe('downloaded')
  })

  it('finds none when the server has nothing newer', async () => {
    withRegistration({ installing: null, waiting: null, update: vi.fn() })

    expect(await checkForUpdate()).toBe('none')
  })

  it('fails when the server cannot be reached', async () => {
    withRegistration({
      installing: null,
      waiting: null,
      update: vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    })

    expect(await checkForUpdate()).toBe('failed')
  })

  it('fails when the browser refuses to look up the app', async () => {
    withServiceWorker(async () => {
      throw new DOMException('Blocked', 'SecurityError')
    })

    expect(await checkForUpdate()).toBe('failed')
  })

  it("can't check where the app runs without a service worker", async () => {
    withRegistration(undefined)
    expect(await checkForUpdate()).toBe('unsupported')

    delete (navigator as { serviceWorker?: unknown }).serviceWorker
    expect(await checkForUpdate()).toBe('unsupported')
  })
})

describe('onUpdateDownloaded', () => {
  function registered(active: object | null) {
    const registration = new EventTarget() as EventTarget & {
      active: object | null
      installing: object | null
    }
    registration.active = active
    registration.installing = null
    return {
      registration: registration as unknown as ServiceWorkerRegistration,
      find(worker: object) {
        registration.installing = worker
        registration.dispatchEvent(new Event('updatefound'))
      },
    }
  }

  it('tells about a download that succeeds after others failed', async () => {
    const { registration, find } = registered({})
    const downloaded = vi.fn()
    onUpdateDownloaded(registration, downloaded)

    for (let failure = 0; failure < 2; failure++) {
      const failing = installingWorker()
      find(failing.worker)
      failing.finish('redundant')
    }
    await Promise.resolve()
    expect(downloaded).not.toHaveBeenCalled()

    const succeeding = installingWorker()
    find(succeeding.worker)
    succeeding.finish('installed')

    await vi.waitFor(() => expect(downloaded).toHaveBeenCalledOnce())
  })

  it("doesn't count the app's first install as an update", async () => {
    const { registration, find } = registered(null)
    const downloaded = vi.fn()
    onUpdateDownloaded(registration, downloaded)

    const { worker, finish } = installingWorker()
    find(worker)
    finish('installed')
    await new Promise((resolve) => setTimeout(resolve))

    expect(downloaded).not.toHaveBeenCalled()
  })
})
