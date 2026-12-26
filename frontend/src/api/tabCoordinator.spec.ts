import { describe, it, expect, vi, afterEach } from 'vitest'
import { queueClosed } from './storageClosed'
import { createTabCoordinator } from './tabCoordinator'

describe('createTabCoordinator', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    queueClosed.value = false
  })

  it('[SYNC-G-901] makes the tab holding the queue lock the sender', async () => {
    let grant!: () => void
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, callback: () => Promise<never>) =>
          new Promise<void>((resolve) => {
            grant = () => {
              void callback()
              resolve()
            }
          }),
      },
    })
    const coordinator = createTabCoordinator()
    const becameSender = vi.fn()
    coordinator.onBecomeSender(becameSender)
    expect(coordinator.isSender()).toBe(false)

    grant()
    await Promise.resolve()

    expect(coordinator.isSender()).toBe(true)
    expect(becameSender).toHaveBeenCalled()
  })

  // It can't read the queue any more, and would keep the others from sending
  it('[SYNC-G-901] passes the lock on once its storage is closed', async () => {
    const released = vi.fn()
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, callback: () => Promise<void>) => {
          await callback()
          released()
        },
      },
    })
    const coordinator = createTabCoordinator()
    expect(coordinator.isSender()).toBe(true)

    queueClosed.value = true
    await vi.waitFor(() => expect(released).toHaveBeenCalledOnce())

    expect(coordinator.isSender()).toBe(false)
  })

  it('[SYNC-G-106] sends again once a new queue replaced the closed one', async () => {
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, callback: () => Promise<void>) => callback(),
      },
    })
    const coordinator = createTabCoordinator()
    queueClosed.value = true
    await vi.waitFor(() => expect(coordinator.isSender()).toBe(false))

    queueClosed.value = false

    expect(coordinator.isSender()).toBe(true)
  })

  it('[SYNC-G-901] does not become the sender when its storage closed while it waited', async () => {
    let grant!: () => Promise<void>
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, callback: () => Promise<void>) => {
          grant = callback
        },
      },
    })
    const coordinator = createTabCoordinator()

    queueClosed.value = true
    await grant()

    expect(coordinator.isSender()).toBe(false)
  })

  it('lets every tab send where Web Locks are missing', () => {
    vi.stubGlobal('navigator', {})

    expect(createTabCoordinator().isSender()).toBe(true)
  })
})
