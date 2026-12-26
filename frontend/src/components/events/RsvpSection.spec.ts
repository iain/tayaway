import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import CalendarMonth from '@/components/calendar/CalendarMonth.vue'
import RsvpSection from './RsvpSection.vue'
import type {
  HydratedAttendance,
  HydratedEvent,
} from '@/composables/useHydratedEvent'
import type { PoolGuest, PoolMember } from '@/types/pool'
import type { WorkspaceArea } from '@/utils/workspaceAreas'

let mockMembers: PoolMember[] = []
let mockGuests: PoolGuest[] = []
let mockExpenses: Array<{ eventId: string; userId: string }> = []

vi.mock('@/stores/objectPool', () => ({
  useObjectPoolStore: () => ({
    get: (_type: string, id: string) => mockGuests.find((g) => g.id === id),
    getAll: (type: string) =>
      type === 'expense' ? mockExpenses : type === 'guest' ? mockGuests : [],
    findBy: (_type: string, field: string, value: unknown) =>
      mockMembers.find(
        (m) => (m as unknown as Record<string, unknown>)[field] === value
      ),
  }),
}))

const submitMemberAttendanceSpy = vi.fn()
const removeGuestSpy = vi.fn()
const upsertGuestAttendanceSpy = vi.fn()
vi.mock('@/stores/attendances', () => ({
  useAttendancesStore: () => ({
    submitMemberAttendance: submitMemberAttendanceSpy,
    removeGuest: removeGuestSpy,
    upsertGuestAttendance: upsertGuestAttendanceSpy,
  }),
}))

const showInfoSpy = vi.fn()
vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({ showInfo: showInfoSpy }),
}))

const renameGuestSpy = vi.fn()
vi.mock('@/stores/guests', () => ({
  useGuestsStore: () => ({
    renameGuest: renameGuestSpy,
  }),
}))

const BASE = {
  updatedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
}

function mkMember(overrides: Partial<PoolMember> = {}): PoolMember {
  return {
    ...BASE,
    id: 'member-bob',
    objectType: 'member',
    workspaceId: 'ws-1',
    userId: 'user-bob',
    email: 'bob@example.com',
    name: 'Bob',
    phoneNumber: null,
    birthday: null,
    locationName: null,
    latitude: null,
    longitude: null,
    role: 'member',
    ...overrides,
  }
}

function mkAttendance(
  overrides: Partial<HydratedAttendance> = {}
): HydratedAttendance {
  const member = mkMember({
    id: 'member-alice',
    userId: 'user-alice',
    name: 'Alice',
  })
  return {
    ...BASE,
    id: 'att-1',
    objectType: 'attendance',
    eventId: 'event-1',
    userId: 'user-alice',
    guestId: null,
    hostUserId: null,
    status: 'going',
    days: null,
    createdByUserId: 'user-alice',
    attendee: {
      name: member.name!,
      isGuest: false,
      billingUserId: 'user-alice',
      member,
      guest: undefined,
      hostMember: undefined,
    },
    ...overrides,
  }
}

function mkGuestAttendance(
  overrides: Partial<HydratedAttendance> = {}
): HydratedAttendance {
  const hostMember = mkMember({
    id: 'member-alice',
    userId: 'user-alice',
    name: 'Alice',
  })
  return mkAttendance({
    id: 'att-guest',
    userId: null,
    guestId: 'guest-emma',
    hostUserId: 'user-alice',
    attendee: {
      name: 'Emma',
      isGuest: true,
      billingUserId: 'user-alice',
      member: undefined,
      guest: {
        ...BASE,
        id: 'guest-emma',
        objectType: 'guest',
        workspaceId: 'ws-1',
        name: 'Emma',
        placeholder: false,
        createdByUserId: 'user-alice',
      },
      hostMember,
    },
    ...overrides,
  })
}

function mkEvent(attendances: HydratedAttendance[]): HydratedEvent {
  return {
    ...BASE,
    id: 'event-1',
    objectType: 'event',
    name: 'Trip',
    description: null,
    startDate: '2026-07-01',
    endDate: '2026-07-07',
    locationName: null,
    latitude: null,
    longitude: null,
    timezone: 'Europe/Amsterdam',
    workspaceId: 'ws-1',
    userId: 'user-alice',
    datePollId: null,
    attendanceIds: attendances.map((a) => a.id),
    workspace: undefined,
    member: undefined,
    datePoll: null,
    attendances,
  }
}

