import { describe, it, expect, vi, beforeEach } from 'vitest'
import { leavePreviousAccount } from './accountSwitch'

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
