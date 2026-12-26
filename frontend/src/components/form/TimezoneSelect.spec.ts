import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import TimezoneSelect from './TimezoneSelect.vue'

enableAutoUnmount(afterEach)

function mountSelect() {
  const wrapper = mount(TimezoneSelect, {
    attachTo: document.body,
    props: {
      id: 'zone',
      label: 'Time zone',
      modelValue: 'Europe/Paris',
      autoLabel: null,
      'onUpdate:modelValue': (modelValue: string) =>
        wrapper.setProps({ modelValue }),
    },
  })
  return wrapper
}

describe('TimezoneSelect', () => {
  it('shows a zone that was changed elsewhere', async () => {
    const wrapper = mountSelect()

    await wrapper.setProps({ modelValue: 'Europe/Rome' })

    expect(wrapper.get('input').element.value).toContain('Rome')
  })

  it('keeps the text being typed when the zone is changed elsewhere', async () => {
    const wrapper = mountSelect()
    const input = wrapper.get('input')
    await input.setValue('Auck')

    await wrapper.setProps({ modelValue: 'Europe/Rome' })
    await flushPromises()

    expect(input.element.value).toBe('Auck')
  })

  it('shows the zone there is now once the search is given up', async () => {
    const wrapper = mountSelect()
    const input = wrapper.get('input')
    await input.setValue('Auck')
    await wrapper.setProps({ modelValue: 'Europe/Rome' })

    await input.trigger('keydown', { key: 'Escape' })
    await flushPromises()

    expect(input.element.value).toContain('Rome')
  })

  it('shows the zone that was picked', async () => {
    const wrapper = mountSelect()
    const input = wrapper.get('input')
    await input.setValue('Auck')

    await wrapper.get('[role="option"]').trigger('mousedown', { button: 0 })
    await flushPromises()

    expect(wrapper.props('modelValue')).toBe('Pacific/Auckland')
    expect(input.element.value).toContain('Auckland')
  })
})
