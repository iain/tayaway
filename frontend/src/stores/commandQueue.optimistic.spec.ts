import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { rawApi } from '@/api/client'
import * as commandDb from '@/api/commandDb'
import type { OptimisticRef } from '@/api/commandDb'
import * as activeScope from '@/api/activeScope'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { writeInOrder, writesDone } from '@/api/cacheWrites'
import { Scope } from '@/api/scope'
import { claimStorage } from '@/api/storageOwner'
import { countSessionEnd } from '@/api/signIns'
import { emitSyncApplied, onCursorDropped } from '@/api/syncEvents'
import {
  makeEvent,
  makeTaskItem,
  makeTaskList,
  okResponse,
} from '@/test/factories'
import {
  ChangeNotStoredError,
  CommandQueuedError,
  useCommandQueueStore,
} from './commandQueue'
import {
  offPoolChange,
  onPoolChange,
  useObjectPoolStore,
  type PoolChange,
} from './objectPool'
import { createRef, destroyRef, overlayRef } from './optimisticChanges'
import { useAuthStore } from './auth'
import { useWebSocketStore } from './websocket'
import type { PoolTaskAlert } from '@/types/pool'

const scope = Scope.workspace('ws-1')

const network = vi.hoisted(() => ({ answer: vi.fn() }))
vi.mock('@/api/client', () => ({
  rawApi: {
    post: network.answer,
    put: network.answer,
    patch: network.answer,
    delete: network.answer,
  },
}))
vi.mock('./notifications', () => ({
  useNotificationsStore: () => ({ showError: vi.fn() }),
}))

const refused = { status: 422, message: 'No' }

// One of each kind: a new task, a renamed one, and a deleted list
function changes() {
  const refs: OptimisticRef[] = [
    createRef(makeTaskItem({ id: 'new', content: 'New' }), [scope]),
    overlayRef('event', 'evt-1', { changes: { name: 'Renamed' } }),
    destroyRef('taskList', 'list-gone'),
  ]
  return refs
}

function seen() {
  const pool = useObjectPoolStore()
  return {
    created: pool.get('taskItem', 'new')?.content,
    renamed: pool.get('event', 'evt-1')?.name,
    list: pool.get('taskList', 'list-gone')?.id,
    itemOfList: pool.get('taskItem', 'item-gone')?.id,
  }
}

const before = {
  created: undefined,
  renamed: 'Original',
  list: 'list-gone',
  itemOfList: 'item-gone',
}
const after = {
  created: 'New',
  renamed: 'Renamed',
  list: undefined,
  itemOfList: undefined,
}

