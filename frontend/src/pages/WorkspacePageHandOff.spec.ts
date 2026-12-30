import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore } from '@/stores/workspace'
import { stubSynced } from '@/test/stubSynced'
import { useWebSocketStore } from '@/stores/websocket'
import WorkspacePageHandOff from './WorkspacePageHandOff.vue'

const replace = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace }),
  useRoute: () => ({ query: { x: '1' }, hash: '#top' }),
}))

enableAutoUnmount(afterEach)

describe('WorkspacePageHandOff', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    replace.mockClear()
  })

  it("goes on to the current workspace's page", () => {
    useWorkspaceStore().currentWorkspaceId = 'ws-1'

    mount(WorkspacePageHandOff, { props: { page: 'settle-up' } })

    expect(replace).toHaveBeenCalledWith({
      path: '/workspaces/ws-1/settle-up',
      query: { x: '1' },
      hash: '#top',
    })
  })

  it('says so when start-up chose no workspace', async () => {
    const hasSynced = stubSynced(false)
    const page = mount(WorkspacePageHandOff, { props: { page: 'members' } })
    expect(page.text()).not.toContain('No workspace')

    hasSynced.value = true
    await nextTick()

    expect(page.text()).toContain('No workspace')
    expect(replace).not.toHaveBeenCalled()
  })

  it('names the page and says it is waiting while start-up has not chosen', () => {
    useWebSocketStore().appShown = true

    const page = mount(WorkspacePageHandOff, { props: { page: 'settle-up' } })

    expect(page.find('h1').text()).toBe('Settle up')
    expect(page.find('[role="status"]').text()).toContain(
      'Waiting for a connection'
    )
    expect(page.text()).not.toContain('No workspace')
  })

  it('waits for start-up to choose a workspace', async () => {
    mount(WorkspacePageHandOff, { props: { page: 'members' } })
    expect(replace).not.toHaveBeenCalled()

    useWorkspaceStore().currentWorkspaceId = 'ws-2'
    await nextTick()

    expect(replace).toHaveBeenCalledWith({
      path: '/workspaces/ws-2/members',
      query: { x: '1' },
      hash: '#top',
    })
  })
})
