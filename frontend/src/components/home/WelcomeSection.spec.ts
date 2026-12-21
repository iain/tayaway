import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore } from '@/stores/workspace'
import WelcomeSection from './WelcomeSection.vue'

const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}))

function mountWelcome(tasksOn: boolean) {
  return mount(WelcomeSection, {
    props: {
      workspaceName: 'Home',
      userName: 'Sam',
      memberCount: 2,
      hasEvents: false,
      manageMembersLink: null,
      tasksOn,
    },
  })
}

describe('WelcomeSection', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    push.mockClear()
  })

  it("takes someone who can't invite to the workspace's members", async () => {
    useWorkspaceStore().currentWorkspaceId = 'ws-1'

    const members = mountWelcome(true)
      .findAll('button')
      .find((button) => button.text().includes('2 members'))
    await members!.trigger('click')

    expect(push).toHaveBeenCalledWith('/workspaces/ws-1/members')
  })

  it('suggests a shared task list', () => {
    expect(mountWelcome(true).text()).toContain('Create a shared task list')
  })

  // The tasks page would send them straight back here
  it("doesn't suggest a task list when the workspace has no tasks", () => {
    expect(mountWelcome(false).text()).not.toContain(
      'Create a shared task list'
    )
  })
})
