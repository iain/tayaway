import { describe, it, expect, vi, beforeEach } from 'vitest'

const post = vi.fn()
vi.mock('@/api/client', () => ({
  rawApi: { post: (...a: unknown[]) => post(...a) },
}))

import { reportSyncEvent, flushSyncReports } from './syncReporter'

describe('syncReporter', () => {
  beforeEach(() => {
    localStorage.clear()
    post.mockReset()
  })

  it('[SYNC-G-1102] sends what was reported, in one batch', async () => {
    post.mockResolvedValue({ data: null, status: 204 })
    reportSyncEvent('rejection', { status: 422, objectType: 'expense' })
    reportSyncEvent('stuck', { attempts: 5 })

    await flushSyncReports('client-1')

    expect(post).toHaveBeenCalledWith(
      '/sync/reports',
      {
        clientId: 'client-1',
        reports: [
          {
            kind: 'rejection',
            details: { status: 422, objectType: 'expense' },
          },
          { kind: 'stuck', details: { attempts: 5 } },
        ],
      },
      { silent: true }
    )
  })

  it('[SYNC-G-1102] keeps reports while offline, and sends them later', async () => {
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    reportSyncEvent('divergence', { scopeKind: 'workspace' })

    await flushSyncReports(undefined)
    post.mockResolvedValue({ data: null, status: 204 })
    await flushSyncReports(undefined)

    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1]![1].reports).toHaveLength(1)
  })

  it('sends nothing when there is nothing to report', async () => {
    await flushSyncReports('client-1')

    expect(post).not.toHaveBeenCalled()
  })

  it('lets the app go on when the storage is full', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })

    expect(() => reportSyncEvent('stuck', { attempts: 5 })).not.toThrow()
  })

  it('keeps at most a bounded backlog', async () => {
    for (let i = 0; i < 300; i++) reportSyncEvent('stuck', { attempts: i })
    post.mockResolvedValue({ data: null, status: 204 })

    await flushSyncReports('client-1')

    expect(post.mock.calls[0]![1].reports.length).toBeLessThanOrEqual(50)
  })
})
