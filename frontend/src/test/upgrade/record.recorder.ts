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

const NOW = '2026-11-01T10:00:00.000Z'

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

  expect(useCommandQueueStore().pendingCount).toBe(effects.length)

  // Let the cache's write-behind finish, as a user leaving the app idle does
  await new Promise((resolve) => setTimeout(resolve, 2_000))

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
  }
  writeFileSync(fixtureOut!, `${JSON.stringify(fixture, null, 2)}\n`)
})