function mkWorkspace(
  members: Array<{ userId: string; name: string }>
): NonNullable<HydratedEvent['workspace']> {
  return {
    ...BASE,
    id: 'ws-1',
    objectType: 'workspace' as const,
    name: 'Test',
    timezone: 'Europe/Amsterdam',
    features: ['events', 'tasks'] as WorkspaceArea[],
    memberIds: members.map((m) => `member-${m.userId}`),
    members: members.map((m) => ({
      ...BASE,
      id: `member-${m.userId}`,
      objectType: 'member' as const,
      userId: m.userId,
      email: `${m.userId}@example.com`,
      name: m.name,
      role: 'member' as const,
    })),
  }
}

function mountSection(
  attendances: HydratedAttendance[],
  workspace?: HydratedEvent['workspace']
) {
  const event = mkEvent(attendances)
  if (workspace !== undefined) event.workspace = workspace
  return mount(RsvpSection, {
    attachTo: document.body,
    props: { event, currentUserId: 'user-alice' },
    global: {
      stubs: {
        teleport: true,
        BaseModal: {
          template: '<div v-if="open"><slot /></div>',
          props: ['open'],
        },
        BaseCard: { template: '<div><slot /></div>' },
        SectionHeading: { template: '<div><slot /></div>' },
        DateRangeDisplay: { template: '<span></span>' },
        AppButton: { template: '<button><slot /></button>' },
        TextButton: { template: '<button><slot /></button>' },
        IconButton: { template: '<button><slot /></button>' },
        CalendarMonth: { template: '<div></div>' },
      },
    },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  submitMemberAttendanceSpy.mockReset()
  removeGuestSpy.mockReset()
  upsertGuestAttendanceSpy.mockReset()
  renameGuestSpy.mockReset()
  showInfoSpy.mockReset()
  mockExpenses = []
  mockGuests = []
  mockMembers = [
    mkMember({ id: 'member-alice', userId: 'user-alice', name: 'Alice' }),
    mkMember({ id: 'member-bob', userId: 'user-bob', name: 'Bob' }),
  ]
})

describe('RsvpSection filed-by badge', () => {
  it("shows the actor's name when an RSVP was filed on someone else's behalf", () => {
    const attendance = mkAttendance({
      userId: 'user-alice',
      createdByUserId: 'user-bob',
    })

    const wrapper = mountSection([attendance])

    const badge = wrapper.find('[data-testid="rsvp-filed-by"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toContain('Bob')
  })

  it('hides the badge when the actor matches the subject', () => {
    const attendance = mkAttendance({
      userId: 'user-alice',
      createdByUserId: 'user-alice',
    })

    const wrapper = mountSection([attendance])

    expect(wrapper.find('[data-testid="rsvp-filed-by"]').exists()).toBe(false)
  })
})

describe('RsvpSection on-behalf actions', () => {
  async function openMenuAndClick(
    wrapper: ReturnType<typeof mountSection>,
    label: string
  ) {
    await wrapper.find('[data-testid="rsvp-other-menu"]').trigger('click')
    await wrapper.vm.$nextTick()
    const item = wrapper
      .findAll('[role="menuitem"]')
      .find((b) => b.text() === label)
    expect(item, `menu item "${label}" should exist`).toBeDefined()
    await item!.trigger('click')
  }

  it('files an attendance for another member from the no-response list', async () => {
    const workspace = {
      ...BASE,
      id: 'ws-1',
      objectType: 'workspace' as const,
      name: 'Test',
      timezone: 'Europe/Amsterdam',
      features: ['events', 'tasks'] as WorkspaceArea[],
      ownerUserId: 'user-alice',
      memberIds: ['member-bob'],
      members: [
        {
          ...BASE,
          id: 'member-bob',
          objectType: 'member' as const,
          userId: 'user-bob',
          email: 'bob@example.com',
          name: 'Bob',
          role: 'member' as const,
        },
      ],
    }

    const wrapper = mountSection([], workspace)
    await openMenuAndClick(wrapper, 'Mark as attending')

    expect(submitMemberAttendanceSpy).toHaveBeenCalledWith('event-1', 'going', {
      onBehalfOfUserId: 'user-bob',
    })
  })

  it("flips another member's attendance from going to declined", async () => {
    const attendance = mkAttendance({
      id: 'att-bob',
      userId: 'user-bob',
      createdByUserId: 'user-bob',
      attendee: {
        name: 'Bob',
        isGuest: false,
        billingUserId: 'user-bob',
        member: mkMember(),
        guest: undefined,
        hostMember: undefined,
      },
    })

    const wrapper = mountSection([attendance])
    await openMenuAndClick(wrapper, 'Mark as not attending')

    expect(submitMemberAttendanceSpy).toHaveBeenCalledWith(
      'event-1',
      'declined',
      { onBehalfOfUserId: 'user-bob' }
    )
  })

  it('blocks declining another member who has expenses and names them in the dialog', async () => {
    const attendance = mkAttendance({
      id: 'att-bob',
      userId: 'user-bob',
      createdByUserId: 'user-bob',
      attendee: {
        name: 'Bob',
        isGuest: false,
        billingUserId: 'user-bob',
        member: mkMember(),
        guest: undefined,
        hostMember: undefined,
      },
    })
    mockExpenses = [{ eventId: 'event-1', userId: 'user-bob' }]

    const wrapper = mountSection([attendance])
    await openMenuAndClick(wrapper, 'Mark as not attending')

    expect(submitMemberAttendanceSpy).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Bob has expenses on this event')
  })
})

describe('RsvpSection guests', () => {
  it('lists a going guest with their host and days', () => {
    const wrapper = mountSection([
      mkAttendance(),
      mkGuestAttendance({ days: ['2026-07-02', '2026-07-03'] }),
    ])

    const row = wrapper.find('[data-testid="attendance-guest-row"]')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('Emma')
    expect(row.text()).toContain('guest of Alice')
  })

  it('removes a guest via their menu — a decline, not a delete', async () => {
    const wrapper = mountSection([mkAttendance(), mkGuestAttendance()])

    // The remove action lives in the guest's dropdown, not a separate button.
    expect(wrapper.find('[data-testid="guest-remove"]').exists()).toBe(false)
    await wrapper.find('[data-testid="rsvp-other-menu"]').trigger('click')
    await wrapper.vm.$nextTick()
    const item = wrapper
      .findAll('[role="menuitem"]')
      .find((b) => b.text() === 'Remove from event')
    expect(item, 'menu item "Remove from event" should exist').toBeDefined()
    await item!.trigger('click')

    expect(removeGuestSpy).toHaveBeenCalledWith('event-1', 'att-guest')
  })

  it('blocks declining yourself while your guests are going', async () => {
    const wrapper = mountSection([mkAttendance(), mkGuestAttendance()])

    await wrapper.find('[data-testid="rsvp-decline"]').trigger('click')

    expect(submitMemberAttendanceSpy).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('You have guests going on this event')
  })

  it('does not block declining when your guests are merely pending', async () => {
    const wrapper = mountSection([
      mkAttendance(),
      mkGuestAttendance({ status: 'pending' }),
    ])

    await wrapper.find('[data-testid="rsvp-decline"]').trigger('click')

    expect(submitMemberAttendanceSpy).toHaveBeenCalledWith(
      'event-1',
      'declined',
      { onBehalfOfUserId: undefined }
    )
  })

  it('creates a new named guest from the add-guest modal, hosted by the actor by default', async () => {
    const wrapper = mountSection([mkAttendance()])

    await wrapper.find('[data-testid="rsvp-add-guest"]').trigger('click')
    await wrapper.find('[data-testid="guest-name-input"]').setValue('Milo')
    await wrapper.find('[data-testid="guest-save"]').trigger('click')

    expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith('event-1', 'ws-1', {
      name: 'Milo',
      days: null,
      hostUserId: 'user-alice',
    })
  })

  it('creates a guest for another member via the host picker', async () => {
    const workspace = mkWorkspace([
      { userId: 'user-alice', name: 'Alice' },
      { userId: 'user-bob', name: 'Bob' },
    ])
    const wrapper = mountSection([mkAttendance()], workspace)

    await wrapper.find('[data-testid="rsvp-add-guest"]').trigger('click')
    await wrapper.find('[data-testid="guest-name-input"]').setValue('Milo')
    await wrapper.find('[data-testid="guest-host-select"]').setValue('user-bob')
    await wrapper.find('[data-testid="guest-save"]').trigger('click')

    expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith('event-1', 'ws-1', {
      name: 'Milo',
      days: null,
      hostUserId: 'user-bob',
    })
  })

  it("moves an existing guest to another host from the guest's edit modal", async () => {
    const workspace = mkWorkspace([
      { userId: 'user-alice', name: 'Alice' },
      { userId: 'user-bob', name: 'Bob' },
    ])
    const wrapper = mountSection(
      [mkAttendance(), mkGuestAttendance()],
      workspace
    )

    await wrapper.find('[data-testid="rsvp-other-menu"]').trigger('click')
    await wrapper.vm.$nextTick()
    const item = wrapper
      .findAll('[role="menuitem"]')
      .find((b) => b.text() === 'Choose days')
    expect(item, 'menu item "Choose days" should exist').toBeDefined()
    await item!.trigger('click')

    const select = wrapper.find('[data-testid="guest-host-select"]')
    expect((select.element as HTMLSelectElement).value).toBe('user-alice')
    await select.setValue('user-bob')
    await wrapper.find('[data-testid="guest-save"]').trigger('click')

    expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith('event-1', 'ws-1', {
      guestId: 'guest-emma',
      days: null,
      hostUserId: 'user-bob',
      seen: mkGuestAttendance(),
    })
  })

  it('disables declined members as hosts and makes a declined actor pick one', async () => {
    const workspace = mkWorkspace([
      { userId: 'user-alice', name: 'Alice' },
      { userId: 'user-bob', name: 'Bob' },
    ])
    const wrapper = mountSection(
      [mkAttendance({ status: 'declined' })],
      workspace
    )

    await wrapper.find('[data-testid="rsvp-add-guest"]').trigger('click')
    await wrapper.find('[data-testid="guest-name-input"]').setValue('Milo')

    // The declined actor is no valid default — nothing preselected, their
    // option disabled, and saving blocked until an attending host is picked.
    const select = wrapper.find('[data-testid="guest-host-select"]')
    expect((select.element as HTMLSelectElement).value).toBe('')
    expect(
      select.find('option[value="user-alice"]').attributes('disabled')
    ).toBeDefined()

    await wrapper.find('[data-testid="guest-save"]').trigger('click')
    expect(upsertGuestAttendanceSpy).not.toHaveBeenCalled()

    await select.setValue('user-bob')
    await wrapper.find('[data-testid="guest-save"]').trigger('click')
    expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith('event-1', 'ws-1', {
      name: 'Milo',
      days: null,
      hostUserId: 'user-bob',
    })
  })

  it('offers adding a guest before the actor has answered themselves', async () => {
    const wrapper = mountSection([])

    const button = wrapper.find('[data-testid="rsvp-add-guest"]')
    expect(button.exists()).toBe(true)

    await button.trigger('click')
    await wrapper.find('[data-testid="guest-name-input"]').setValue('Milo')
    await wrapper.find('[data-testid="guest-save"]').trigger('click')

    expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith('event-1', 'ws-1', {
      name: 'Milo',
      days: null,
      hostUserId: 'user-alice',
    })
  })

  it('lists a pending guest under No Response so their host can re-confirm', () => {
    const wrapper = mountSection([
      mkAttendance(),
      mkGuestAttendance({ status: 'pending' }),
    ])

    expect(wrapper.find('[data-testid="attendance-guest-row"]').exists()).toBe(
      false
    )
    expect(wrapper.text()).toContain('No Response (1)')
    const row = wrapper.find('[data-testid="pending-guest-row"]')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('Emma')
    expect(row.text()).toContain('guest of Alice')
  })

  it("re-confirms a pending guest's days from the No Response row", async () => {
    const wrapper = mountSection([
      mkAttendance(),
      mkGuestAttendance({ status: 'pending' }),
    ])

    await wrapper.find('[data-testid="rsvp-other-menu"]').trigger('click')
    await wrapper.vm.$nextTick()
    const item = wrapper
      .findAll('[role="menuitem"]')
      .find((b) => b.text() === 'Choose days')
    expect(item, 'menu item "Choose days" should exist').toBeDefined()
    await item!.trigger('click')
    await wrapper.find('[data-testid="guest-save"]').trigger('click')

    // A pending row has no days, so the picker presets the whole event,
    // which saves as the canonical null.
    expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith('event-1', 'ws-1', {
      guestId: 'guest-emma',
      days: null,
      hostUserId: 'user-alice',
      seen: mkGuestAttendance({ status: 'pending' }),
    })
  })

  it("remembers a guest as the modal shows them when they're changed meanwhile", async () => {
    const wrapper = mountSection([mkAttendance(), mkGuestAttendance()])
    await wrapper.find('[data-testid="rsvp-other-menu"]').trigger('click')
    await wrapper
      .findAll('[role="menuitem"]')
      .find((b) => b.text() === 'Choose days')!
      .trigger('click')

    await wrapper.setProps({
      event: mkEvent([
        mkAttendance(),
        mkGuestAttendance({ hostUserId: 'user-bob' }),
      ]),
    })
    await wrapper.find('[data-testid="guest-save"]').trigger('click')

    expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith(
      'event-1',
      'ws-1',
      expect.objectContaining({
        hostUserId: 'user-alice',
        seen: mkGuestAttendance(),
      })
    )
  })

  it("closes the windows for choosing days when the event's dates change", async () => {
    const attendances = [mkAttendance(), mkGuestAttendance()]
    const wrapper = mountSection(attendances)
    await wrapper.find('[data-testid="rsvp-other-menu"]').trigger('click')
    await wrapper
      .findAll('[role="menuitem"]')
      .find((b) => b.text() === 'Choose days')!
      .trigger('click')
    expect(wrapper.find('[data-testid="guest-save"]').exists()).toBe(true)

    await wrapper.setProps({
      event: { ...mkEvent(attendances), endDate: '2030-01-01' },
    })

    expect(wrapper.find('[data-testid="guest-save"]').exists()).toBe(false)
  })

  async function openDaysFor(wrapper: VueWrapper, menu: string) {
    await wrapper.get(menu).trigger('click')
    await wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.text() === 'Choose days')!
      .trigger('click')
  }

  it.each([
    ['declined', 'declined', false],
    ['had their answer cleared', 'pending', true],
  ] as const)(
    'follows a guest who %s while their days are open',
    async (_what, status, open) => {
      const wrapper = mountSection([mkAttendance(), mkGuestAttendance()])
      await openDaysFor(wrapper, '[data-testid="rsvp-other-menu"]')

      await wrapper.setProps({
        event: mkEvent([mkAttendance(), mkGuestAttendance({ status })]),
      })

      expect(wrapper.find('[data-testid="guest-save"]').exists()).toBe(open)
      if (open) {
        expect(showInfoSpy).not.toHaveBeenCalled()
      } else {
        expect(showInfoSpy).toHaveBeenCalledExactlyOnceWith(
          'Emma is no longer attending.'
        )
      }
    }
  )

  it('closes the days of a member who declined meanwhile', async () => {
    const bob = (status: 'going' | 'declined') =>
      mkAttendance({
        id: 'att-bob',
        userId: 'user-bob',
        status,
        attendee: {
          ...mkAttendance().attendee,
          name: 'Bob',
          billingUserId: 'user-bob',
          member: mkMember({
            id: 'member-bob',
            userId: 'user-bob',
            name: 'Bob',
          }),
        },
      })
    const wrapper = mountSection([mkAttendance(), bob('going')])
    await openDaysFor(wrapper, '[data-testid="rsvp-other-menu"]')
    expect(wrapper.text()).toContain('Tap the days')

    await wrapper.setProps({
      event: mkEvent([mkAttendance(), bob('declined')]),
    })

    expect(wrapper.text()).not.toContain('Tap the days')
    expect(showInfoSpy).toHaveBeenCalledExactlyOnceWith(
      'Bob is no longer attending.'
    )
  })

  describe('adding a guest', () => {
    const emma = mkGuestAttendance().attendee.guest!

    async function openForm(attendances = [mkAttendance()]) {
      const wrapper = mountSection(attendances)
      await wrapper.get('[data-testid="rsvp-add-guest"]').trigger('click')
      return wrapper
    }

    async function pickEmma(wrapper: VueWrapper) {
      await wrapper
        .get('[data-testid="guest-picker-existing"] button')
        .trigger('click')
    }

    const addedByBob = () =>
      mkEvent([mkAttendance(), mkGuestAttendance({ hostUserId: 'user-bob' })])
    const notice = (wrapper: VueWrapper) =>
      wrapper.get('[data-testid="guest-notice"]').text()
    const save = (wrapper: VueWrapper) =>
      wrapper.get('[data-testid="guest-save"]').trigger('click')

    it('lets go of a picked guest someone else added meanwhile', async () => {
      mockGuests = [emma]
      const wrapper = await openForm()
      await pickEmma(wrapper)

      await wrapper.setProps({ event: addedByBob() })
      await save(wrapper)

      expect(upsertGuestAttendanceSpy).not.toHaveBeenCalled()
      expect(notice(wrapper)).toBe('Emma is already on this event.')
    })

    it('lets go of a picked guest someone else added during a refused save', async () => {
      mockGuests = [emma]
      const wrapper = await openForm()
      await pickEmma(wrapper)
      upsertGuestAttendanceSpy.mockImplementationOnce(async () => {
        await wrapper.setProps({ event: addedByBob() })
        throw new Error('Refused')
      })

      await save(wrapper)
      await flushPromises()

      expect(notice(wrapper)).toBe('Emma is already on this event.')
    })

    it('lets go of a picked guest who was deleted meanwhile', async () => {
      mockGuests = [emma]
      const wrapper = await openForm()
      await pickEmma(wrapper)

      mockGuests = []
      await wrapper.setProps({ event: mkEvent([mkAttendance()]) })

      expect(notice(wrapper)).toBe('Emma was removed from your guests.')
      expect(wrapper.find('[data-testid="guest-name-input"]').exists()).toBe(
        true
      )
    })

    it('asks for another host when the chosen one declined meanwhile', async () => {
      const wrapper = await openForm()
      await wrapper.get('[data-testid="guest-name-input"]').setValue('Milo')

      await wrapper.setProps({
        event: {
          ...mkEvent([mkAttendance({ status: 'declined' })]),
          workspace: mkWorkspace([{ userId: 'user-alice', name: 'Alice' }]),
        },
      })
      await save(wrapper)

      expect(upsertGuestAttendanceSpy).not.toHaveBeenCalled()
      expect(notice(wrapper)).toBe(
        'You are no longer attending, so choose another host.'
      )
    })

    it('explains each changed field until you change it yourself', async () => {
      mockGuests = [emma]
      const wrapper = await openForm()
      await pickEmma(wrapper)
      wrapper.getComponent(CalendarMonth).vm.$emit('select', '2026-07-02')
      const event = {
        ...mkEvent([
          mkAttendance({ status: 'declined' }),
          mkGuestAttendance({ hostUserId: 'user-bob' }),
        ]),
        workspace: mkWorkspace([
          { userId: 'user-alice', name: 'Alice' },
          { userId: 'user-bob', name: 'Bob' },
        ]),
      }
      await wrapper.setProps({ event })
      await wrapper.setProps({ event: { ...event, endDate: '2026-07-05' } })

      const guest = 'Emma is already on this event.'
      const host = 'You are no longer attending, so choose another host.'
      const days = "The event's dates changed, so check the days."
      expect(notice(wrapper)).toBe(`${guest} ${host} ${days}`)

      await wrapper.get('[data-testid="guest-name-input"]').setValue('Milo')
      expect(notice(wrapper)).toBe(`${host} ${days}`)

      await wrapper
        .get('[data-testid="guest-host-select"]')
        .setValue('user-bob')
      expect(notice(wrapper)).toBe(days)

      wrapper.getComponent(CalendarMonth).vm.$emit('select', '2026-07-02')
      await flushPromises()
      expect(wrapper.find('[data-testid="guest-notice"]').exists()).toBe(false)
    })

    it('adds a guest once when saved twice', async () => {
      const wrapper = await openForm()
      await wrapper.get('[data-testid="guest-name-input"]').setValue('Milo')
      upsertGuestAttendanceSpy.mockReturnValue(new Promise(() => {}))

      await save(wrapper)
      await save(wrapper)

      expect(upsertGuestAttendanceSpy).toHaveBeenCalledOnce()
    })

    it('stays open when the save of an earlier form finishes', async () => {
      const wrapper = await openForm()
      await wrapper.get('[data-testid="guest-name-input"]').setValue('Milo')
      let finish = () => {}
      upsertGuestAttendanceSpy.mockReturnValueOnce(
        new Promise<void>((resolve) => (finish = resolve))
      )
      await save(wrapper)

      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Cancel')!
        .trigger('click')
      await wrapper.get('[data-testid="rsvp-add-guest"]').trigger('click')
      await wrapper.get('[data-testid="guest-name-input"]').setValue('Nora')
      finish()
      await flushPromises()

      expect(wrapper.find('[data-testid="guest-save"]').exists()).toBe(true)
    })

    it('keeps showing the month you were looking at when it still counts', async () => {
      const event = mkEvent([mkAttendance()])
      const wrapper = await openForm()
      await wrapper.setProps({ event: { ...event, endDate: '2026-09-07' } })
      await wrapper.get('[label="Next month"]').trigger('click')
      const month = () =>
        wrapper.getComponent(CalendarMonth).attributes('month')
      expect(month()).toBe('7')

      await wrapper.setProps({ event: { ...event, endDate: '2026-09-08' } })
      expect(month()).toBe('7')

      await wrapper.setProps({ event: { ...event, endDate: '2026-07-08' } })
      expect(month()).toBe('6')
    })

    it('says nothing about a picked guest being saved', async () => {
      mockGuests = [emma]
      const wrapper = await openForm()
      await pickEmma(wrapper)
      upsertGuestAttendanceSpy.mockImplementationOnce(() =>
        wrapper.setProps({
          event: mkEvent([mkAttendance(), mkGuestAttendance()]),
        })
      )

      await wrapper.get('[data-testid="guest-save"]').trigger('click')
      await flushPromises()

      expect(showInfoSpy).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="guest-save"]').exists()).toBe(false)
    })

    // The event is on 1-7 July
    it.each([
      ['the whole event', [], '2026-07-03', '2026-07-10', null],
      [
        'those that are left',
        ['2026-07-01'],
        '2026-07-02',
        '2026-07-08',
        [
          '2026-07-02',
          '2026-07-03',
          '2026-07-04',
          '2026-07-05',
          '2026-07-06',
          '2026-07-07',
        ],
      ],
      [
        'the whole event when none is',
        ['2026-07-01'],
        '2026-08-01',
        '2026-08-04',
        null,
      ],
    ] as const)(
      'keeps the name and %s when the dates change',
      async (_what, removed, startDate, endDate, days) => {
        const wrapper = await openForm()
        await wrapper.get('[data-testid="guest-name-input"]').setValue('Milo')
        for (const day of removed) {
          wrapper.getComponent(CalendarMonth).vm.$emit('select', day)
        }
        await flushPromises()

        await wrapper.setProps({
          event: { ...mkEvent([mkAttendance()]), startDate, endDate },
        })
        await wrapper.get('[data-testid="guest-save"]').trigger('click')

        expect(upsertGuestAttendanceSpy).toHaveBeenCalledWith(
          'event-1',
          'ws-1',
          { name: 'Milo', days, hostUserId: 'user-alice' }
        )
      }
    )
  })

  it('offers existing non-placeholder guests in the picker', async () => {
    mockGuests = [
      {
        ...BASE,
        id: 'guest-nora',
        objectType: 'guest',
        workspaceId: 'ws-1',
        name: 'Nora',
        placeholder: false,
        createdByUserId: null,
      },
      {
        ...BASE,
        id: 'guest-ph',
        objectType: 'guest',
        workspaceId: 'ws-1',
        name: 'Guest 1 (Alice)',
        placeholder: true,
        createdByUserId: null,
      },
    ]
    const wrapper = mountSection([mkAttendance()])

    await wrapper.find('[data-testid="rsvp-add-guest"]').trigger('click')

    const picker = wrapper.find('[data-testid="guest-picker-existing"]')
    expect(picker.text()).toContain('Nora')
    expect(picker.text()).not.toContain('Guest 1 (Alice)')
  })
})

