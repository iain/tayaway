import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import LocationInput from './LocationInput.vue'

const berlin = {
  features: [
    {
      geometry: { coordinates: [13.4, 52.5] },
      properties: { name: 'Berlin' },
    },
  ],
}

function mountInput() {
  return mount(LocationInput, {
    props: {
      modelValue: 'Texel',
      latitude: 53.1,
      longitude: 4.8,
      ariaLabel: 'Location',
    },
  })
}

describe('LocationInput', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each([
    ['leaving the field', 'blur', {}],
    ['pressing Enter', 'keydown', { key: 'Enter' }],
  ])(
    'removes the location on %s when the text was erased',
    async (_how, done, options) => {
      const wrapper = mountInput()
      const input = wrapper.get('input')

      await input.setValue('')
      await input.trigger(done, options)

      expect(wrapper.emitted('update:modelValue')).toEqual([['']])
      expect(wrapper.emitted('update:latitude')).toEqual([[null]])
      expect(wrapper.emitted('update:longitude')).toEqual([[null]])
    }
  )

  it('keeps the location while another is typed over it', async () => {
    const wrapper = mountInput()
    const input = wrapper.get('input')

    await input.setValue('')
    await input.setValue('Berl')
    await input.trigger('blur')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('shows a location that was changed elsewhere', async () => {
    const wrapper = mountInput()

    await wrapper.setProps({ modelValue: 'Ameland' })

    expect(wrapper.get('input').element.value).toBe('Ameland')
  })

  it('keeps the text being typed when the location is changed elsewhere', async () => {
    const wrapper = mountInput()
    await wrapper.get('input').setValue('Berl')

    await wrapper.setProps({ modelValue: 'Ameland' })

    expect(wrapper.get('input').element.value).toBe('Berl')
  })

  it("can't be cleared while it is disabled", async () => {
    const wrapper = mountInput()
    await wrapper.setProps({ disabled: true })

    await wrapper.get('button[aria-label="Clear"]').trigger('click')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.get('input').element.value).toBe('Texel')
  })

  it('shows no suggestions for a text that was cleared', async () => {
    let respond: (response: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, options: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            respond = resolve
            options.signal!.addEventListener('abort', () =>
              reject(new Error('Aborted'))
            )
          })
      )
    )
    const wrapper = mountInput()
    await wrapper.get('input').setValue('Berl')
    await vi.advanceTimersByTimeAsync(300)

    await wrapper.get('button[aria-label="Clear"]').trigger('click')
    respond(new Response(JSON.stringify(berlin)))
    await flushPromises()

    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
  })
})