describe('what the queue shows of its changes', () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    localStorage.clear()
    network.answer.mockReset()
    setActivePinia(createPinia())
    await commandDb.clearAll()
    useObjectPoolStore().importObjects(
      [
        makeEvent({ name: 'Original' }),
        makeTaskList({ id: 'list-gone' }),
        makeTaskItem({ id: 'item-gone', taskListId: 'list-gone' }),
      ],
      { scope }
    )
  })

  it('[SYNC-G-101] shows a change once it is stored, before it is sent', async () => {
    const queue = useCommandQueueStore()
    const addCommand = commandDb.addCommand
    vi.spyOn(commandDb, 'addCommand').mockImplementation(async (command) => {
      const id = await addCommand(command)
      expect(seen()).toEqual(before)
      return id
    })
    network.answer.mockImplementation(async () => {
      expect(seen()).toEqual(after)
      return okResponse(null)
    })

    await queue.enqueue('POST', '/x', {}, changes())

    expect(rawApi.post).toHaveBeenCalled()
  })

  it('[SYNC-G-402] keeps showing a change that waits', async () => {
    network.answer.mockRejectedValue(new TypeError('Failed to fetch'))

    await expect(
      useCommandQueueStore().enqueue('POST', '/x', {}, changes())
    ).rejects.toThrow(CommandQueuedError)

    expect(seen()).toEqual(after)
    expect(useObjectPoolStore().isTemp('new')).toBe(true)
  })

  it('[SYNC-G-601] undoes a refused change', async () => {
    network.answer.mockRejectedValue(refused)

    await expect(
      useCommandQueueStore().enqueue('POST', '/x', {}, changes())
    ).rejects.toEqual(refused)

    expect(seen()).toEqual(before)
    expect(useObjectPoolStore().hasUnconfirmedWork()).toBe(false)
  })

  it('[SYNC-G-1003] names a refused creation, though it is undone', async () => {
    network.answer.mockRejectedValue(refused)
    const queue = useCommandQueueStore()

    await expect(queue.enqueue('POST', '/x', {}, changes()[0])).rejects.toEqual(
      refused
    )

    expect(queue.rejections[0]!.label).toBe('task item “New”')
  })

  it('[SYNC-G-105] shows nothing of a change that cannot be stored', async () => {
    vi.spyOn(commandDb, 'addCommand').mockRejectedValue(new Error('Disk full'))
    const queue = useCommandQueueStore()

    await expect(queue.enqueue('POST', '/x', {}, changes())).rejects.toThrow(
      ChangeNotStoredError
    )
    await expect(queue.hold('POST', '/x', 1000, {}, changes())).rejects.toThrow(
      'Disk full'
    )

    expect(seen()).toEqual(before)
  })

  it("[SYNC-G-106] doesn't bring an object back for the next user", async () => {
    const pool = useObjectPoolStore()
    network.answer.mockImplementation(async () => {
      pool.$reset()
      countSessionEnd()
      throw refused
    })

    await useCommandQueueStore()
      .enqueue('POST', '/x', {}, changes())
      .catch(() => {})

    expect(pool.get('taskList', 'list-gone')).toBeUndefined()
  })

  it('[SYNC-G-601] still undoes a change when the user signed in again meanwhile', async () => {
    network.answer.mockImplementation(async () => {
      countSessionEnd()
      throw refused
    })

    await useCommandQueueStore()
      .enqueue('POST', '/x', {}, changes())
      .catch(() => {})

    expect(seen()).toEqual(before)
  })

  it('[SYNC-G-101] shows a held change at once, and undoes it when it is taken back', async () => {
    const queue = useCommandQueueStore()

    const id = await queue.hold('POST', '/x', 60_000, {}, changes())
    expect(seen()).toEqual(after)

    expect(await queue.cancelHeld(id)).toBe(true)
    expect(seen()).toEqual(before)
    expect(useObjectPoolStore().hasUnconfirmedWork()).toBe(false)
  })

  it("[SYNC-G-106] doesn't bring an object back when a deletion is taken back after signing out", async () => {
    const pool = useObjectPoolStore()
    const queue = useCommandQueueStore()
    const id = await queue.hold('DELETE', '/x', 60_000, {}, changes()[2])
    pool.$reset()
    countSessionEnd()

    await queue.cancelHeld(id)

    expect(pool.get('taskList', 'list-gone')).toBeUndefined()
  })

  describe('when an object made here is deleted before its creation is answered', () => {
    // This device's clock runs ahead of the server's
    const made = makeTaskItem({
      id: 'new',
      updatedAt: '2026-06-01T00:00:00.000Z',
    })

    async function createAndDelete(): Promise<string> {
      const queue = useCommandQueueStore()
      await queue.hold('POST', '/x', 60_000, {}, createRef(made, [scope]))
      return queue.hold(
        'DELETE',
        '/x',
        60_000,
        undefined,
        destroyRef('taskItem', 'new')
      )
    }

    it("[SYNC-G-303] brings back the server's copy when the deletion is taken back", async () => {
      const deletion = await createAndDelete()
      const confirmed = makeTaskItem({
        id: 'new',
        updatedAt: '2026-02-01T00:00:00.000Z',
        permissions: { edit: { allowed: true } },
      })
      useObjectPoolStore().importObjects([confirmed], { scope })

      await useCommandQueueStore().cancelHeld(deletion)

      expect(useObjectPoolStore().get('taskItem', 'new')).toEqual(confirmed)
    })

    it('[SYNC-G-601] leaves nothing of it when both are undone', async () => {
      const deletion = await createAndDelete()
      const [creation] = await commandDb.getPendingCommands()

      await useCommandQueueStore().cancelHeld(creation!.id)
      await useCommandQueueStore().cancelHeld(deletion)

      expect(useObjectPoolStore().getServer('taskItem', 'new')).toBeUndefined()
      expect(useObjectPoolStore().hasUnconfirmedWork()).toBe(false)
    })
  })

  it('[SYNC-G-303] leaves away what a whole load no longer has when the deletion is taken back', async () => {
    const queue = useCommandQueueStore()
    const id = await queue.hold('DELETE', '/x', 60_000, {}, changes()[2])
    useObjectPoolStore().replaceScope(scope, [])

    await queue.cancelHeld(id)

    expect(seen().list).toBeUndefined()
  })

  it('[SYNC-G-303] leaves away what the server deleted before a restart when the deletion is taken back', async () => {
    await useCommandQueueStore().hold('DELETE', '/x', 60_000, {}, changes()[2])
    setActivePinia(createPinia())
    const queue = useCommandQueueStore()
    await queue.initialize()

    const [stored] = await commandDb.getPendingCommands()
    await queue.cancelHeld(stored!.id)

    expect(seen().list).toBeUndefined()
  })

  it('[SYNC-G-303] lets go of a deleted object at the answer, before its sync message', async () => {
    vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
    const pool = useObjectPoolStore()
    network.answer.mockResolvedValue({
      ...okResponse(null),
      syncScopes: ['workspace:ws-1'],
    })

    await useCommandQueueStore().enqueue('POST', '/x', {}, changes()[2])
    expect(pool.getServer('taskList', 'list-gone')).toBeUndefined()
    // The server's checksum can still include it
    expect(pool.hasUnconfirmedWork()).toBe(true)
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      reset: false,
      confirmedMutations: [1],
    })

    expect(seen().list).toBeUndefined()
    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  describe('while the cache is still writing at the answer', () => {
    let finishWrite: () => void

    beforeEach(() => {
      network.answer.mockResolvedValue(okResponse(null))
      writeInOrder(
        () => new Promise<void>((resolve) => (finishWrite = resolve))
      )
    })

    afterEach(async () => {
      finishWrite()
      await writesDone()
    })

    function deleteList(): Promise<unknown> {
      return useCommandQueueStore().enqueue(
        'DELETE',
        '/x',
        undefined,
        changes()[2]
      )
    }

    it('[SYNC-G-303] keeps a deletion queued until the cache let go of its objects', async () => {
      const deleting = deleteList()
      await vi.waitFor(() => expect(network.answer).toHaveBeenCalled())
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(await commandDb.count()).toBe(1)

      finishWrite()
      await deleting

      expect(await commandDb.count()).toBe(0)
    })

    it.each([
      ['a creation', 0],
      ['an edit', 1],
    ])(
      "[SYNC-G-305] keeps %s queued until the cache has the server's copy",
      async (_, change) => {
        const sending = useCommandQueueStore().enqueue(
          'POST',
          '/x',
          {},
          changes()[change]
        )
        await vi.waitFor(() => expect(network.answer).toHaveBeenCalled())
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(await commandDb.count()).toBe(1)

        finishWrite()
        await sending

        expect(await commandDb.count()).toBe(0)
      }
    )

    it("[SYNC-G-303] doesn't wait for ever", async () => {
      await deleteList()

      expect(await commandDb.count()).toBe(0)
    })

    it("doesn't wait again for a cache that is stuck", async () => {
      await deleteList()
      const startedAt = performance.now()

      await useCommandQueueStore().enqueue('POST', '/x', {}, changes()[1])

      expect(performance.now() - startedAt).toBeLessThan(500)
      expect(await commandDb.count()).toBe(0)
    })

    it('waits again once the cache is no longer stuck', async () => {
      await deleteList()
      finishWrite()
      await writesDone()
      writeInOrder(
        () => new Promise<void>((resolve) => (finishWrite = resolve))
      )

      const sending = useCommandQueueStore().enqueue(
        'POST',
        '/x',
        {},
        changes()[1]
      )
      await vi.waitFor(() => expect(network.answer).toHaveBeenCalledTimes(2))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(await commandDb.count()).toBe(1)

      finishWrite()
      await sending
    })

    it('leaves the queue of whoever signs in meanwhile alone', async () => {
      const queue = useCommandQueueStore()
      const deleting = deleteList()
      await vi.waitFor(() => expect(network.answer).toHaveBeenCalled())
      await new Promise((resolve) => setTimeout(resolve, 20))
      queue.$reset()

      finishWrite()
      await deleting

      expect(queue.pendingCount).toBe(0)
    })
  })

  describe('with a deletion an older build queued, which took the object out of the cache', () => {
    beforeEach(async () => {
      await commandDb.addCommand({
        method: 'DELETE',
        path: '/x',
        protocolVersion: PROTOCOL_VERSION,
        notBefore: Date.now() + 60_000,
        optimistic: {
          kind: 'destroy',
          removed: [{ object: makeTaskList({ id: 'old' }), scopes: [scope] }],
        },
      })
    })

    it('[SYNC-G-601] can show it again', async () => {
      vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
      vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
      const queue = useCommandQueueStore()
      await queue.initialize()
      const [stored] = await commandDb.getPendingCommands()

      await queue.cancelHeld(stored!.id)

      expect(useObjectPoolStore().get('taskList', 'old')).toBeDefined()
    })

    it('[SYNC-G-601] loads its workspace whole when it is taken back before that opened', async () => {
      vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-2')
      const dropped: string[] = []
      const stopListening = onCursorDropped((scope) => dropped.push(scope))
      const queue = useCommandQueueStore()
      await queue.initialize()
      const [stored] = await commandDb.getPendingCommands()

      await queue.cancelHeld(stored!.id)
      stopListening()

      expect(dropped).toEqual(['workspace:ws-1'])
    })

    it('[SYNC-G-601] loads its workspace whole when it is taken back while that waits for its turn to load', async () => {
      vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-2')
      const dropped: string[] = []
      const stopListening = onCursorDropped((scope) => dropped.push(scope))
      const queue = useCommandQueueStore()
      await queue.initialize()
      vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
      const [stored] = await commandDb.getPendingCommands()

      await queue.cancelHeld(stored!.id)
      stopListening()

      expect(dropped).toEqual(['workspace:ws-1'])
    })

    it('[SYNC-G-303] leaves the cache of a workspace still to open alone, which can be newer', async () => {
      vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-2')

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().getServer('taskList', 'old')).toBeUndefined()
    })
  })

  describe('when the server changes an object whose deletion waits', () => {
    const reopened = makeTaskItem({
      id: 'item-gone',
      taskListId: 'list-gone',
      content: 'Reopened',
      updatedAt: '2026-02-01T00:00:00.000Z',
    })

    it('[SYNC-G-303] brings back the changed object when the deletion is taken back', async () => {
      const queue = useCommandQueueStore()
      const id = await queue.hold('DELETE', '/x', 60_000, {}, changes()[2])
      useObjectPoolStore().importObjects([reopened], { scope })
      expect(seen()).toEqual({
        ...after,
        created: undefined,
        renamed: 'Original',
      })

      await queue.cancelHeld(id)

      expect(seen()).toEqual(before)
      expect(useObjectPoolStore().get('taskItem', 'item-gone')).toEqual(
        reopened
      )
    })

    async function deleteAndAnswer(): Promise<void> {
      vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
      network.answer.mockImplementation(async () => {
        useObjectPoolStore().importObjects([reopened], { scope })
        return { ...okResponse(null), syncScopes: ['workspace:ws-1'] }
      })
      await useCommandQueueStore().enqueue('POST', '/x', {}, changes()[2])
    }

    function confirm(): void {
      emitSyncApplied({
        scope: Scope.workspace('ws-1'),
        reset: false,
        confirmedMutations: [1],
      })
    }

    it('[SYNC-G-303] shows it once the deletion is confirmed, if the server kept it', async () => {
      const pool = useObjectPoolStore()
      await deleteAndAnswer()
      // The deletion can still be on its way
      expect(pool.get('taskItem', 'item-gone')).toBeUndefined()

      confirm()

      expect(pool.get('taskItem', 'item-gone')).toEqual(reopened)
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-303] leaves it away once the deletion is confirmed, if the server deleted it', async () => {
      const pool = useObjectPoolStore()
      await deleteAndAnswer()

      pool.applyUpdate(scope, {
        kind: 'merge',
        deleted: [{ objectType: 'taskItem', id: 'item-gone' }],
      })
      confirm()

      expect(pool.get('taskItem', 'item-gone')).toBeUndefined()
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-303] waits for the server when it says the object is already gone', async () => {
      vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
      const pool = useObjectPoolStore()
      network.answer.mockImplementation(async () => {
        pool.importObjects([reopened], { scope })
        throw { status: 410, message: 'Gone' }
      })

      await useCommandQueueStore().enqueue('DELETE', '/x', {}, changes()[2])
      expect(pool.get('taskItem', 'item-gone')).toBeUndefined()

      // Nothing new, so the server still has it
      confirm()
      expect(pool.get('taskItem', 'item-gone')).toEqual(reopened)
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-303] forgets it when the workspace is no longer open at the answer', async () => {
      vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(false)
      const pool = useObjectPoolStore()
      network.answer.mockImplementation(async () => {
        pool.importObjects([reopened], { scope })
        return okResponse(null)
      })

      await useCommandQueueStore().enqueue('POST', '/x', {}, changes()[2])

      expect(pool.get('taskItem', 'item-gone')).toBeUndefined()
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-303] forgets it when only another scope is open at the confirmation', async () => {
      claimStorage('me')
      useAuthStore().account = { id: 'me' } as never
      vi.spyOn(useWebSocketStore(), 'follows').mockImplementation(
        (followed) => followed === Scope.personal()
      )
      const pool = useObjectPoolStore()
      network.answer.mockImplementation(async () => {
        pool.importObjects([reopened], { scope })
        return {
          ...okResponse(null),
          syncScopes: ['workspace:ws-1', 'user:me'],
        }
      })

      await useCommandQueueStore().enqueue('POST', '/x', {}, changes()[2])
      expect(useCommandQueueStore().awaitingCount).toBe(1)
      emitSyncApplied({
        scope: Scope.personal(),
        reset: false,
        confirmedMutations: [1],
      })

      expect(pool.get('taskItem', 'item-gone')).toBeUndefined()
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-303] leaves away what the server deleted when it refuses the rest', async () => {
      const pool = useObjectPoolStore()
      network.answer.mockImplementation(async () => {
        pool.applyUpdate(scope, {
          kind: 'merge',
          deleted: [{ objectType: 'taskItem', id: 'item-gone' }],
        })
        throw refused
      })

      await useCommandQueueStore()
        .enqueue('POST', '/x', {}, changes()[2])
        .catch(() => {})

      expect(seen()).toEqual({ ...before, itemOfList: undefined })
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-303] leaves away what the server deleted, also after another deletion is taken back', async () => {
      vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
      const pool = useObjectPoolStore()
      const queue = useCommandQueueStore()
      const id = await queue.hold('DELETE', '/x', 60_000, {}, changes()[2])
      const other = await queue.hold('DELETE', '/y', 60_000, undefined, {
        kind: 'destroy',
        removed: pool.cascadeOf('event', 'evt-1'),
      })
      pool.applyUpdate(scope, {
        kind: 'merge',
        deleted: [{ objectType: 'taskItem', id: 'item-gone' }],
      })

      await queue.cancelHeld(other)
      await queue.cancelHeld(id)

      expect(seen()).toEqual({ ...before, itemOfList: undefined })
    })

    it('[SYNC-G-303] leaves it away when the server deleted it before the deletion is taken back', async () => {
      const pool = useObjectPoolStore()
      const queue = useCommandQueueStore()
      const id = await queue.hold('DELETE', '/x', 60_000, {}, changes()[2])
      pool.importObjects([reopened], { scope })
      pool.applyUpdate(scope, {
        kind: 'merge',
        deleted: [{ objectType: 'taskItem', id: 'item-gone' }],
      })

      await queue.cancelHeld(id)

      expect(seen()).toEqual({ ...before, itemOfList: undefined })
    })

    it('[SYNC-G-303] brings back what the cache had of it after a restart', async () => {
      const removal = changes()[2]
      await useCommandQueueStore().hold('DELETE', '/x', 60_000, {}, removal)
      setActivePinia(createPinia())
      const pool = useObjectPoolStore()
      pool.importObjects([reopened], { scope, fromCache: true })
      const queue = useCommandQueueStore()
      await queue.initialize()
      expect(pool.get('taskItem', 'item-gone')).toBeUndefined()

      const [stored] = await commandDb.getPendingCommands()
      await queue.cancelHeld(stored!.id)

      expect(pool.get('taskItem', 'item-gone')).toEqual(reopened)
    })
  })

  describe('when the server keeps a task that moved out of a deleted list', () => {
    const moved = makeTaskItem({
      id: 'item-gone',
      taskListId: 'list-b',
      updatedAt: '2026-02-01T00:00:00.000Z',
    })
    const reminder: PoolTaskAlert = {
      id: 'alert',
      objectType: 'taskAlert',
      taskItemId: 'item-gone',
      userId: 'user-1',
      workspaceId: 'ws-1',
      trigger: {
        '@type': 'OffsetTrigger',
        offset: '-PT15M',
        relativeTo: 'end',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    beforeEach(() => {
      vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
      network.answer.mockResolvedValue({
        ...okResponse(null),
        syncScopes: ['workspace:ws-1'],
      })
    })

    async function deleteListAndConfirm(removal: OptimisticRef): Promise<void> {
      await useCommandQueueStore().enqueue('DELETE', '/x', undefined, removal)
      useObjectPoolStore().applyUpdate(scope, {
        kind: 'merge',
        deleted: [{ objectType: 'taskList', id: 'list-gone' }],
      })
      emitSyncApplied({
        scope: Scope.workspace('ws-1'),
        reset: false,
        confirmedMutations: [1],
      })
    }

    it('[SYNC-G-303] keeps its reminder, which did not change', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([reminder], { scope })
      const removal = destroyRef('taskList', 'list-gone')
      pool.importObjects([moved], { scope })
      const taken: string[] = []
      const listen = (change: PoolChange) => {
        if (change.type === 'acceptDeletion') {
          taken.push(...change.removed.map(({ object }) => object.id))
        }
      }
      onPoolChange(listen)

      await deleteListAndConfirm(removal)
      offPoolChange(listen)

      expect(pool.get('taskItem', 'item-gone')).toEqual(moved)
      expect(pool.get('taskAlert', 'alert')).toEqual(reminder)
      expect(taken).toEqual(['list-gone'])
    })

    it('[SYNC-G-303] keeps a task made on a device whose clock runs ahead', async () => {
      const pool = useObjectPoolStore()
      pool.set(
        makeTaskItem({
          id: 'item-gone',
          taskListId: 'list-gone',
          updatedAt: '2026-06-01T00:00:00.000Z',
        }),
        { scope, isTemp: true }
      )
      const removal = destroyRef('taskList', 'list-gone')
      pool.importObjects([moved], { scope })

      await deleteListAndConfirm(removal)

      expect(pool.get('taskItem', 'item-gone')).toEqual(moved)
    })
  })

  it('[SYNC-G-901] tells other tabs a deletion was confirmed only once the cache let go of it', async () => {
    let finishWrite = () => {}
    writeInOrder(() => new Promise<void>((resolve) => (finishWrite = resolve)))
    network.answer.mockResolvedValue(okResponse(null))
    const queue = useCommandQueueStore()

    const deleting = queue.enqueue('DELETE', '/x', undefined, changes()[2])
    await vi.waitFor(() => expect(network.answer).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    const [stored] = await commandDb.getPendingCommands()
    expect(queue.mutationState(stored!.id)).toBe('sent')
    finishWrite()
    await deleting

    expect(queue.mutationState(stored!.id)).toBe('confirmed')
  })

  it('[SYNC-G-303] shows what the server kept, once it accepted the deletion', async () => {
    vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
    const pool = useObjectPoolStore()
    network.answer.mockResolvedValue({
      ...okResponse(null),
      syncScopes: ['workspace:ws-1'],
    })

    await useCommandQueueStore().enqueue('POST', '/x', {}, changes()[2])
    pool.importObjects(
      [
        makeTaskItem({
          id: 'item-gone',
          taskListId: 'list-gone',
          content: 'Reopened',
          updatedAt: '2026-02-01T00:00:00.000Z',
        }),
      ],
      { scope }
    )

    expect(pool.get('taskItem', 'item-gone')?.content).toBe('Reopened')
  })

  it('[SYNC-G-313] stops hiding a confirmed deletion, also when another is taken back while it is confirmed', async () => {
    vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
    vi.spyOn(useWebSocketStore(), 'follows').mockReturnValue(true)
    const pool = useObjectPoolStore()
    const queue = useCommandQueueStore()
    const [, rename, removal] = changes()
    network.answer.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await queue.enqueue('DELETE', '/x', undefined, removal).catch(() => {})
    const other: OptimisticRef = {
      kind: 'destroy',
      removed: pool.cascadeOf('event', 'evt-1'),
    }
    const held = await queue.hold('DELETE', '/y', 60_000, {}, [rename!, other])
    pool.importObjects(
      [
        makeTaskList({
          id: 'list-gone',
          updatedAt: '2026-02-01T00:00:00.000Z',
        }),
      ],
      { scope }
    )
    network.answer.mockResolvedValue({
      ...okResponse(null),
      syncScopes: ['workspace:ws-1'],
    })
    const removeCommand = commandDb.removeCommand
    vi.spyOn(commandDb, 'removeCommand').mockImplementationOnce(async (id) => {
      await queue.cancelHeld(held)
      await removeCommand(id)
    })

    await queue.processQueue()
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      reset: false,
      confirmedMutations: [1],
    })

    expect(seen().list).toBe('list-gone')
    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  it('[SYNC-G-202] leaves what was added to an object after its deletion alone', async () => {
    network.answer.mockRejectedValue(new TypeError('Failed to fetch'))
    const pool = useObjectPoolStore()
    const refs = changes()
    pool.importObjects(
      [makeTaskItem({ id: 'late', taskListId: 'list-gone' })],
      { scope }
    )

    await useCommandQueueStore()
      .enqueue('DELETE', '/x', undefined, refs)
      .catch(() => {})

    expect(seen()).toEqual(after)
    expect(pool.get('taskItem', 'late')).toBeDefined()
  })

  it('[SYNC-G-601] shows again what a tab that is closed by now deleted', async () => {
    await commandDb.addCommand({
      method: 'DELETE',
      path: '/x',
      protocolVersion: PROTOCOL_VERSION,
      optimistic: changes()[2],
    })
    network.answer.mockRejectedValue(refused)
    await useCommandQueueStore().initialize()

    await vi.waitFor(() => expect(network.answer).toHaveBeenCalled())
    await vi.waitFor(() => expect(seen()).toEqual(before))
  })

  it('[SYNC-G-101] holds a stored change, also when the queue cannot be read after that', async () => {
    const queue = useCommandQueueStore()
    vi.spyOn(commandDb, 'getPendingCommands').mockRejectedValueOnce(
      new Error('Disk error')
    )

    const id = await queue.hold('POST', '/x', 60_000, {}, changes())

    expect(seen()).toEqual(after)
    expect(await queue.cancelHeld(id)).toBe(true)
  })

  it('[SYNC-G-102] keeps an accepted change when the queue cannot be updated or counted', async () => {
    network.answer.mockResolvedValue(okResponse(null))
    vi.spyOn(commandDb, 'removeCommand').mockRejectedValue(new Error('Disk'))
    vi.spyOn(commandDb, 'count').mockRejectedValue(new Error('Disk'))
    const queue = useCommandQueueStore()

    await queue.enqueue('POST', '/x', {}, changes())

    // The answer has no new name for the event
    expect(seen()).toEqual({ ...after, renamed: 'Original' })
    expect(queue.rejections).toEqual([])
  })

  describe('with an earlier change to an object that is deleted after it', () => {
    async function rename(): Promise<void> {
      await useCommandQueueStore().hold(
        'PUT',
        '/x',
        60_000,
        {},
        overlayRef('taskList', 'list-gone', { changes: { name: 'Renamed' } })
      )
    }

    function nameOfList(): string | undefined {
      return useObjectPoolStore().get('taskList', 'list-gone')?.name
    }

    beforeEach(async () => {
      vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
      await rename()
    })

    it('[SYNC-G-101] shows it again when the deletion is taken back', async () => {
      const queue = useCommandQueueStore()
      const id = await queue.hold('DELETE', '/x', 60_000, {}, changes()[2])
      expect(nameOfList()).toBeUndefined()

      await queue.cancelHeld(id)

      expect(nameOfList()).toBe('Renamed')
    })

    it('[SYNC-G-601] shows it again when the deletion is refused', async () => {
      network.answer.mockRejectedValue(refused)

      await useCommandQueueStore()
        .enqueue('DELETE', '/x', undefined, changes()[2])
        .catch(() => {})

      expect(nameOfList()).toBe('Renamed')
    })
  })
})
