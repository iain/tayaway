import { describe, it, expect, vi, beforeEach } from 'vitest'
import { restartAtHome, restartPage } from './restartPage'

const steps: string[] = []

vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { stopPersisting: () => steps.push('stop persisting') },
}))

vi.mock('@/api/autoUpdate', () => ({
  reloadAt: (url: string) => steps.push(`reload at ${url}`),
}))

beforeEach(() => {
  steps.length = 0
})

describe('restartPage', () => {
  it("[SYNC-G-106] reloads, without writing this page's data to the storage the tabs share", async () => {
    await restartPage({ reload: () => steps.push('reload') })

    expect(steps).toEqual(['stop persisting', 'reload'])
  })
})

describe('restartAtHome', () => {
  it("[SYNC-G-106] opens the home page, without writing this page's data", async () => {
    await restartAtHome()

    expect(steps).toEqual(['stop persisting', 'reload at /'])
  })
})
