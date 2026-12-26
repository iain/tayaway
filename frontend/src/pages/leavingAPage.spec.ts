import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import {
  createMemoryHistory,
  createRouter,
  RouterView,
  type Router,
} from 'vue-router'
import OpenPollModal from '@/components/events/OpenPollModal.vue'
import EventForm from '@/components/events/EventForm.vue'
import CreateEventWizard from '@/components/events/CreateEventWizard.vue'
import {
  useDatePollsStore,
  useEventsStore,
  useTaskListsStore,
  useWorkspaceStore,
} from '@/stores'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import { makeEvent, makeWorkspace, seedPool } from '@/test/factories'
import EventCreatePage from './EventCreatePage.vue'
import EventPage from './EventPage.vue'
import EventPlanningPage from './EventPlanningPage.vue'
import TasksPage from './TasksPage.vue'

const elsewhere = { template: '<p>Elsewhere</p>' }
const wizard = {
  components: { CreateEventWizard },
  template: '<CreateEventWizard open />',
}

describe('leaving a page', () => {
  let router: Router
  let app: VueWrapper

  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
    seedPool(
      useObjectPoolStore(),
      makeWorkspace({ id: 'ws-1', name: 'Alpha' }),
      makeWorkspace({ id: 'ws-2', name: 'Beta' }),
      makeEvent({
        id: 'evt-1',
        workspaceId: 'ws-1',
        permissions: { edit: { allowed: true }, delete: { allowed: true } },
      })
    )
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
    vi.spyOn(useWebSocketStore(), 'isEventComplete').mockReturnValue(true)
  })

  afterEach(() => app.unmount())

  async function open(path: string) {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: wizard },
        { path: '/tasks', component: TasksPage },
        { path: '/events', component: elsewhere },
        { path: '/events/new', component: EventCreatePage },
        { path: '/events/:id', component: EventPage },
        { path: '/events/:id/rsvp', component: elsewhere },
        { path: '/events/:id/planning', component: EventPlanningPage },
        {
          path: '/events/:id/planning/date-ranges',
          component: elsewhere,
        },
        { path: '/profile', component: elsewhere },
      ],
    })
    await router.push(path)
    app = mount(RouterView, {
      attachTo: document.body,
      global: { plugins: [router], stubs: { StaticMap: true } },
    })
    await flushPromises()
  }

  async function press(label: string) {
    const button = app.findAll('button').filter((b) => b.text() === label)
    await button.at(-1)!.trigger('click')
    await flushPromises()
  }

  const created = { eventId: 'evt-2', queued: false }

  const saves = [
    {
      what: 'creating an event',
      from: '/events/new',
      to: '/events',
      save(answer: Promise<void>) {
        vi.spyOn(useEventsStore(), 'createEvent').mockReturnValue(
          answer.then(() => created) as never
        )
        app
          .getComponent(EventForm)
          .vm.$emit('submit', { name: 'Trip' } as never)
      },
    },
    {
      what: 'creating an event in steps',
      from: '/',
      to: '/events/evt-2',
      async save(answer: Promise<void>) {
        vi.spyOn(useEventsStore(), 'createEvent').mockReturnValue(
          answer.then(() => created) as never
        )
        await app.get('input').setValue('Trip')
        await app.get('form').trigger('submit')
        const noDates = app
          .findAll('button')
          .find((b) => b.text().includes('no dates yet'))!
        await noDates.trigger('click')
      },
    },
    {
      what: 'opening a poll',
      from: '/events/evt-1/planning',
      to: '/events/evt-1/planning/date-ranges',
      save(answer: Promise<void>) {
        vi.spyOn(useDatePollsStore(), 'createPoll').mockReturnValue(
          answer as never
        )
        app.getComponent(OpenPollModal).vm.$emit('confirm', '2099-01-01')
      },
    },
    {
      what: 'deleting an event',
      from: '/events/evt-1',
      to: '/events',
      async save(answer: Promise<void>) {
        vi.spyOn(useEventsStore(), 'deleteEvent').mockReturnValue(
          answer as never
        )
        // The last one is in the dialog
        await press('Delete event')
      },
    },
  ]

  it.each(saves)('goes on to $to after $what', async ({ from, to, save }) => {
    await open(from)

    await save(Promise.resolve())
    await flushPromises()

    expect(router.currentRoute.value.path).toBe(to)
  })

  it.each(saves)(
    'stays where you went while $what took long',
    async ({ from, save }) => {
      await open(from)
      let finish = () => {}
      await save(new Promise((resolve) => (finish = resolve)))
      await router.push('/profile')

      finish()
      await flushPromises()

      expect(router.currentRoute.value.path).toBe('/profile')
    }
  )

  it.each(saves.slice(1, 3))(
    'stays in the workspace you went to while $what took long',
    async ({ from, save }) => {
      await open(from)
      let finish = () => {}
      await save(new Promise((resolve) => (finish = resolve)))
      useWorkspaceStore().currentWorkspaceId = 'ws-2'
      await flushPromises()
      const push = vi.spyOn(router, 'push')

      finish()
      await flushPromises()

      expect(push).not.toHaveBeenCalled()
    }
  )

  it.each(saves)(
    'goes on after $what when the first workspace arrives meanwhile',
    async ({ from, to, save }) => {
      useWorkspaceStore().currentWorkspaceId = null
      await open(from)
      let finish = () => {}
      await save(new Promise((resolve) => (finish = resolve)))
      useWorkspaceStore().currentWorkspaceId = 'ws-1'

      finish()
      await flushPromises()

      expect(router.currentRoute.value.path).toBe(to)
    }
  )

  it.each(['/events/new', '/events/new/'])(
    'goes on after creating an event at %s',
    async (address) => {
      await open(address)

      saves[0]!.save(Promise.resolve())
      await flushPromises()

      expect(router.currentRoute.value.path).toBe('/events')
    }
  )

  it('keeps the next event you are filling in when an earlier one is saved', async () => {
    await open('/events/new')
    let finish = () => {}
    void saves[0]!.save(new Promise((resolve) => (finish = resolve)))
    await router.push('/profile')
    await router.push('/events/new')

    finish()
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/events/new')
  })

  it('is still saving while the page after creating an event loads', async () => {
    await open('/events/new')
    let load = () => {}
    router.beforeResolve(() => new Promise<void>((resolve) => (load = resolve)))

    saves[0]!.save(Promise.resolve())
    await flushPromises()
    expect(app.getComponent(EventForm).props('loading')).toBe(true)

    load()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/events')
  })

  it('leaves the other pages of an event it deleted', async () => {
    await open('/events/evt-1')
    let finish = () => {}
    await saves[3]!.save(new Promise((resolve) => (finish = resolve)))
    await router.push('/events/evt-1/rsvp')

    finish()
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/events')
  })

  describe('for another workspace', () => {
    const nameInput = '[data-testid="new-list-name-input"]'

    async function switchTo(id: string) {
      useWorkspaceStore().currentWorkspaceId = id
      await nextTick()
    }

    it('drops the name of a list that was being typed', async () => {
      await open('/tasks')
      await app.get('[data-testid="add-task-list-button"]').trigger('click')
      await flushPromises()
      await app.get(nameInput).setValue('Alpha groceries')

      await switchTo('ws-2')

      expect(app.find(nameInput).exists()).toBe(false)
    })

    it.each([
      ['there', ['ws-2']],
      ['after coming back', ['ws-2', 'ws-1']],
    ])(
      'keeps a list being typed %s when an earlier one is saved',
      async (_where, workspaces) => {
        await open('/tasks')
        await app.get('[data-testid="add-task-list-button"]').trigger('click')
        await flushPromises()
        await app.get(nameInput).setValue('Alpha groceries')
        let finish = () => {}
        vi.spyOn(useTaskListsStore(), 'createTaskList').mockReturnValue(
          new Promise<void>((resolve) => (finish = resolve)).then(() => ({
            listId: 'list-1',
            queued: false,
          })) as never
        )
        await app.get('[data-testid="new-list-form"] form').trigger('submit')

        for (const id of workspaces) {
          await switchTo(id)
        }
        await app.get('[data-testid="add-task-list-button"]').trigger('click')
        await flushPromises()
        const input = app.get<HTMLInputElement>(nameInput)
        expect(input.element.disabled).toBe(false)
        await input.setValue('Camping gear')
        finish()
        await flushPromises()

        expect(app.get<HTMLInputElement>(nameInput).element.value).toBe(
          'Camping gear'
        )
      }
    )

    it('leaves the form of an event once it is saved', async () => {
      await open('/events/new')
      let finish = () => {}
      void saves[0]!.save(new Promise((resolve) => (finish = resolve)))
      await switchTo('ws-2')
      expect(app.text()).not.toContain('will be created in')

      finish()
      await flushPromises()

      expect(router.currentRoute.value.path).toBe('/events')
    })

    it('keeps the form of an event that was refused', async () => {
      await open('/events/new')
      await app.get('#name').setValue('Trip')
      let refuse = () => {}
      void saves[0]!.save(
        new Promise((_resolve, reject) => (refuse = () => reject(new Error())))
      )
      await switchTo('ws-2')

      refuse()
      await flushPromises()

      expect(app.get<HTMLInputElement>('#name').element.value).toBe('Trip')
      expect(app.text()).toContain('Failed to create event')
      expect(app.text()).toContain('This event will be created in Beta.')
    })

    it('says where an event being created in steps will go', async () => {
      await open('/')
      await app.get('input').setValue('Trip')
      expect(app.text()).not.toContain('will be created in')

      await switchTo('ws-2')

      expect(app.text()).toContain('This event will be created in Beta.')
      expect(app.get<HTMLInputElement>('input').element.value).toBe('Trip')
    })

    it('says so when an event created in steps is refused', async () => {
      await open('/')
      void saves[1]!.save(Promise.reject(new Error('Refused')))
      await flushPromises()

      expect(app.text()).toContain('Failed to create event')
    })

    it('says where an event that was being filled in will go', async () => {
      await open('/events/new')
      await app.get('#name').setValue('Trip')
      expect(app.text()).not.toContain('will be created in')

      await switchTo('ws-2')

      expect(app.text()).toContain('This event will be created in Beta.')
      expect(app.get<HTMLInputElement>('#name').element.value).toBe('Trip')
    })
  })
})
