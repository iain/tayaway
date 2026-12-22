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

async function confirm() {
  const wrapper = mount(VerifyEmailChangePage, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  await wrapper.find('[data-testid="confirm-email-change"]').trigger('click')
  await flushPromises()
  return wrapper.findComponent(RouterLinkStub).props('to')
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
})
