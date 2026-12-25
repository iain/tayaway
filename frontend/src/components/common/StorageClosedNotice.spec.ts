import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { queueClosed } from '@/api/storageClosed'
import StorageClosedNotice from './StorageClosedNotice.vue'

const { reload } = vi.hoisted(() => ({ reload: vi.fn() }))
vi.mock('@/api/restartPage', () => ({ restartPage: reload }))

describe('StorageClosedNotice', () => {
  let resized: () => void

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback
        }
        observe() {}
        disconnect() {}
      }
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    queueClosed.value = false
  })

  it('tells the rest of the page how much room it takes', () => {
    const wrapper = mount(StorageClosedNotice)
    vi.spyOn(wrapper.element, 'offsetHeight', 'get').mockReturnValue(48)
    const roomTaken = () =>
      document.documentElement.style.getPropertyValue('--storage-notice-height')

    resized()
    expect(roomTaken()).toBe('48px')

    wrapper.unmount()
    expect(roomTaken()).toBe('')
  })

  it("[SYNC-G-105] warns that changes can't be saved, and reloads the app", async () => {
    queueClosed.value = true
    const wrapper = mount(StorageClosedNotice)

    expect(wrapper.get('[role="alert"]').text()).toContain(
      "Your changes can't be saved right now"
    )
    await wrapper.get('button').trigger('click')

    expect(reload).toHaveBeenCalledOnce()
  })

  it('does not say so when changes are still saved', () => {
    const wrapper = mount(StorageClosedNotice)

    expect(wrapper.text()).not.toContain("can't be saved")
    expect(wrapper.text()).toContain('This device stopped storing')
  })
})