describe('RsvpSection renaming a guest', () => {
  const guest = mkGuestAttendance().attendee.guest!

  function showing(shown: PoolGuest): HydratedEvent {
    const attendance = mkGuestAttendance()
    return mkEvent([
      {
        ...attendance,
        attendee: { ...attendance.attendee, name: shown.name, guest: shown },
      },
    ])
  }

  async function openRename(opened: PoolGuest) {
    const wrapper = mountSection(showing(opened).attendances)
    await wrapper.get('[data-testid="rsvp-other-menu"]').trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Rename guest')!
      .trigger('click')
    return wrapper
  }

  function input(wrapper: VueWrapper) {
    return wrapper.get<HTMLInputElement>('[data-testid="guest-rename-input"]')
  }

  async function save(wrapper: VueWrapper) {
    await wrapper.get('[data-testid="guest-rename-save"]').trigger('click')
    await flushPromises()
  }

  it('[SYNC-G-408] says which name its user saw', async () => {
    const wrapper = await openRename(guest)
    await input(wrapper).setValue('Emily')

    await wrapper.setProps({ event: showing({ ...guest, name: 'Theirs' }) })
    expect(input(wrapper).element.value).toBe('Emily')
    await save(wrapper)

    expect(renameGuestSpy).toHaveBeenCalledExactlyOnceWith(
      'ws-1',
      'guest-emma',
      'Emily',
      { name: 'Emma', placeholder: false }
    )
  })

  it('shows and leaves a name someone else gave them', async () => {
    const wrapper = await openRename(guest)

    await wrapper.setProps({ event: showing({ ...guest, name: 'Theirs' }) })
    expect(input(wrapper).element.value).toBe('Theirs')
    await save(wrapper)

    expect(renameGuestSpy).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="guest-rename-input"]').exists()).toBe(
      false
    )
  })

  it("keeps a placeholder's name as a real guest's", async () => {
    const wrapper = await openRename({ ...guest, placeholder: true })

    await save(wrapper)

    expect(renameGuestSpy).toHaveBeenCalledOnce()
  })

  it('leaves a placeholder someone else named meanwhile', async () => {
    const wrapper = await openRename({ ...guest, placeholder: true })

    await wrapper.setProps({ event: showing({ ...guest, name: 'Theirs' }) })
    await save(wrapper)

    expect(renameGuestSpy).not.toHaveBeenCalled()
  })

  it('stays open with the name when it is refused', async () => {
    renameGuestSpy.mockRejectedValueOnce(new Error('Refused'))
    const wrapper = await openRename(guest)
    await input(wrapper).setValue('Emily')

    await save(wrapper)

    expect(input(wrapper).element.value).toBe('Emily')
    expect(wrapper.text()).toContain("Couldn't save")
  })

  it('saves the name when the guest was added to the event again', async () => {
    const wrapper = await openRename(guest)
    await input(wrapper).setValue('Emily')
    const again = showing(guest)
    again.attendances[0]!.id = 'att-again'

    await wrapper.setProps({ event: again })
    await save(wrapper)

    expect(renameGuestSpy).toHaveBeenCalledOnce()
  })

  it('closes and says so when the guest is taken off the event', async () => {
    const wrapper = await openRename({ ...guest, name: 'Em' })
    await wrapper.setProps({ event: showing(guest) })
    await input(wrapper).setValue('Emily')

    await wrapper.setProps({ event: mkEvent([]) })

    expect(wrapper.find('[data-testid="guest-rename-input"]').exists()).toBe(
      false
    )
    expect(showInfoSpy).toHaveBeenCalledExactlyOnceWith(
      'Emma is no longer attending.'
    )
  })
})

describe('RsvpSection pending rows', () => {
  it('lists a pending member under No Response', () => {
    const workspace = {
      ...BASE,
      id: 'ws-1',
      objectType: 'workspace' as const,
      name: 'Test',
      timezone: 'Europe/Amsterdam',
      features: ['events', 'tasks'] as WorkspaceArea[],
      memberIds: ['member-bob'],
      members: [
        {
          ...BASE,
          id: 'member-bob',
          objectType: 'member' as const,
          userId: 'user-bob',
          email: 'bob@example.com',
          name: 'Bob',
          role: 'member' as const,
        },
      ],
    }
    const pending = mkAttendance({
      id: 'att-bob',
      userId: 'user-bob',
      status: 'pending',
      attendee: {
        name: 'Bob',
        isGuest: false,
        billingUserId: 'user-bob',
        member: mkMember(),
        guest: undefined,
        hostMember: undefined,
      },
    })

    const wrapper = mountSection([pending], workspace)

    expect(wrapper.text()).toContain('No Response (1)')
    expect(wrapper.text()).not.toContain('Attending (')
  })
})
