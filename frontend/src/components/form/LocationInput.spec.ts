import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils'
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

// setValue would also say the user is done typing
async function type(input: DOMWrapper<HTMLInputElement>, text: string) {
  input.element.value = text
  await input.trigger('input')
}

describe('LocationInput', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('removes the location when the text was erased', async () => {
    const wrapper = mountInput()
    const input = wrapper.find('input')

    await type(input, '')
    await input.trigger('change')

    expect(wrapper.emitted('update:modelValue')).toEqual([['']])
    expect(wrapper.emitted('update:latitude')).toEqual([[null]])
    expect(wrapper.emitted('update:longitude')).toEqual([[null]])
  })

  it('keeps the location while another is typed over it', async () => {
    const wrapper = mountInput()
    const input = wrapper.find('input')

    await type(input, '')
    await type(input, 'Berl')
    await input.trigger('change')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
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
    await type(wrapper.find('input'), 'Berl')
    await vi.advanceTimersByTimeAsync(300)

    await wrapper.get('button[aria-label="Clear"]').trigger('click')
    respond(new Response(JSON.stringify(berlin)))
    await flushPromises()

    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
  })
})
