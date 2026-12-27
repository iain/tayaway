import { afterEach, describe, expect, it, vi } from 'vitest'
import { turnPushOn } from '@/api/pushSubscription'
import { usePushSubscription } from './usePushSubscription'

vi.mock('@/api/pushSubscription', async () => {
  const { ref } = await import('vue')
  return {
    checkPush: vi.fn(),
    pushOn: ref(null),
    supportsPush: () => true,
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
})
