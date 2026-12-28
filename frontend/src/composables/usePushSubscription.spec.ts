import { afterEach, describe, expect, it, vi } from 'vitest'
import { testPush, turnPushOn } from '@/api/pushSubscription'
import { usePushSubscription } from './usePushSubscription'

vi.mock('@/api/browserPush', () => ({ supportsPush: () => true }))
vi.mock('@/api/pushSubscription', async () => {
  const { ref } = await import('vue')
  return {
    checkPush: vi.fn(),
    pushOn: ref(null),
    testPush: vi.fn(),
    turnPushOff: vi.fn(),
    turnPushOn: vi.fn(),
  }
})

describe('usePushSubscription', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['the server', { message: 'Not supported.', status: 400 }],
    ['the browser', new Error('Not supported.')],
  ])('tells why %s refused to turn push on', async (_who, refusal) => {
    vi.stubGlobal('Notification', {
      permission: 'granted',
      requestPermission: () => Promise.resolve('granted'),
    })
    vi.mocked(turnPushOn).mockRejectedValueOnce(refusal)
    const { subscribe, error } = usePushSubscription()

    expect(await subscribe()).toBe(false)

    expect(error.value).toBe('Not supported.')
  })

  it('tells why the test push failed', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    vi.mocked(testPush).mockRejectedValueOnce({
      message: 'It was expired.',
      status: 400,
    })
    const { sendTest, error } = usePushSubscription()

    expect(await sendTest()).toBe(false)

    expect(error.value).toBe('It was expired.')
  })
})
