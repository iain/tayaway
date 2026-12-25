import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ToastContainer from './ToastContainer.vue'
import { storageClosed } from '@/api/storageClosed'
import { useNotificationsStore } from '@/stores/notifications'

describe('ToastContainer', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    storageClosed.value = false
    wrapper?.unmount()
    document.body.innerHTML = ''
  })

  function showUndo() {
    const action = vi.fn()
    useNotificationsStore().showInfo('Task deleted', {
      action,
      actionLabel: 'Undo',
    })
    wrapper = mount(ToastContainer, { attachTo: document.body })
    return action
  }

  function pressUndoKeys(target: EventTarget = document.body) {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })
    )
  }

  it('[SYNC-G-105] says so once the storage is closed', async () => {
    wrapper = mount(ToastContainer)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    storageClosed.value = true
    await nextTick()

    expect(wrapper.get('[role="alert"]').text()).toContain('storage')
  })

  it('undoes with Ctrl or ⌘ and Z while Undo is on offer', async () => {
    const action = showUndo()

    pressUndoKeys()

    expect(action).toHaveBeenCalledTimes(1)
    expect(useNotificationsStore().notifications).toHaveLength(0)
  })

  it('leaves Ctrl and Z to a text field that has the cursor', () => {
    const action = showUndo()
    const field = document.createElement('input')
    document.body.append(field)

    pressUndoKeys(field)

    expect(action).not.toHaveBeenCalled()
  })

  it('holds a toast while the pointer or the cursor is on it', async () => {
    const store = useNotificationsStore()
    const pause = vi.spyOn(store, 'pause')
    const resume = vi.spyOn(store, 'resume')
    showUndo()
    const toast = wrapper!.get('[role="status"]')

    await toast.trigger('mouseenter')
    await toast.trigger('mouseleave')
    await toast.trigger('focusin')

    expect(pause).toHaveBeenCalledTimes(2)
    expect(resume).toHaveBeenCalledTimes(1)
  })
})
