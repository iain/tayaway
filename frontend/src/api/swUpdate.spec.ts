import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkForUpdate } from './swUpdate'

function withRegistration(registration: object | undefined): void {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: vi.fn(async () => registration) },
  })
}

describe('checkForUpdate', () => {
  afterEach(() => {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
  })

  it('finds a new version once the check starts installing one', async () => {
    const registration = {
      installing: null as object | null,
      waiting: null,
      update: vi.fn(async () => {
        registration.installing = {}
      }),
    }
    withRegistration(registration)

    expect(await checkForUpdate()).toBe('found')
  })

  it('finds one that is already waiting', async () => {
    withRegistration({ installing: null, waiting: {}, update: vi.fn() })

    expect(await checkForUpdate()).toBe('found')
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

  it('finds none where the app runs without a service worker', async () => {
    withRegistration(undefined)

    expect(await checkForUpdate()).toBe('none')
  })
})
