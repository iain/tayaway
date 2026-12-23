import { describe, it, expect, vi, beforeEach } from 'vitest'
import { reactive } from 'vue'
import { mount, flushPromises, RouterLinkStub } from '@vue/test-utils'
import VerifyEmailChangePage from '@/pages/VerifyEmailChangePage.vue'

const authStore = reactive({
  isAuthenticated: false,
  verifyEmailChange: vi.fn<(token: string) => Promise<string>>(),
})

vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ query: { token: 'token' } }),
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => authStore }))

const CONFIRM = '[data-testid="confirm-email-change"]'

function openPage() {
  return mount(VerifyEmailChangePage, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

async function clickConfirm(page: ReturnType<typeof openPage>) {
  await page.find(CONFIRM).trigger('click')
  await flushPromises()
}

async function confirm() {
  const page = openPage()
  await clickConfirm(page)
  return page.findComponent(RouterLinkStub).props('to')
}

describe('VerifyEmailChangePage', () => {
  beforeEach(() => {
    authStore.isAuthenticated = false
    authStore.verifyEmailChange.mockReset().mockResolvedValue('Updated')
  })

  // The login page then says which changes it keeps
  it('[SYNC-G-108] leads to a login page that knows the session ended here', async () => {
    authStore.isAuthenticated = true
    authStore.verifyEmailChange.mockImplementation(async () => {
      authStore.isAuthenticated = false
      return 'Updated'
    })

    expect(await confirm()).toEqual({
      name: 'login',
      query: { reason: 'session_revoked' },
    })
  })

  it('leads to the plain login page when nobody was signed in here', async () => {
    expect(await confirm()).toEqual({ name: 'login' })
  })

  it('says why the server refused the link, which trying again would not change', async () => {
    authStore.verifyEmailChange.mockRejectedValue({
      status: 400,
      message: 'This email is already in use by another account',
    })
    const page = openPage()

    await clickConfirm(page)

    expect(page.get('[role="alert"]').text()).toContain(
      'already in use by another account'
    )
    expect(page.find(CONFIRM).exists()).toBe(false)
  })

  it.each([
    ['the connection is lost', new TypeError('Failed to fetch')],
    ['the server takes too long', new DOMException('', 'TimeoutError')],
    ['the server fails', { status: 500, message: 'Internal error' }],
  ])('offers to try again when %s', async (_when, failure) => {
    authStore.verifyEmailChange.mockRejectedValueOnce(failure)
    const page = openPage()

    await clickConfirm(page)
    expect(page.text()).toContain("Couldn't confirm your new address")
    await clickConfirm(page)

    expect(page.text()).toContain('Email updated')
  })

  // The first try can have changed the address, which uses up the link
  it('says the address may have changed when a retry finds the link used', async () => {
    authStore.verifyEmailChange
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce({
        status: 400,
        message: 'Invalid or expired verification link',
      })
    const page = openPage()

    await clickConfirm(page)
    await clickConfirm(page)

    expect(page.text()).toContain('may already have been changed')
  })
})
