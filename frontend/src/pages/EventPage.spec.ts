import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest'
import {
  flushPromises,
  mount,
  type DOMWrapper,
  type VueWrapper,
} from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useEventsStore } from '@/stores'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useWebSocketStore } from '@/stores/websocket'
import { makeEvent, makeWorkspace, seedPool } from '@/test/factories'
import CalendarMonth from '@/components/calendar/CalendarMonth.vue'
import LocationInput from '@/components/form/LocationInput.vue'
import TimezoneSelect from '@/components/form/TimezoneSelect.vue'
import EventPage from './EventPage.vue'

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'evt-1' } }),
  useRouter: () => ({ push: vi.fn() }),
}))

function mountPage() {
  return mount(EventPage, {
    attachTo: document.body,
    global: { stubs: { StaticMap: true } },
  })
}

// The dates dialog has one too
function saveButton(page: VueWrapper) {
  return page
    .findAll('button')
    .filter((button) => !button.element.closest('dialog'))
    .find((button) => button.text() === 'Save')!
}

async function eraseText(
  input: Pick<DOMWrapper<Element>, 'setValue' | 'trigger'>
) {
  await input.setValue('')
  await input.trigger('blur')
}

describe('EventPage', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
    seedPool(
      useObjectPoolStore(),
      makeEvent({
        id: 'evt-1',
        name: 'Weekend away',
        permissions: { edit: { allowed: true } },
      })
    )
    vi.spyOn(useWebSocketStore(), 'isEventComplete').mockReturnValue(true)
  })

  it('closes the editor once its save is done', async () => {
    vi.spyOn(useEventsStore(), 'updateEvent').mockResolvedValue()
    const page = mountPage()

    await page.find('[data-testid="edit-name-button"]').trigger('click')
    await page.find('[data-testid="edit-name-input"]').setValue('Beach weekend')
    await page.find('[data-testid="edit-name-input"]').trigger('submit')
    await flushPromises()

    expect(page.find('[data-testid="edit-name-input"]').exists()).toBe(false)
    page.unmount()
  })

  it.each([
    [
      'with the clear button',
      (page: VueWrapper) =>
        page.get('button[aria-label="Clear"]').trigger('click'),
    ],
    [
      'by erasing its text',
      (page: VueWrapper) => eraseText(page.get('input[aria-label="Location"]')),
    ],
  ])('removes the location %s', async (_how, clear) => {
    seedPool(
      useObjectPoolStore(),
      makeEvent({
        id: 'evt-1',
        name: 'Weekend away',
        locationName: 'Texel',
        latitude: 53.1,
        longitude: 4.8,
        updatedAt: '2030-01-01T00:00:00.000Z',
        permissions: { edit: { allowed: true } },
      })
    )
    const update = vi.spyOn(useEventsStore(), 'updateEvent').mockResolvedValue()
    const page = mountPage()

    await page.get('[data-testid="edit-location-button"]').trigger('click')
    await clear(page)
    await saveButton(page).trigger('click')

    expect(update).toHaveBeenCalledWith(
      'evt-1',
      expect.objectContaining({
        locationName: null,
        latitude: null,
        longitude: null,
      }),
      expect.objectContaining({ locationName: 'Texel' })
    )
    page.unmount()
  })

  it('leaves a location someone else added while the editor was open', async () => {
    const enqueue = vi.spyOn(useCommandQueueStore(), 'enqueue')
    const page = mountPage()

    await page.get('[data-testid="edit-location-button"]').trigger('click')
    seedPool(
      useObjectPoolStore(),
      makeEvent({
        id: 'evt-1',
        name: 'Weekend away',
        locationName: 'Texel',
        latitude: 53.1,
        longitude: 4.8,
        updatedAt: '2030-01-01T00:00:00.000Z',
        permissions: { edit: { allowed: true } },
      })
    )
    await saveButton(page).trigger('click')
    await flushPromises()

    expect(enqueue).not.toHaveBeenCalled()
    page.unmount()
  })

  it('keeps what was typed in one field when another is opened', async () => {
    const page = mountPage()
    const name = '[data-testid="edit-name-input"]'
    await page.find('[data-testid="edit-name-button"]').trigger('click')
    await page.find(name).setValue('Beach weekend')

    await page.find('[data-testid="edit-description-button"]').trigger('click')

    expect(page.find<HTMLInputElement>(name).element.value).toBe(
      'Beach weekend'
    )
    page.unmount()
  })

  it('sets the time zone of the workspace when it is automatic without a location', async () => {
    seedPool(
      useObjectPoolStore(),
      makeWorkspace({ id: 'ws-1', timezone: 'Europe/Amsterdam' }),
      makeEvent({
        id: 'evt-1',
        workspaceId: 'ws-1',
        timezone: 'Asia/Makassar',
        permissions: { edit: { allowed: true } },
        updatedAt: '2030-01-01T00:00:00Z',
      })
    )
    const update = vi.spyOn(useEventsStore(), 'updateEvent').mockResolvedValue()
    const page = mountPage()

    await page.find('[data-testid="edit-timezone-button"]').trigger('click')
    page.getComponent(TimezoneSelect).vm.$emit('update:modelValue', '')
    await flushPromises()
    await saveButton(page).trigger('click')
    await flushPromises()

    expect(update).toHaveBeenCalledWith(
      'evt-1',
      { timezone: 'Europe/Amsterdam' },
      expect.anything()
    )
    page.unmount()
  })

  it('keeps a search for a time zone when someone else sets the location', async () => {
    const event = makeEvent({
      id: 'evt-1',
      workspaceId: 'ws-1',
      permissions: { edit: { allowed: true } },
      updatedAt: '2030-01-01T00:00:00Z',
    })
    seedPool(useObjectPoolStore(), makeWorkspace({ id: 'ws-1' }), event)
    const page = mountPage()
    await page.find('[data-testid="edit-timezone-button"]').trigger('click')
    page.getComponent(TimezoneSelect).vm.$emit('update:modelValue', '')
    await flushPromises()
    const input = page.get<HTMLInputElement>('#event-edit-timezone')
    await input.setValue('Auck')

    seedPool(useObjectPoolStore(), {
      ...event,
      latitude: -8.4,
      longitude: 115.2,
      updatedAt: '2030-01-02T00:00:00Z',
    })
    await flushPromises()

    expect(input.element.value).toBe('Auck')
    page.unmount()
  })

  describe('with the location and the time zone open together', () => {
    let page: VueWrapper

    beforeEach(async () => {
      vi.spyOn(useEventsStore(), 'updateEvent').mockResolvedValue()
      page = mountPage()
      await page.find('[data-testid="edit-timezone-button"]').trigger('click')
      await page.find('[data-testid="edit-location-button"]').trigger('click')
    })

    afterEach(() => page.unmount())

    async function saveAnotherPlace() {
      const input = page.getComponent(LocationInput)
      input.vm.$emit('update:modelValue', 'Auckland')
      input.vm.$emit('update:latitude', -36.8)
      input.vm.$emit('update:longitude', 174.8)
      await saveButton(page).trigger('click')
      await flushPromises()
    }

    it('closes the time zone once another place moved it', async () => {
      await saveAnotherPlace()

      expect(page.find('#event-edit-timezone').exists()).toBe(false)
    })

    it('keeps a time zone that was picked', async () => {
      page
        .getComponent(TimezoneSelect)
        .vm.$emit('update:modelValue', 'Europe/Lisbon')

      await saveAnotherPlace()

      expect(page.getComponent(TimezoneSelect).props('modelValue')).toBe(
        'Europe/Lisbon'
      )
    })
  })

  it('shows the month someone else moves the event to', async () => {
    const page = mountPage()
    await page.find('[data-testid="edit-dates-button"]').trigger('click')

    seedPool(
      useObjectPoolStore(),
      makeEvent({
        id: 'evt-1',
        startDate: '2031-10-03',
        endDate: '2031-10-05',
        updatedAt: '2030-01-01T00:00:00.000Z',
        permissions: { edit: { allowed: true } },
      })
    )
    await flushPromises()

    expect(page.findComponent(CalendarMonth).props()).toMatchObject({
      year: 2031,
      month: 9,
    })
    page.unmount()
  })

  // On a slow connection a save can still be on its way when the user
  // moves on to another field
  it('keeps an editor opened while an earlier save was still on its way', async () => {
    let finishSave: () => void = () => {}
    const save = vi
      .spyOn(useEventsStore(), 'updateEvent')
      .mockImplementation(
        () => new Promise<void>((resolve) => (finishSave = resolve))
      )
    const page = mountPage()

    await page.find('[data-testid="edit-name-button"]').trigger('click')
    await page.find('[data-testid="edit-name-input"]').setValue('Beach weekend')
    await page.find('[data-testid="edit-name-input"]').trigger('submit')
    await page.find('[data-testid="edit-dates-button"]').trigger('click')
    finishSave()
    await flushPromises()

    expect(save).toHaveBeenCalledOnce()
    const dates = page
      .findAll('dialog')
      .find((d) => d.text().includes('Event dates'))
    expect((dates!.element as HTMLDialogElement).open).toBe(true)
    page.unmount()
  })
})
