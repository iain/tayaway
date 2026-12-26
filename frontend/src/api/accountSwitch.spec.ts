import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BEING_CLEARED, STORAGE_NAMES } from '@/api/storageNames'
import { finishClearing, leavePreviousAccount } from './accountSwitch'

const mocks = vi.hoisted(() => ({
  storedCount: vi.fn(async () => 0),
  storedRejectionCount: vi.fn(async () => 0),
  teardownSession: vi.fn(async () => {}),
  showError: vi.fn(),
}))

vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => ({
    storedCount: mocks.storedCount,
    storedRejectionCount: mocks.storedRejectionCount,
  }),
}))
vi.mock('@/api/teardownSession', () => ({
  teardownSession: mocks.teardownSession,
}))
vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({ showError: mocks.showError }),
}))

describe('leavePreviousAccount', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'user-1')
  })

  it('[SYNC-G-106] tears down the state of another account', async () => {
    await leavePreviousAccount('user-1', 'user-2')

    expect(mocks.teardownSession).toHaveBeenCalledOnce()
    expect(mocks.showError).not.toHaveBeenCalled()
  })

  it.each([
    ['the same account', 'user-2'],
    ['no account before', null],
  ])('keeps the state when there was %s', async (_what, previous) => {
    await leavePreviousAccount(previous, 'user-2')

    expect(mocks.storedCount).not.toHaveBeenCalled()
    expect(mocks.teardownSession).not.toHaveBeenCalled()
  })

  it.each([mocks.storedCount, mocks.storedRejectionCount])(
    '[SYNC-G-103] says that changes may be lost when it cannot count them',
    async (counting) => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      counting.mockRejectedValueOnce(new Error('Damaged'))

      await leavePreviousAccount('user-1', 'user-2')

      expect(mocks.teardownSession).toHaveBeenCalledOnce()
      expect(mocks.showError).toHaveBeenCalledWith(
        "This device couldn't read the saved changes of the account previously signed in here. Any that weren't sent yet are lost."
      )
    }
  )

  it.each([
    [
      1,
      '1 unsent change from the account previously signed in on this device was discarded.',
    ],
    [
      2,
      '2 unsent changes from the account previously signed in on this device were discarded.',
    ],
  ])(
    '[SYNC-G-103] says when it discarded %i changes',
    async (count, message) => {
      mocks.storedCount.mockResolvedValueOnce(count)

      await leavePreviousAccount('user-1', 'user-2')

      expect(mocks.showError).toHaveBeenCalledWith(message)
    }
  )

  it.each([
    [
      1,
      "1 change that couldn't be saved for the account previously signed in on this device was discarded unseen.",
    ],
    [
      2,
      "2 changes that couldn't be saved for the account previously signed in on this device were discarded unseen.",
    ],
  ])(
    '[SYNC-G-601] [SYNC-S-029] says when it discarded %i rejections nobody dismissed',
    async (count, message) => {
      mocks.storedRejectionCount.mockResolvedValueOnce(count)

      await leavePreviousAccount('user-1', 'user-2')

      expect(mocks.showError).toHaveBeenCalledExactlyOnceWith(message)
    }
  )

  it('tells of unsent changes and of rejections in one message', async () => {
    mocks.storedCount.mockResolvedValueOnce(2)
    mocks.storedRejectionCount.mockResolvedValueOnce(1)

    await leavePreviousAccount('user-1', 'user-2')

    expect(mocks.showError).toHaveBeenCalledExactlyOnceWith(
      "2 unsent changes from the account previously signed in on this device were discarded. 1 change that couldn't be saved for the account previously signed in on this device was discarded unseen."
    )
  })

  it('counts the rejections before it tears down', async () => {
    const order: string[] = []
    mocks.storedRejectionCount.mockImplementationOnce(async () => {
      order.push('count')
      return 0
    })
    mocks.teardownSession.mockImplementationOnce(async () => {
      order.push('teardown')
    })

    await leavePreviousAccount('user-1', 'user-2')

    expect(order).toEqual(['count', 'teardown'])
  })

  // The count is read before the teardown deletes the queue
  it('counts the changes before it tears down', async () => {
    const order: string[] = []
    mocks.storedCount.mockImplementationOnce(async () => {
      order.push('count')
      return 0
    })
    mocks.teardownSession.mockImplementationOnce(async () => {
      order.push('teardown')
    })

    await leavePreviousAccount('user-1', 'user-2')

    expect(order).toEqual(['count', 'teardown'])
  })
})

describe('leavePreviousAccount in several tabs at once', () => {
  const OWNER = STORAGE_NAMES.queueOwnerKey

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.setItem(OWNER, 'user-1')
    // One holder at a time, as the browser's
    let last: Promise<unknown> = Promise.resolve()
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, work: () => Promise<unknown>) => {
          last = last.then(work)
          return last
        },
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('[SYNC-G-106] prepares the storage once, and says whose it is now', async () => {
    await Promise.all([
      leavePreviousAccount('user-1', 'user-2'),
      leavePreviousAccount('user-1', 'user-2'),
    ])

    // The second still forgets what the page itself holds
    expect(mocks.teardownSession.mock.calls).toEqual([
      [],
      [{ keepStorage: true }],
    ])
    expect(localStorage.getItem(OWNER)).toBe('user-2')
  })

  it('prepares the storage where the browser has no locks', async () => {
    vi.stubGlobal('navigator', {})

    await leavePreviousAccount('user-1', 'user-2')

    expect(mocks.teardownSession).toHaveBeenCalledOnce()
    expect(localStorage.getItem(OWNER)).toBe('user-2')
  })
})

describe('finishClearing', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.unstubAllGlobals())

  it('[SYNC-G-106] clears what a sign-out left behind', async () => {
    localStorage.setItem(STORAGE_NAMES.queueOwnerKey, BEING_CLEARED)

    await finishClearing()

    expect(mocks.teardownSession).toHaveBeenCalledExactlyOnceWith()
  })

  it('[SYNC-G-106] leaves the data of someone who signed in from another tab meanwhile', async () => {
    localStorage.setItem(STORAGE_NAMES.queueOwnerKey, BEING_CLEARED)
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, work: () => Promise<void>) => {
          localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'user-2')
          await work()
        },
      },
    })

    await finishClearing()

    expect(mocks.teardownSession).not.toHaveBeenCalled()
  })
})
