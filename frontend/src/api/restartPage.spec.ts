import { describe, it, expect, vi } from 'vitest'
import { restartPage } from './restartPage'

const steps: string[] = []

vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { stopPersisting: () => steps.push('stop persisting') },
}))

describe('restartPage', () => {
  it("[SYNC-G-106] reloads, without writing this page's data to the storage the tabs share", async () => {
    await restartPage({ reload: () => steps.push('reload') })

    expect(steps).toEqual(['stop persisting', 'reload'])
  })
})
