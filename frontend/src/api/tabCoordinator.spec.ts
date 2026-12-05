import { describe, it, expect, vi, afterEach } from 'vitest'
import { createTabCoordinator } from './tabCoordinator'

describe('createTabCoordinator', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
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

  it('lets every tab send where Web Locks are missing', () => {
    vi.stubGlobal('navigator', {})

    expect(createTabCoordinator().isSender()).toBe(true)
  })
})
