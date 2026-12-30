import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import CalendarMonth from '@/components/calendar/CalendarMonth.vue'
import {
  useDatePollsStore,
  useEventsStore,
  useNotificationsStore,
} from '@/stores'
import { useWebSocketStore } from '@/stores/websocket'
import CreateEventWizard from './CreateEventWizard.vue'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

const DEADLINE = '2099-01-15'
// Today can be picked, so there has to be some of the day left
const END_OF_DEADLINE = new Date(2099, 0, 15, 23, 59).toISOString()
const EVENT_ID = '00000000-0000-4000-8000-000000000001'

describe('CreateEventWizard', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    push.mockClear()
  })

  async function wizardWithPoll(
    created = { queued: false },
    saved: Promise<void> = Promise.resolve()
  ) {
    vi.spyOn(useEventsStore(), 'createEvent').mockReturnValue(
      saved.then(() => ({
        eventId: EVENT_ID,
        workspaceId: 'ws-1',
        ...created,
      })) as never
    )
    vi.spyOn(useDatePollsStore(), 'createPoll').mockResolvedValue(undefined)
    const wizard = mount(CreateEventWizard, { props: { open: true } })
    await wizard.find('input').setValue('Camping')
    await wizard.find('form').trigger('submit')
    await button(wizard, 'poll').trigger('click')
    wizard.findComponent(CalendarMonth).vm.$emit('select', DEADLINE)
    await flushPromises()
    return wizard
  }

  async function createWithPoll(
    created: { queued: boolean },
    saved?: Promise<void>
  ) {
    const wizard = await wizardWithPoll(created, saved)
    await button(wizard, 'open poll').trigger('click')
    await flushPromises()
    return { wizard, createPoll: useDatePollsStore().createPoll }
  }

  function button(wizard: ReturnType<typeof mount>, text: string) {
    return wizard
      .findAll('button')
      .find((found) => found.text().toLowerCase().includes(text))!
  }

  it('opens the poll of a new event', async () => {
    const { wizard, createPoll } = await createWithPoll({ queued: false })

    expect(createPoll).toHaveBeenCalledWith(EVENT_ID, END_OF_DEADLINE, 'ws-1')
    expect(push).toHaveBeenCalledWith(
      `/events/${EVENT_ID}/planning/date-ranges`
    )
    expect(wizard.emitted('close')).toHaveLength(1)
  })

  it('creates the poll too when the event waits to be sent', async () => {
    const { wizard, createPoll } = await createWithPoll({ queued: true })

    expect(createPoll).toHaveBeenCalledWith(EVENT_ID, END_OF_DEADLINE, 'ws-1')
    expect(push).not.toHaveBeenCalled()
    expect(wizard.emitted('close')).toHaveLength(1)
  })

  it('stays at the step you saved from until it is saved', async () => {
    let finish = () => {}
    const { wizard, createPoll } = await createWithPoll(
      { queued: false },
      new Promise((resolve) => (finish = resolve))
    )
    const back = button(wizard, 'back')
    expect(back.attributes('disabled')).toBeDefined()

    const calendar = wizard.findComponent(CalendarMonth)
    expect(calendar.element.closest('[inert="true"], [inert=""]')).not.toBe(
      null
    )

    calendar.vm.$emit('select', '2099-02-20')
    finish()
    await flushPromises()

    expect(createPoll).toHaveBeenCalledWith(EVENT_ID, END_OF_DEADLINE, 'ws-1')
  })
  it('opens no poll when you go back and skip the dates', async () => {
    const wizard = await wizardWithPoll()
    await button(wizard, 'back').trigger('click')
    await button(wizard, 'no dates yet').trigger('click')
    await flushPromises()

    expect(useDatePollsStore().createPoll).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith(`/events/${EVENT_ID}`)
  })

  it.each([
    ['offline', 'connecting', true],
    ['while other changes are sent', 'authenticated', false],
  ] as const)(
    'says an event waits for the network only when it does: %s',
    async (_when, state, says) => {
      useWebSocketStore().state = state
      const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')

      await createWithPoll({ queued: true })

      expect(showInfo.mock.calls.length > 0).toBe(says)
    }
  )
})
