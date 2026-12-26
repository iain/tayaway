import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const post = vi.fn()
vi.mock('@/api/client', () => ({
  rawApi: { post: (...a: unknown[]) => post(...a) },
}))

import { STORAGE_NAMES } from './storageNames'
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

  describe('with several tabs, which share the backlog', () => {
    function sentAttempts(): number[] {
      return post.mock.calls.flatMap(([, body]) =>
        body.reports.map(
          (report: { details: { attempts: number } }) => report.details.attempts
        )
      )
    }

    beforeEach(() => {
      for (let i = 0; i < 100; i++) reportSyncEvent('stuck', { attempts: i })
      post.mockResolvedValue({ data: null, status: 204 })
    })

    afterEach(() => vi.unstubAllGlobals())

    it('[SYNC-G-1102] loses none when two send at once', async () => {
      await Promise.all([
        flushSyncReports('client-1'),
        flushSyncReports('client-1'),
      ])
      await flushSyncReports('client-1')

      expect(new Set(sentAttempts()).size).toBe(100)
    })

    it('[SYNC-G-1102] loses none when the backlog overflows meanwhile', async () => {
      post.mockImplementationOnce(async () => {
        for (let i = 100; i < 210; i++) {
          reportSyncEvent('stuck', { attempts: i })
        }
      })

      for (let i = 0; i < 5; i++) await flushSyncReports('client-1')

      expect(new Set(sentAttempts()).size).toBe(210)
    })

    it("leaves it to the tab that is sending, and doesn't wait for it", async () => {
      let taken = false
      const request = async (
        _name: string,
        _options: { ifAvailable: true },
        work: (lock: object | null) => Promise<void>
      ) => {
        if (taken) {
          await work(null)
        } else {
          taken = true
          await work({})
          taken = false
        }
      }
      vi.stubGlobal('navigator', { locks: { request } })
      let answer = () => {}
      post.mockReturnValueOnce(new Promise<void>((done) => (answer = done)))

      const sending = flushSyncReports('client-1')
      await flushSyncReports('client-1')
      expect(post).toHaveBeenCalledOnce()
      answer()
      await sending
      await flushSyncReports('client-1')

      expect(sentAttempts()).toEqual([...Array(100).keys()])
    })

    it('goes on when the browser refuses the lock', async () => {
      const request = () =>
        Promise.reject(new DOMException('', 'SecurityError'))
      vi.stubGlobal('navigator', { locks: { request } })

      await expect(flushSyncReports('client-1')).resolves.toBeUndefined()
    })

    // As versions of the app before the ids stored them
    it('[SYNC-G-1102] loses none that were stored without an id', async () => {
      const stored = [...Array(100).keys()].map((attempts) => ({
        kind: 'stuck',
        details: { attempts },
      }))
      localStorage.setItem(STORAGE_NAMES.syncReportsKey, JSON.stringify(stored))

      await flushSyncReports('client-1')
      await flushSyncReports('client-1')

      expect(sentAttempts()).toEqual([...Array(100).keys()])
    })
  })

  it("doesn't keep sending reports it can't give an id, when the storage is full", async () => {
    const stored = [{ kind: 'stuck', details: { attempts: 5 } }]
    localStorage.setItem(STORAGE_NAMES.syncReportsKey, JSON.stringify(stored))
    post.mockResolvedValue({ data: null, status: 204 })
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })

    await flushSyncReports('client-1')
    await flushSyncReports('client-1')
    full.mockRestore()
    await flushSyncReports('client-1')
    await flushSyncReports('client-1')

    expect(post).toHaveBeenCalledOnce()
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
