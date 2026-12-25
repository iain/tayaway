import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import CalendarMonth from '@/components/calendar/CalendarMonth.vue'
import { useDatePollsStore, useEventsStore } from '@/stores'
import CreateEventWizard from './CreateEventWizard.vue'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

const DEADLINE = '2099-01-15'
const EVENT_ID = '00000000-0000-4000-8000-000000000001'

describe('CreateEventWizard', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    push.mockClear()
  })

  async function createWithPoll(created: { queued: boolean }) {
    vi.spyOn(useEventsStore(), 'createEvent').mockResolvedValue({
      eventId: EVENT_ID,
      ...created,
    })
    const createPoll = vi
      .spyOn(useDatePollsStore(), 'createPoll')
      .mockResolvedValue(undefined)
    const wizard = mount(CreateEventWizard, { props: { open: true } })
    await wizard.find('input').setValue('Camping')
    await wizard.find('form').trigger('submit')
    await button(wizard, 'poll').trigger('click')
    wizard.findComponent(CalendarMonth).vm.$emit('select', DEADLINE)
    await flushPromises()
    await button(wizard, 'open poll').trigger('click')
    await flushPromises()
    return { wizard, createPoll }
  }

  function button(wizard: ReturnType<typeof mount>, text: string) {
    return wizard
      .findAll('button')
      .find((found) => found.text().toLowerCase().includes(text))!
  }

  it('opens the poll of a new event', async () => {
    const { wizard, createPoll } = await createWithPoll({ queued: false })

    expect(createPoll).toHaveBeenCalledWith(EVENT_ID, DEADLINE)
    expect(push).toHaveBeenCalledWith(
      `/events/${EVENT_ID}/planning/date-ranges`
    )
    expect(wizard.emitted('close')).toHaveLength(1)
  })

  it('creates the poll too when the event waits to be sent', async () => {
    const { wizard, createPoll } = await createWithPoll({ queued: true })

    expect(createPoll).toHaveBeenCalledWith(EVENT_ID, DEADLINE)
    expect(push).not.toHaveBeenCalled()
    expect(wizard.emitted('close')).toHaveLength(1)
  })
})
