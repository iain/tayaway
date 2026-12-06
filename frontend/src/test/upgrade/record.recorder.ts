// Records what an older build of the app leaves on a device: a user who
// made edits offline, then updated. Not run by any suite here: `mise run
// '//frontend:record-fixture' <git ref>` copies it, with ../sim/storage.ts,
// into a checkout of the older build, runs it there with that build's own
// stores, and writes frontend/src/test/upgrade/fixtures/<name>.json.
// upgrade.sim.ts then starts the current build from it (SYNC-G-807).
//
// It uses only store functions every build since protocol 2 has. When a
// later build drops one, record from that build with what it still has.
import 'fake-indexeddb/auto'
import { writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { dumpIndexedDb } from '../sim/storage'

// Fixed ids the replay maps onto a world it builds on the server
const USER = '0b7c6a52-0000-4000-8000-000000000001'
const WORKSPACE = '0b7c6a52-0000-4000-8000-000000000002'
const MEMBER = '0b7c6a52-0000-4000-8000-000000000003'
const LIST = '0b7c6a52-0000-4000-8000-000000000004'
const OLD_LIST = '0b7c6a52-0000-4000-8000-000000000005'
const ITEM = '0b7c6a52-0000-4000-8000-000000000006'
const EVENT = '0b7c6a52-0000-4000-8000-000000000007'
const POLL = '0b7c6a52-0000-4000-8000-000000000008'
const RANGE = '0b7c6a52-0000-4000-8000-000000000009'
const VOTE = '0b7c6a52-0000-4000-8000-00000000000a'
const ROSTER = '0b7c6a52-0000-4000-8000-00000000000b'
const CHORE = '0b7c6a52-0000-4000-8000-00000000000c'

const NOW = '2026-11-01T10:00:00.000Z'

// The store calls the session makes. Some have an outcome the server
// decides (autofill, a settlement, a revert) or land outside the workspace
// the replay reads (an invite): those are checked only by the replay's
// general checks, nothing refused and the client ending as the server
// does.
const STORE_CALLS = 34

// What the server holds before the edits, as this build's pool saw it
const WORLD = [
  {
    id: WORKSPACE,
    objectType: 'workspace',
    name: 'Personal',
    timezone: 'Europe/Amsterdam',
    memberIds: [MEMBER],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: MEMBER,
    objectType: 'member',
    workspaceId: WORKSPACE,
    userId: USER,
    name: 'Sim User',
    role: 'owner',
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: LIST,
    objectType: 'taskList',
    workspaceId: WORKSPACE,
    userId: USER,
    name: 'Todo',
    position: 1,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: OLD_LIST,
    objectType: 'taskList',
    workspaceId: WORKSPACE,
    userId: USER,
    name: 'Old list',
    position: 2,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: ITEM,
    objectType: 'taskItem',
    taskListId: LIST,
    userId: USER,
    content: 'Rope',
    completedAt: null,
    position: 1,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: EVENT,
    objectType: 'event',
    workspaceId: WORKSPACE,
    userId: USER,
    name: 'Weekend',
    description: 'Bring snacks',
    startDate: '2027-06-04',
    endDate: '2027-06-06',
    locationName: null,
    latitude: null,
    longitude: null,
    timezone: 'Europe/Amsterdam',
    createdAt: NOW,
    updatedAt: NOW,
  },
  // Protocol 2 builds show a new poll only once the server answers, so
  // the poll edits go to one the server already holds
  {
    id: POLL,
    objectType: 'datePoll',
    eventId: EVENT,
    deadline: '2027-05-01T00:00:00.000Z',
    selectedDateRangeId: null,
    closedAt: null,
    status: 'open',
    dateRangeIds: [RANGE],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: RANGE,
    objectType: 'dateRange',
    datePollId: POLL,
    startDate: '2027-06-11',
    endDate: '2027-06-13',
    updatedAt: NOW,
  },
  // A delete of something created offline cancels its unsent create, so
  // the delete routes go to things the server already holds
  {
    id: VOTE,
    objectType: 'vote',
    dateRangeId: RANGE,
    userId: USER,
    response: 'no',
    comment: null,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: ROSTER,
    objectType: 'choreRoster',
    eventId: EVENT,
    userId: USER,
    choreIds: [CHORE],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: CHORE,
    objectType: 'chore',
    choreRosterId: ROSTER,
    name: 'Cooking',
    peoplePerDay: 1,
    position: 1,
    time: null,
    assignmentIds: [],
    createdAt: NOW,
    updatedAt: NOW,
  },
]

// What an edit must leave on the server once replayed
type Effect =
  | { objectType: string; id: string; fields: Record<string, unknown> }
  | { objectType: string; id: string; gone: true }

it('records an offline session', async () => {
  const fixtureOut = process.env.FIXTURE_OUT
  expect(fixtureOut).toBeDefined()

  // Offline: every request fails as a lost network does
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'))
  // A person's taps are milliseconds apart at least; this session's come
  // faster. Rows without seq replay by createdAt alone, so every reading
  // of the clock moves it on, as a person's pace would
  const realNow = Date.now.bind(Date)
  let lastNow = 0
  Date.now = () => {
    lastNow = Math.max(realNow(), lastNow + 1)
    return lastNow
  }
  // Signed in a moment ago, so the cached user is fresh
  localStorage.setItem(
    'tayaway_auth_user',
    JSON.stringify({
      user: {
        id: USER,
        email: 'sim@example.com',
        name: 'Sim User',
        phoneNumber: null,
        birthday: null,
        locationName: null,
        latitude: null,
        longitude: null,
        iban: null,
        ibanHolderName: null,
        timezone: null,
      },
      cachedAt: Date.now(),
    })
  )
  localStorage.setItem('tayaway_last_user_id', USER)
  localStorage.setItem('current_workspace_id', WORKSPACE)

  setActivePinia(createPinia())
  const { useAuthStore } = await import('@/stores/auth')
  const { useObjectPoolStore } = await import('@/stores/objectPool')
  const { useWorkspaceStore } = await import('@/stores/workspace')
  const { useCommandQueueStore } = await import('@/stores/commandQueue')
  const { useTaskListsStore } = await import('@/stores/taskLists')
  const { useTaskItemsStore } = await import('@/stores/taskItems')
  const { useEventsStore } = await import('@/stores/events')
  const { useAttendancesStore } = await import('@/stores/attendances')
  const { useGuestsStore } = await import('@/stores/guests')
  const { useDatePollsStore } = await import('@/stores/datePolls')
  const { useVotesStore } = await import('@/stores/votes')
  const { useChoreRostersStore } = await import('@/stores/choreRosters')
  const { useExpensesStore } = await import('@/stores/expenses')
  const { useSettlementsStore } = await import('@/stores/settlements')
  const { useMembersStore } = await import('@/stores/members')
  const { poolPersistence } = await import('@/api/poolPersistence')
  const { Scope } = await import('@/api/scope')

  await useAuthStore().initialize()
  poolPersistence.startPersisting()
  await useCommandQueueStore().initialize()
  const pool = useObjectPoolStore()
  // @ts-expect-error The world is written as the server sends it
  pool.importObjects(WORLD, { scope: Scope.workspace(WORKSPACE) })
  useWorkspaceStore().currentWorkspaceId = WORKSPACE

  const lists = useTaskListsStore()
  const items = useTaskItemsStore()
  const events = useEventsStore()
  const effects: Effect[] = []

  const { listId } = await lists.createTaskList('Groceries')
  effects.push({
    objectType: 'taskList',
    id: listId,
    fields: { name: 'Groceries' },
  })

  await lists.updateTaskList(LIST, 'Packing')
  effects.push({
    objectType: 'taskList',
    id: LIST,
    fields: { name: 'Packing' },
  })

  const { itemId } = await items.addItem(LIST, 'Tent')
  effects.push({
    objectType: 'taskItem',
    id: itemId,
    fields: { content: 'Tent', taskListId: LIST },
  })

  await items.deleteItem(LIST, ITEM)
  effects.push({ objectType: 'taskItem', id: ITEM, gone: true })

  // Protocol 2 sent every field and left out an emptied description
  await events.updateEvent(EVENT, {
    name: 'Long weekend',
    description: undefined,
    startDate: '2027-06-04',
    endDate: '2027-06-07',
  })
  effects.push({
    objectType: 'event',
    id: EVENT,
    fields: { name: 'Long weekend', description: null, endDate: '2027-06-07' },
  })

  await lists.deleteTaskList(OLD_LIST)
  effects.push({ objectType: 'taskList', id: OLD_LIST, gone: true })

  const { eventId } = await events.createEvent({
    name: 'Picnic',
    startDate: '2027-07-01',
    endDate: '2027-07-01',
  })
  effects.push({ objectType: 'event', id: eventId, fields: { name: 'Picnic' } })

  // Every other queued route a client can reach offline, on a trip made
  // offline too: its commands carry the ids the app made, so they replay in
  // order without the server holding anything first. Left out: routes
  // that need ids only the server makes (settlement transfers, invites
  // once sent) or a second member (roles), and creating a workspace,
  // which the queue files under the wrong scope (bugs-to-verify.md #13).
  const attendances = useAttendancesStore()
  const guests = useGuestsStore()
  const polls = useDatePollsStore()
  const votes = useVotesStore()
  const chores = useChoreRostersStore()
  const expenses = useExpensesStore()
  const settlements = useSettlementsStore()
  const members = useMembersStore()

  type PoolType = Parameters<typeof pool.getAll>[0]
  const idsOf = (type: PoolType) =>
    new Set(pool.getAll(type).map((object) => object.id))
  // The one object of a type that wasn't there before
  const createdSince = (type: PoolType, before: Set<string>): string => {
    const created = pool.getAll(type).filter((object) => !before.has(object.id))
    expect(created, `one new ${type}`).toHaveLength(1)
    return created[0]!.id
  }

  const { eventId: trip } = await events.createEvent({
    name: 'Trip',
    startDate: '2027-08-01',
    endDate: '2027-08-03',
  })
  effects.push({ objectType: 'event', id: trip, fields: { name: 'Trip' } })

  const { attendanceId: going } = await attendances.submitMemberAttendance(
    trip,
    'going'
  )
  effects.push({
    objectType: 'attendance',
    id: going,
    fields: { status: 'going', userId: USER },
  })

  const guestsBefore = idsOf('guest')
  const { attendanceId: guestRow } = await attendances.upsertGuestAttendance(
    trip,
    WORKSPACE,
    { name: 'Robin' }
  )
  const robin = createdSince('guest', guestsBefore)
  await guests.renameGuest(WORKSPACE, robin, 'Robin B')
  effects.push({ objectType: 'guest', id: robin, fields: { name: 'Robin B' } })
  await attendances.removeGuest(trip, guestRow)
  effects.push({
    objectType: 'attendance',
    id: guestRow,
    fields: { status: 'declined' },
  })

  // The server makes a poll's id, so this one is only queued
  await polls.createPoll(trip, '2027-07-01T00:00:00.000Z')
  // The range that wins has the dates the event was given above: closing
  // the poll sets them
  const rangesBefore = idsOf('dateRange')
  await polls.addDateRange(EVENT, '2027-06-04', '2027-06-07')
  const winner = createdSince('dateRange', rangesBefore)
  effects.push({
    objectType: 'dateRange',
    id: winner,
    fields: { startDate: '2027-06-04', endDate: '2027-06-07' },
  })
  await votes.deleteVote(EVENT, VOTE)
  effects.push({ objectType: 'vote', id: VOTE, gone: true })
  await polls.removeDateRange(EVENT, RANGE)
  effects.push({ objectType: 'dateRange', id: RANGE, gone: true })
  const { voteId: yes } = await votes.submitVote(EVENT, winner, 'yes')
  effects.push({ objectType: 'vote', id: yes, fields: { response: 'yes' } })
  await polls.closePoll(EVENT, winner)
  effects.push({
    objectType: 'datePoll',
    id: POLL,
    fields: { status: 'resolved', selectedDateRangeId: winner },
  })

  const { rosterId } = await chores.createRoster(trip)
  const { choreId: dishes } = await chores.addChore(rosterId, 'Dishes', 1)
  await chores.updateChore(rosterId, dishes, { name: 'Dishes after dinner' })
  effects.push({
    objectType: 'chore',
    id: dishes,
    fields: { name: 'Dishes after dinner', choreRosterId: rosterId },
  })
  await chores.deleteChore(ROSTER, CHORE)
  effects.push({ objectType: 'chore', id: CHORE, gone: true })
  const assignmentsBefore = idsOf('choreAssignment')
  await chores.createAssignment(
    rosterId,
    dishes,
    { attendanceId: going, userId: USER },
    '2027-08-01'
  )
  const assignment = createdSince('choreAssignment', assignmentsBefore)
  await chores.updateAssignment(rosterId, assignment, {
    note: 'Bring soap',
    pinned: true,
  })
  effects.push({
    objectType: 'choreAssignment',
    id: assignment,
    fields: { note: 'Bring soap', pinned: true },
  })
  await chores.autofill(rosterId)
  await chores.reassignStale(rosterId)
  await chores.clearUnpinned(rosterId)
  await chores.deleteRoster(ROSTER)
  effects.push({ objectType: 'choreRoster', id: ROSTER, gone: true })

  const expensesBefore = idsOf('expense')
  await expenses.createExpense(
    trip,
    'Groceries',
    4200,
    '2027-08-01',
    '2027-08-01',
    [{ userId: USER, factor: 1 }]
  )
  const groceries = createdSince('expense', expensesBefore)
  await expenses.updateExpense(groceries, { amount: 5000 })
  effects.push({
    objectType: 'expense',
    id: groceries,
    fields: { amount: 5000 },
  })
  const beforeFuel = idsOf('expense')
  await expenses.createExpense(trip, 'Fuel', 3000, '2027-08-02', '2027-08-02')
  const fuel = createdSince('expense', beforeFuel)
  // Only a settled expense can be reverted
  await settlements.createSettlement(trip)
  await expenses.revertExpense(fuel)

  await members.createInvite('friend@example.com', 'Friend')

  // Let the cache's write-behind finish, as a user leaving the app idle does
  await new Promise((resolve) => setTimeout(resolve, 2_000))

  // Every store call above stored one command, and none was dropped
  const { getPendingCommands } = await import('@/api/commandDb')
  expect(await getPendingCommands()).toHaveLength(STORE_CALLS)

  const storage: [string, string][] = []
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i)!
    storage.push([key, localStorage.getItem(key)!])
  }
  const fixture = {
    recordedFrom: process.env.FIXTURE_REF,
    ids: { user: USER, workspace: WORKSPACE, member: MEMBER },
    world: WORLD,
    effects,
    indexedDb: await dumpIndexedDb(indexedDB),
    localStorage: storage,
    requests: await flushOnline(useCommandQueueStore()),
  }
  writeFileSync(fixtureOut!, `${JSON.stringify(fixture, null, 2)}\n`)
})

// A request as the build sent it, for the replay to send to the current
// server unchanged (SYNC-G-802)
type SentRequest = {
  method: string
  path: string
  headers: Record<string, string>
  body: string | null
}

// Back online without updating: the build sends its queue as it would to
// the server, each request answered as applied
async function flushOnline(queue: {
  processQueue: () => Promise<void>
  pendingCount: number
}): Promise<SentRequest[]> {
  const sent: SentRequest[] = []
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'http://localhost')
    sent.push({
      method: init.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === 'string' ? init.body : null,
    })
    return new Response(JSON.stringify({ objects: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  await queue.processQueue()
  expect(queue.pendingCount).toBe(0)
  return sent.filter((request) => request.method !== 'GET')
}
