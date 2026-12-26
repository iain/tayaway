import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises, RouterLinkStub } from '@vue/test-utils'
import AuthVerifyPage from '@/pages/AuthVerifyPage.vue'
import { AnsweredElsewhereError } from '@/api/networkError'

const verifyToken = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ verifyToken }) }))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ query: { token: 'token' } }),
  useRouter: () => ({ push }),
}))

const LOG_IN = '[data-testid="confirm-login"]'
const USED = { status: 401, message: 'Invalid or expired login link' }

function openPage() {
  return mount(AuthVerifyPage, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

async function logIn(page: ReturnType<typeof openPage>) {
  await page.get(LOG_IN).trigger('click')
  await flushPromises()
}

describe('AuthVerifyPage', () => {
  beforeEach(() => {
    verifyToken.mockReset().mockResolvedValue({})
    push.mockReset()
  })

  it('says that a link the server refuses has expired or was used', async () => {
    verifyToken.mockRejectedValue(USED)
    const page = openPage()

    await logIn(page)

    expect(page.get('[role="alert"]').text()).toContain('expired')
    expect(page.find(LOG_IN).exists()).toBe(false)
  })

  it.each([
    ['a portal answers instead', new AnsweredElsewhereError()],
    ['the connection is lost', new TypeError('Failed to fetch')],
    ['the server fails', { status: 503, message: 'Unavailable' }],
    ['the server is too busy', { status: 429, message: 'Too many requests' }],
  ])('offers to try again when %s', async (_when, failure) => {
    verifyToken.mockRejectedValueOnce(failure)
    const page = openPage()

    await logIn(page)
    expect(page.get('[role="alert"]').text()).toContain("Couldn't log you in")
    expect(push).not.toHaveBeenCalled()
    await logIn(page)

    expect(push).toHaveBeenCalledWith('/')
  })

  // The first try can have logged in, which uses up the link
  it('says they may be logged in already when a retry finds the link used', async () => {
    verifyToken
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(USED)
    const page = openPage()

    await logIn(page)
    await logIn(page)

    expect(page.get('[role="alert"]').text()).toContain(
      'may be logged in already'
    )
  })

  it("doesn't say so when the first try was too soon to be handled", async () => {
    verifyToken
      .mockRejectedValueOnce({ status: 429, message: 'Too many requests' })
      .mockRejectedValueOnce(USED)
    const page = openPage()

    await logIn(page)
    await logIn(page)

    expect(page.text()).not.toContain('may be logged in already')
  })

  it('[SYNC-G-706] says that logging in needs a connection', async () => {
    const page = openPage()

    window.dispatchEvent(new Event('offline'))
    await flushPromises()
    expect(page.get(LOG_IN).attributes('disabled')).toBeDefined()
    expect(page.get('[data-testid="online-only-reason"]').text()).toBeTruthy()

    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(page.get(LOG_IN).attributes('disabled')).toBeUndefined()
  })
})
