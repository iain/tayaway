import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import WelcomeSection from './WelcomeSection.vue'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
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
