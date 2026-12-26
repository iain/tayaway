import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import EditChoreTimePopover from './EditChoreTimePopover.vue'
import { makeChore } from '@/test/factories'
import type { PoolChore } from '@/types/pool'

const updateChoreSpy = vi.fn().mockResolvedValue(undefined)

vi.mock('@/stores/choreRosters', () => ({
  useChoreRostersStore: () => ({ updateChore: updateChoreSpy }),
}))

describe('EditChoreTimePopover', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    updateChoreSpy.mockClear()
  })

  function mountPopover(chore: PoolChore) {
    return mount(EditChoreTimePopover, {
      props: {
        chore,
        anchorEl: document.createElement('div'),
        rosterId: 'roster-1',
      },
    })
  }

  it('saves the time the field shows even when v-model lagged the commit', async () => {
    const chore = makeChore({ id: 'chore-1', time: null })
    const wrapper = mountPopover(chore)
    const input = wrapper.get('input[type="time"]')

    // Firefox commits a partially-typed minute (a lone "0", shown as "00") to
    // the element only on blur, firing 'change' rather than the 'input' event
    // v-model listens to — so the bound ref stays ''. Reproduce that by setting
    // the committed value without dispatching 'input', then pressing Enter.
    ;(input.element as HTMLInputElement).value = '09:00'
    await input.trigger('keydown.enter')

    expect(updateChoreSpy).toHaveBeenCalledWith(
      'roster-1',
      'chore-1',
      { time: '09:00' },
      { time: '' }
    )
  })

  it('shows a time someone else set while it was open', async () => {
    const chore = makeChore({ id: 'chore-1', time: '09:00' })
    const wrapper = mountPopover(chore)

    await wrapper.setProps({ chore: { ...chore, time: '10:00' } })

    const input = wrapper.get<HTMLInputElement>('input[type="time"]')
    expect(input.element.value).toBe('10:00')
  })

  it("can't be changed while it is being saved", async () => {
    updateChoreSpy.mockReturnValueOnce(new Promise(() => {}))
    const wrapper = mountPopover(makeChore({ id: 'chore-1', time: null }))
    const input = wrapper.get('input[type="time"]')

    await input.setValue('09:00')
    await input.trigger('keydown.enter')

    expect(input.attributes('disabled')).toBeDefined()
  })

  it('stays open with the time when it is refused', async () => {
    updateChoreSpy.mockRejectedValueOnce(new Error('Refused'))
    const wrapper = mountPopover(makeChore({ id: 'chore-1', time: null }))
    const input = wrapper.get<HTMLInputElement>('input[type="time"]')

    await input.setValue('09:00')
    await input.trigger('keydown.enter')
    await flushPromises()

    expect(wrapper.emitted('close')).toBeUndefined()
    expect(input.element.value).toBe('09:00')
    expect(wrapper.get('[role="alert"]').text()).toContain("Couldn't save")
  })

  it('closes without saving when nothing was entered', async () => {
    const wrapper = mountPopover(makeChore({ id: 'chore-1', time: null }))

    await wrapper.get('input[type="time"]').trigger('keydown.enter')

    expect(updateChoreSpy).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeTruthy()
  })
})
