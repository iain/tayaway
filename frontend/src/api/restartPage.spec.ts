import { describe, it, expect, vi } from 'vitest'
import { restartPage } from './restartPage'

const steps: string[] = []

vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { stopPersisting: () => steps.push('stop persisting') },
}))

describe('restartPage', () => {
  it("[SYNC-G-106] reloads, without writing this page's data to the storage the tabs share", async () => {
    steps.length = 0
    await restartPage(undefined, { reload: () => steps.push('reload') })

    expect(steps).toEqual(['stop persisting', 'reload'])
  })

  it('starts at another address when given one', async () => {
    await restartPage('/login', { reload: () => {} })

    expect(window.location.pathname).toBe('/login')
  })
})
