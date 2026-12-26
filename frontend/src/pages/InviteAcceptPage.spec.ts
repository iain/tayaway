import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  RouterLinkStub,
} from '@vue/test-utils'
import InviteAcceptPage from '@/pages/InviteAcceptPage.vue'
import { AnsweredElsewhereError } from '@/api/networkError'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/client', () => ({ rawApi: api }))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ query: { token: 'token' } }),
}))

const ACCEPT = '[data-testid="accept-invite"]'
const RETRY = '[data-testid="retry-invite"]'
const GONE = { status: 410, message: 'This invitation is no longer valid' }

async function openPage() {
  const page = mount(InviteAcceptPage, {
    attachTo: document.body,
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  await flushPromises()
  return page
}

type Page = Awaited<ReturnType<typeof openPage>>

async function click(page: Page, button: string) {
  await page.get(button).trigger('click')
  await flushPromises()
}

const unanswered: [string, unknown][] = [
  ['a portal answers instead', new AnsweredElsewhereError()],
  ['the connection is lost', new TypeError('Failed to fetch')],
  ['the server fails', { status: 503, message: 'Unavailable' }],
]

describe('InviteAcceptPage', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    const invite = { workspaceName: 'Friends', email: 'a@example.com' }
    api.get.mockReset().mockResolvedValue({ data: invite })
    api.post.mockReset().mockResolvedValue({ data: {} })
  })

  it('says that an invitation the server refuses is no longer valid', async () => {
    api.get.mockRejectedValue(GONE)

    const page = await openPage()

    expect(page.get('[role="alert"]').text()).toContain('no longer valid')
    expect(page.find(RETRY).exists()).toBe(false)
  })

  it.each(unanswered)(
    'offers to load it again when %s',
    async (_when, failure) => {
      api.get.mockRejectedValueOnce(failure)

      const page = await openPage()
      expect(page.get('[role="alert"]').text()).toContain("Couldn't load")
      await click(page, RETRY)

      expect(page.text()).toContain('Join Friends')
    }
  )

  it('loads it again by itself once the browser is back online', async () => {
    api.get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const page = await openPage()

    let answer: (value: unknown) => void = () => {}
    api.get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))

    window.dispatchEvent(new Event('offline'))
    await flushPromises()
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(page.find('[role="alert"]').exists()).toBe(false)
    expect(page.get(RETRY).attributes('disabled')).toBeDefined()
    answer({ data: { workspaceName: 'Friends', email: 'a@example.com' } })
    await flushPromises()

    expect(page.text()).toContain('Join Friends')
  })

  it.each(unanswered)(
    'offers to accept it again when %s',
    async (_when, failure) => {
      api.post.mockRejectedValueOnce(failure)
      const page = await openPage()

      await click(page, ACCEPT)
      expect(page.get('[role="alert"]').text()).toContain("Couldn't accept")
      await click(page, ACCEPT)

      expect(page.text()).toContain("You've joined Friends")
    }
  )

  it('says that the server refused to accept it', async () => {
    api.post.mockRejectedValue(GONE)
    const page = await openPage()

    await click(page, ACCEPT)

    expect(page.get('[role="alert"]').text()).toContain('no longer valid')
    expect(page.find(ACCEPT).exists()).toBe(false)
  })

  // The first try can have accepted it, which uses it up
  it('says they may have joined already when a retry finds it used', async () => {
    api.post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(GONE)
    const page = await openPage()

    await click(page, ACCEPT)
    await click(page, ACCEPT)

    expect(page.get('[role="alert"]').text()).toContain(
      'may have joined already'
    )
  })

  it("doesn't say so when the first try was too soon to be handled", async () => {
    api.post
      .mockRejectedValueOnce({ status: 429, message: 'Too many requests' })
      .mockRejectedValueOnce(GONE)
    const page = await openPage()

    await click(page, ACCEPT)
    await click(page, ACCEPT)

    expect(page.text()).not.toContain('may have joined already')
  })

  it('keeps the button there while it tries again, and then goes to the invitation', async () => {
    api.get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const page = await openPage()
    let answer: (value: unknown) => void = () => {}
    api.get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))

    await click(page, RETRY)
    expect(page.find(RETRY).exists()).toBe(true)
    expect(page.find('[role="alert"]').exists()).toBe(false)
    answer({ data: { workspaceName: 'Friends', email: 'a@example.com' } })
    await flushPromises()

    expect(document.activeElement?.textContent).toContain('Join Friends')
  })
})
