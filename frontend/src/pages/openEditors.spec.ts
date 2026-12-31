import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useNotificationsStore } from '@/stores/notifications'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import LocationInput from '@/components/form/LocationInput.vue'
import TimezoneSelect from '@/components/form/TimezoneSelect.vue'
import EditChoreTimePopover from '@/components/chores/EditChoreTimePopover.vue'
import TaskListCard from '@/components/tasks/TaskListCard.vue'
import TaskSheet from '@/components/tasks/TaskSheet.vue'
import {
  makeChore,
  makeEvent,
  makeTaskItem,
  makeTaskList,
  makeWorkspace,
  okResponse,
  seedPool,
} from '@/test/factories'
import EventPage from './EventPage.vue'
import SettingsWorkspaceGeneralPage from './SettingsWorkspaceGeneralPage.vue'

const params = vi.hoisted(() => ({ id: '' }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params }),
  useRouter: () => ({ push: vi.fn() }),
}))

// Someone else can change what an editor is open for. Saving may only send
// what its user changed, and says which value they saw, so whoever's value it
// replaces is told.
describe('[SYNC-G-408] an editor that was open while someone else saved', () => {
  let page: VueWrapper | undefined
  let enqueue: Mock<ReturnType<typeof useCommandQueueStore>['enqueue']>

  beforeEach(() => {
    setActivePinia(createPinia())
    enqueue = vi
      .spyOn(useCommandQueueStore(), 'enqueue')
      .mockResolvedValue(okResponse({ objects: [] }))
    vi.spyOn(useWebSocketStore(), 'isEventComplete').mockReturnValue(true)
  })

  afterEach(() => page?.unmount())

  // The fields sent, and the values the request says its user saw
  function saved() {
    expect(enqueue).toHaveBeenCalledOnce()
    const [, , body, optimistic] = enqueue.mock.calls[0]!
    const fields = JSON.parse(JSON.stringify(body)) as Record<string, unknown>
    return { fields, base: (optimistic as { base?: unknown }).base }
  }

  async function click(selector: string) {
    await page!.get(selector).trigger('click')
    await flushPromises()
  }

  const later = { updatedAt: '2030-01-01T00:00:00.000Z' }

  describe('of an event', () => {
    const place = { locationName: 'Texel', latitude: 53.06, longitude: 4.8 }
    const event = makeEvent({
      id: 'evt-1',
      name: 'Weekend',
      startDate: '2027-06-01',
      endDate: '2027-06-03',
      timezone: 'Europe/Amsterdam',
      permissions: { edit: { allowed: true } },
      ...place,
    })
    const theirs = (changes: Partial<typeof event>) =>
      seedPool(useObjectPoolStore(), { ...event, ...later, ...changes })

    beforeEach(() => {
      params.id = 'evt-1'
      seedPool(useObjectPoolStore(), event)
      page = mount(EventPage, {
        attachTo: document.body,
        global: { stubs: { StaticMap: true } },
      })
    })

    async function save() {
      await page!
        .findAll('button')
        .filter((button) => !button.element.closest('dialog:not([open])'))
        .find((button) => button.text() === 'Save')!
        .trigger('click')
      await flushPromises()
    }

    it('says which name its user saw', async () => {
      await click('[data-testid="edit-name-button"]')
      const input = page!.get<HTMLInputElement>(
        '[data-testid="edit-name-input"]'
      )
      await input.setValue('Mine')
      theirs({ name: 'Theirs', description: 'Theirs' })
      await flushPromises()
      expect(input.element.value).toBe('Mine')
      await page!.get('form').trigger('submit')
      await flushPromises()

      expect(saved()).toEqual({
        fields: { name: 'Mine' },
        base: { name: 'Weekend' },
      })
    })

    it('shows their name as long as its user typed nothing', async () => {
      await click('[data-testid="edit-name-button"]')
      theirs({ name: 'Theirs' })
      await flushPromises()

      const input = page!.get<HTMLInputElement>(
        '[data-testid="edit-name-input"]'
      )
      expect(input.element.value).toBe('Theirs')
    })

    it('says which description its user saw, also when there was none', async () => {
      theirs({ description: null })
      await click('[data-testid="edit-description-button"]')
      await page!
        .get('[data-testid="edit-description-input"]')
        .setValue('Bring a towel')
      await page!.get('form').trigger('submit')
      await flushPromises()

      expect(saved()).toEqual({
        fields: { description: 'Bring a towel' },
        base: { description: null },
      })
    })

    it.each([
      ['name', { name: 'Theirs' }],
      ['description', { description: 'Theirs' }],
      ['dates', { startDate: '2027-07-01', endDate: '2027-07-02' }],
      ['location', { locationName: 'Ameland', latitude: 53.4, longitude: 5.7 }],
      ['location', { timezone: 'Europe/London' }],
      ['timezone', { timezone: 'Europe/London' }],
    ])(
      'sends nothing for an unchanged %s they changed to %o',
      async (field, change) => {
        await click(`[data-testid="edit-${field}-button"]`)
        theirs(change)
        await flushPromises()
        if (field === 'name') {
          await page!.get('form').trigger('submit')
        } else {
          await save()
        }
        await flushPromises()

        expect(enqueue).not.toHaveBeenCalled()
      }
    )

    it('moves the time zone along with the location, also back to the one its user saw', async () => {
      await click('[data-testid="edit-location-button"]')
      theirs({
        locationName: 'London',
        latitude: 51.5,
        longitude: -0.1,
        timezone: 'Europe/London',
      })
      await flushPromises()
      const ameland = { latitude: 53.45, longitude: 5.75 }
      const input = page!.getComponent(LocationInput)
      input.vm.$emit('update:modelValue', 'Ameland')
      input.vm.$emit('update:latitude', ameland.latitude)
      input.vm.$emit('update:longitude', ameland.longitude)
      await save()

      expect(saved()).toEqual({
        fields: {
          location_name: 'Ameland',
          ...ameland,
          timezone: 'Europe/Amsterdam',
        },
        base: { ...place, timezone: 'Europe/Amsterdam' },
      })
    })

    it('moves the time zone back along with a location they moved', async () => {
      await click('[data-testid="edit-location-button"]')
      theirs({
        locationName: 'London',
        latitude: 51.5,
        longitude: -0.1,
        timezone: 'Europe/London',
      })
      await flushPromises()
      page!
        .getComponent(LocationInput)
        .vm.$emit('update:modelValue', 'Texel, Netherlands')
      await save()

      expect(saved().fields).toEqual({
        location_name: 'Texel, Netherlands',
        latitude: place.latitude,
        longitude: place.longitude,
        timezone: 'Europe/Amsterdam',
      })
    })

    it('moves a time zone chosen by hand back along with a location they moved', async () => {
      theirs({ timezone: 'Asia/Makassar' })
      await flushPromises()
      await click('[data-testid="edit-location-button"]')
      theirs({
        locationName: 'London',
        latitude: 51.5,
        longitude: -0.1,
        timezone: 'Europe/London',
        updatedAt: '2030-01-02T00:00:00.000Z',
      })
      await flushPromises()
      page!
        .getComponent(LocationInput)
        .vm.$emit('update:modelValue', 'Texel, Netherlands')
      await save()

      expect(saved().fields).toMatchObject({ timezone: 'Asia/Makassar' })
    })

    it('sets an automatic time zone its user saw over the one they changed it to', async () => {
      await click('[data-testid="edit-timezone-button"]')
      theirs({ timezone: 'Europe/London' })
      page!.getComponent(TimezoneSelect).vm.$emit('update:modelValue', '')
      await save()

      expect(saved()).toEqual({
        fields: { timezone: 'Europe/Amsterdam' },
        base: { timezone: 'Europe/Amsterdam' },
      })
    })

    it('keeps a time zone chosen by hand when the location stays the same', async () => {
      theirs({ timezone: 'Europe/London' })
      await flushPromises()

      await click('[data-testid="edit-location-button"]')
      await save()

      expect(enqueue).not.toHaveBeenCalled()
    })
  })

  describe("of a list's name", () => {
    const taskList = makeTaskList({ name: 'Shopping' })

    beforeEach(async () => {
      seedPool(useObjectPoolStore(), taskList)
      page = mount(TaskListCard, {
        props: { taskList },
        attachTo: document.body,
      })
      await pickRename()
    })

    async function pickRename() {
      await click('[data-testid="list-menu-button"]')
      document
        .querySelector<HTMLElement>('[data-testid="rename-list-button"]')!
        .click()
      await flushPromises()
    }

    async function renameByOther() {
      const renamed = { ...taskList, ...later, name: 'Theirs' }
      seedPool(useObjectPoolStore(), renamed)
      await page!.setProps({ taskList: renamed })
    }

    it('sends nothing when its user clicks away', async () => {
      await renameByOther()
      await page!.get('[data-testid="rename-list-input"]').trigger('blur')
      await flushPromises()

      expect(enqueue).not.toHaveBeenCalled()
    })

    it('sends nothing when its user cancels, which takes the focus away', async () => {
      const input = page!.get('[data-testid="rename-list-input"]')
      await input.setValue('Mine')
      await input.trigger('keyup.escape')
      await input.trigger('blur')
      await flushPromises()

      expect(enqueue).not.toHaveBeenCalled()
    })

    it('says which name its user saw', async () => {
      const input = page!.get('[data-testid="rename-list-input"]')
      await input.setValue('Mine')
      await renameByOther()
      await input.trigger('blur')
      await flushPromises()

      expect(saved()).toEqual({
        fields: { name: 'Mine' },
        base: { name: 'Shopping' },
      })
    })

    it('shows the list again while it saves', async () => {
      enqueue.mockReturnValue(new Promise(() => {}))
      const input = page!.get('[data-testid="rename-list-input"]')
      await input.setValue('Mine')
      await input.trigger('keydown.enter')

      expect(page!.find('[data-testid="rename-list-input"]').exists()).toBe(
        false
      )
    })

    it('goes on when Enter only accepts what an input method suggests', async () => {
      const input = page!.get('[data-testid="rename-list-input"]')
      await input.trigger('keydown', { key: 'Enter', isComposing: true })

      expect(page!.find('[data-testid="rename-list-input"]').exists()).toBe(
        true
      )
    })

    it('keeps the Enter that saves from the shortcuts of the page', async () => {
      const shortcut = vi.fn()
      window.addEventListener('keydown', shortcut)
      await page!
        .get('[data-testid="rename-list-input"]')
        .trigger('keydown.enter')
      window.removeEventListener('keydown', shortcut)

      expect(shortcut).not.toHaveBeenCalled()
    })

    it('can be renamed again while the last name is still being saved', async () => {
      enqueue.mockReturnValue(new Promise(() => {}))
      await page!.get('[data-testid="rename-list-input"]').setValue('Mien')
      await page!
        .get('[data-testid="rename-list-input"]')
        .trigger('keydown.enter')

      await pickRename()
      const input = page!.get('[data-testid="rename-list-input"]')
      expect(document.activeElement).toBe(input.element)
      await input.setValue('Mine')
      await input.trigger('keydown.enter')

      expect(enqueue).toHaveBeenCalledTimes(2)
    })

    it('gives the typed name back when it is refused', async () => {
      enqueue.mockRejectedValue(new Error('Refused'))
      await page!.get('[data-testid="rename-list-input"]').setValue('Mine')
      await page!.get('[data-testid="rename-list-input"]').trigger('blur')
      await flushPromises()

      const input = page!.get<HTMLInputElement>(
        '[data-testid="rename-list-input"]'
      )
      expect(input.element.value).toBe('Mine')
      expect(page!.get('[role="alert"]').text()).toContain("Couldn't save")
    })
  })

  describe('of a task', () => {
    const task = makeTaskItem({
      content: 'Bread',
      description: 'The brown one',
      due: '2099-05-04T09:30:00',
      showWithoutTime: false,
    })

    beforeEach(() => {
      vi.useFakeTimers()
      seedPool(
        useObjectPoolStore(),
        makeTaskList({ id: task.taskListId }),
        task
      )
      page = mount(TaskSheet, {
        props: { itemId: task.id },
        attachTo: document.body,
      })
    })

    afterEach(() => vi.useRealTimers())

    // Typed while someone else saves a change to the task
    async function type(selector: string, value: string, theirs: object) {
      await page!.get(selector).setValue(value)
      seedPool(useObjectPoolStore(), { ...task, ...later, ...theirs })
      await flushPromises()
    }

    async function pause() {
      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()
    }

    const shown = (selector: string) =>
      (page!.get(selector).element as HTMLInputElement).value

    const title = '[data-testid="task-sheet-title"]'
    const note = '[data-testid="task-sheet-note"]'
    const date = 'input[type="date"]'

    it('says which title its user saw', async () => {
      await type(title, 'White bread', { content: 'Rye bread' })
      await page!.get(title).trigger('blur')
      await flushPromises()

      expect(saved()).toEqual({
        fields: { content: 'White bread' },
        base: { content: 'Bread' },
      })
    })

    it('says which note its user saw', async () => {
      await type(note, 'The white one', { description: 'The rye one' })
      await pause()

      expect(saved()).toEqual({
        fields: { description: 'The white one' },
        base: { description: 'The brown one' },
      })
    })

    it('says which date its user saw, and leaves a repeat they set alone', async () => {
      await type(date, '2099-05-06', {
        due: '2099-05-04T18:00:00',
        recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'daily' }],
        repeatFrom: 'due',
      })
      await pause()

      expect(saved()).toEqual({
        fields: { due: '2099-05-06T09:30:00', show_without_time: false },
        base: { due: '2099-05-04T09:30:00', showWithoutTime: false },
      })
    })

    // How the task was before its user started
    async function before(changes: Partial<typeof task>) {
      const updatedAt = '2029-01-01T00:00:00.000Z'
      seedPool(useObjectPoolStore(), { ...task, ...changes, updatedAt })
      await flushPromises()
    }

    const weekly = {
      recurrenceRules: [
        {
          '@type': 'RecurrenceRule' as const,
          frequency: 'weekly' as const,
          byDay: [{ '@type': 'NDay' as const, day: 'mo' as const }],
        },
      ],
      repeatFrom: 'due' as const,
    }

    it('leaves out a repeat they stopped while its user moved the date', async () => {
      await before(weekly)
      await type(date, '2099-05-06', {
        recurrenceRules: null,
        repeatFrom: null,
      })
      await pause()

      expect(saved().fields).toEqual({
        due: '2099-05-06T09:30:00',
        show_without_time: false,
      })
    })

    it('leaves out a repeat they changed while its user moved the time', async () => {
      const last = {
        '@type': 'RecurrenceRule' as const,
        frequency: 'monthly' as const,
        byMonthDay: [31],
        skip: 'backward' as const,
      }
      const due = '2099-02-28T09:30:00'
      await before({ due, recurrenceRules: [last], repeatFrom: 'due' })
      await type('input[type="time"]', '10:00', {
        due,
        recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'daily' }],
        repeatFrom: 'due',
      })
      await pause()

      expect(saved().fields).toEqual({
        due: '2099-02-28T10:00:00',
        show_without_time: false,
      })
    })

    it('sends the repeat along when they removed it with the date', async () => {
      await before(weekly)
      await type('input[type="time"]', '10:00', {
        due: null,
        recurrenceRules: null,
        repeatFrom: null,
      })
      await pause()

      expect(saved().fields).toEqual({
        due: '2099-05-04T10:00:00',
        show_without_time: false,
        recurrence_rules: weekly.recurrenceRules,
        repeat_from: 'due',
      })
    })

    it('says so when they removed the date a chosen repeat needs', async () => {
      const showError = vi.spyOn(useNotificationsStore(), 'showError')
      await type(`#task-due-${task.id}-repeat`, 'daily', { due: null })
      await pause()

      expect(enqueue).not.toHaveBeenCalled()
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        'Your repeat wasn’t saved: the date was removed.'
      )
    })

    // The queue is mocked, so the task never shows what was saved here
    it('clears a date it has just saved', async () => {
      await before({ due: null })
      await page!.get(date).setValue('2099-05-06')
      await pause()
      enqueue.mockClear()

      await page!.get(date).setValue('')
      await pause()

      expect(saved().fields).toEqual({ due: null, show_without_time: false })
    })

    it('keeps showing a title it has just saved', async () => {
      await page!.get(title).setValue('White bread')
      await page!.get(title).trigger('keydown.enter')
      await page!.get(title).setValue('White bread!')
      await page!.get(title).setValue('White bread')
      await page!.get(title).trigger('blur')
      await flushPromises()

      expect(enqueue).toHaveBeenCalledOnce()
      expect(shown(title)).toBe('White bread')
    })

    it('keeps the date and reminder set elsewhere while its user typed a date and cleared it', async () => {
      const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
      await before({ due: null })
      await type(date, '2099-05-06', { due: '2099-05-08T09:30:00' })
      useAuthStore().account = { id: 'user-1' } as never
      seedPool(useObjectPoolStore(), {
        id: 'alert-1',
        objectType: 'taskAlert',
        workspaceId: 'ws-1',
        taskItemId: task.id,
        userId: 'user-1',
        trigger: {
          '@type': 'OffsetTrigger',
          offset: '-PT15M',
          relativeTo: 'end',
        },
        createdAt: later.updatedAt,
        ...later,
      })
      await flushPromises()
      await page!.get(date).setValue('')
      await pause()

      expect(enqueue).not.toHaveBeenCalled()
      expect(showInfo).not.toHaveBeenCalled()
      expect(shown(date)).toBe('2099-05-08')
    })

    it.each([
      ['title', title, 'Bread', { content: 'Rye bread' }, 'Rye bread'],
      [
        'note',
        note,
        'The brown one',
        { description: 'The rye one' },
        'The rye one',
      ],
      [
        'date',
        date,
        '2099-05-04',
        { due: '2099-05-08T09:30:00' },
        '2099-05-08',
      ],
    ])(
      'sends nothing for a %s typed back to what it was, and shows theirs',
      async (_field, selector, before, change, theirs) => {
        await page!.get(selector).setValue('2099-05-05')
        await type(selector, before, change)
        await page!.get(selector).trigger('blur')
        await pause()

        expect(enqueue).not.toHaveBeenCalled()
        expect(shown(selector)).toBe(theirs)
      }
    )
  })

  describe('of a workspace', () => {
    const workspace = makeWorkspace({
      name: 'Friends',
      permissions: { edit: { allowed: true } },
    })

    beforeEach(() => {
      params.id = workspace.id
      seedPool(useObjectPoolStore(), workspace)
      page = mount(SettingsWorkspaceGeneralPage, {
        attachTo: document.body,
      })
    })

    async function changeByOther() {
      seedPool(useObjectPoolStore(), {
        ...workspace,
        ...later,
        name: 'Theirs',
        timezone: 'Europe/London',
      })
      await flushPromises()
    }

    function nameInput() {
      return page!.get<HTMLInputElement>('input[aria-label="Workspace name"]')
    }

    it.each(['name', 'timezone'])(
      'sends nothing for an unchanged %s',
      async (field) => {
        await click(`[data-testid="edit-workspace-${field}-button"]`)
        await changeByOther()
        await click(`[data-testid="save-workspace-${field}"]`)

        expect(enqueue).not.toHaveBeenCalled()
      }
    )

    it('says which name its user saw', async () => {
      await click('[data-testid="edit-workspace-name-button"]')
      await nameInput().setValue('Mine')
      await changeByOther()
      expect(nameInput().element.value).toBe('Mine')
      await click('[data-testid="save-workspace-name"]')

      expect(saved()).toEqual({
        fields: { name: 'Mine' },
        base: { name: 'Friends' },
      })
    })

    it('shows their name as long as its user typed nothing', async () => {
      await click('[data-testid="edit-workspace-name-button"]')
      await changeByOther()
      expect(nameInput().element.value).toBe('Theirs')

      await nameInput().setValue('Mine')
      await click('[data-testid="save-workspace-name"]')

      expect(saved()).toEqual({
        fields: { name: 'Mine' },
        base: { name: 'Theirs' },
      })
    })
  })

  it("says which reminder time a chore's editor showed", async () => {
    const chore = makeChore({ time: '09:00' })
    seedPool(useObjectPoolStore(), chore)
    page = mount(EditChoreTimePopover, {
      props: {
        chore,
        anchorEl: document.createElement('div'),
        rosterId: 'roster-1',
      },
    })
    const input = page.get('input[type="time"]')
    await input.setValue('08:00')
    const moved = { ...chore, ...later, time: '10:00' }
    seedPool(useObjectPoolStore(), moved)
    await page.setProps({ chore: moved })

    await input.trigger('keydown.enter')
    await flushPromises()

    expect(saved()).toEqual({
      fields: { time: '08:00' },
      base: { time: '09:00' },
    })
  })
})
