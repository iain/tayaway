import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import LoginPage from '@/pages/LoginPage.vue'
import { AnsweredElsewhereError } from '@/api/networkError'
import type { LoginLinkResponse } from '@/types'

const requestLoginLink = vi.fn<(email: string) => Promise<LoginLinkResponse>>()

let routeQuery: Record<string, string> = {}

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useRoute: () => ({ query: routeQuery }),
}))

const storedCount = vi.fn(async () => 0)

vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => ({ storedCount }),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    requestLoginLink,
    authenticateWithPasskey: vi.fn(),
  }),
}))

async function submitLogin() {
  const wrapper = mount(LoginPage)
  await wrapper.find('[data-testid="email-input"]').setValue('me@example.com')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  return wrapper
}

describe('LoginPage', () => {
  beforeEach(() => {
    requestLoginLink.mockReset()
    routeQuery = {}
    storedCount.mockResolvedValue(0)
  })

  it('[SYNC-G-108] says queued changes are kept when the session expired', async () => {
    routeQuery = { reason: 'session_revoked' }
    storedCount.mockResolvedValue(2)

    const wrapper = mount(LoginPage)
    await flushPromises()

    expect(wrapper.find('[data-testid="kept-changes"]').text()).toBe(
      'Your 2 unsent changes are kept on this device and will be sent after you log in.'
    )
  })

  // It may also have expired, or have been signed out in another tab
  it('says the session ended, without claiming that another device did it', () => {
    routeQuery = { reason: 'session_revoked' }

    const text = mount(LoginPage).text()

    expect(text).toContain('Your session has ended. Log in again to continue.')
    expect(text).not.toContain('another device')
  })

  it('says nothing about changes when none are queued', async () => {
    routeQuery = { reason: 'session_revoked' }

    const wrapper = mount(LoginPage)
    await flushPromises()

    expect(wrapper.find('[data-testid="kept-changes"]').exists()).toBe(false)
  })

  it("offers a passkey also when it can't read what is queued", async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    vi.stubGlobal('PublicKeyCredential', class {})
    routeQuery = { reason: 'session_revoked' }
    storedCount.mockRejectedValueOnce(new Error('Closed'))

    const wrapper = mount(LoginPage)
    await flushPromises()
    vi.unstubAllGlobals()

    expect(wrapper.text()).toMatch(/passkey/i)
  })

  it.each([
    ['the server refuses it', { status: 400 }, 'Check your email address'],
    [
      'a portal answers instead',
      new AnsweredElsewhereError(),
      'Try again in a moment',
    ],
    ['they asked too often', { status: 429 }, 'Try again in a moment'],
  ])(
    "says why the login link couldn't be sent when %s",
    async (_when, failure, advice) => {
      requestLoginLink.mockRejectedValue(failure)

      const wrapper = await submitLogin()

      expect(wrapper.text()).toContain(
        `Could not send the login link. ${advice}`
      )
    }
  )

  it('offers the login link directly when the response includes one (dev)', async () => {
    requestLoginLink.mockResolvedValue({
      message:
        'If an account exists with this email, a login link has been sent.',
      loginLink: 'http://localhost:5173/auth/verify?token=eyJtest',
    })

    const wrapper = await submitLogin()

    const link = wrapper.find('[data-testid="dev-login-link"]')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe(
      'http://localhost:5173/auth/verify?token=eyJtest'
    )
  })

  it('shows only the confirmation message when no link is returned', async () => {
    requestLoginLink.mockResolvedValue({
      message:
        'If an account exists with this email, a login link has been sent.',
    })

    const wrapper = await submitLogin()

    expect(wrapper.find('[data-testid="success-message"]').text()).toContain(
      'If an account exists'
    )
    expect(wrapper.find('[data-testid="dev-login-link"]').exists()).toBe(false)
  })
})
