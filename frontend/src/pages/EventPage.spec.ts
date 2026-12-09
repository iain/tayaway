import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useEventsStore } from '@/stores'
import { useWebSocketStore } from '@/stores/websocket'
import { makeEvent, seedPool } from '@/test/factories'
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
