import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskAssigneeChooser from './TaskAssigneeChooser.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import { makeMember, seedPool } from '@/test/factories'

describe('TaskAssigneeChooser', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    seedPool(
      useObjectPoolStore(),
      makeMember({ id: 'm-1', userId: 'user-1', name: 'Sam' }),
      makeMember({ id: 'm-2', userId: 'user-2', name: 'Alex' }),
      makeMember({ id: 'm-3', userId: 'user-3', name: 'Zoe' }),
      makeMember({
        id: 'm-4',
        workspaceId: 'ws-2',
        userId: 'user-4',
        name: 'Kim',
      })
    )
    useWorkspaceStore().currentWorkspaceId = 'ws-2'
    useAuthStore().account = {
      id: 'user-1',
      email: 'sam@example.com',
      name: 'Sam',
      phoneNumber: null,
      birthday: null,
      locationName: null,
      latitude: null,
      longitude: null,
      iban: null,
      ibanHolderName: null,
      timezone: null,
    }
  })

  afterEach(() => wrapper?.unmount())

  function mountChooser(assigneeUserId: string | null = null) {
    wrapper = mount(TaskAssigneeChooser, {
      props: { workspaceId: 'ws-1', assigneeUserId },
      attachTo: document.body,
    })
    return wrapper
  }

  function choices(): string[] {
    return Array.from(
      document.querySelectorAll('[data-testid="assignee-name"]')
    ).map((el) => el.textContent!.trim())
  }

  function initials(): string[] {
    return Array.from(
      document.querySelectorAll('[data-testid="assignee-choice"]')
    ).map(
      (el) =>
        el.querySelector('[aria-hidden="true"]')?.textContent?.trim() ?? ''
    )
  }

  it('offers nobody first, set apart, then you, then the other members of its workspace, also when another is current', () => {
    mountChooser('user-2')

    expect(choices()).toEqual(['Nobody', 'You', 'Alex', 'Zoe'])
    expect(document.querySelector('[role="separator"]')).not.toBeNull()
  })

  it('marks nobody on an unassigned task, so no one else looks chosen', () => {
    mountChooser()

    const current = document.querySelectorAll('[aria-pressed="true"]')
    expect(current).toHaveLength(1)
    expect(
      current[0]!.querySelector('[data-testid="assignee-name"]')?.textContent
    ).toBe('Nobody')
  })

  it("shows each person's initials, and none for nobody", () => {
    mountChooser('user-2')

    expect(initials()).toEqual(['', 'S', 'A', 'Z'])
  })

  it('marks who has it now', () => {
    mountChooser('user-2')

    const current = document.querySelector('[aria-pressed="true"]')
    expect(
      current?.querySelector('[data-testid="assignee-name"]')?.textContent
    ).toBe('Alex')
  })

  it('picks a member', async () => {
    const dialog = mountChooser()

    const alex = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="assignee-choice"]'
      )
    ).find((el) => el.textContent?.includes('Alex'))!
    alex.click()

    expect(dialog.emitted('pick')).toEqual([['user-2']])
  })

  it('picks nobody', () => {
    const dialog = mountChooser('user-2')

    const nobody = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="assignee-choice"]'
      )
    ).find((el) => el.textContent?.includes('Nobody'))!
    nobody.click()

    expect(dialog.emitted('pick')).toEqual([[null]])
  })
})
