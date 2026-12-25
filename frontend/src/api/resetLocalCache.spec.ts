import { afterEach, expect, it, vi } from 'vitest'
import * as poolDb from '@/api/poolDb'
import { resetLocalCache } from '@/api/resetLocalCache'

vi.mock('@/api/poolDb', () => ({ clearAll: vi.fn() }))

afterEach(() => vi.mocked(poolDb.clearAll).mockReset())

it('empties the cache before it loads the page again', async () => {
  const reload = vi.fn()

  await resetLocalCache({ reload })

  expect(poolDb.clearAll).toHaveBeenCalledBefore(reload)
})

it("loads the page again also when the cache can't be emptied", async () => {
  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  vi.mocked(poolDb.clearAll).mockRejectedValueOnce(new Error('Closed'))
  const reload = vi.fn()

  await resetLocalCache({ reload })

  expect(reload).toHaveBeenCalledOnce()
})
