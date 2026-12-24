import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { rawApi } from '@/api/client'
import * as commandDb from '@/api/commandDb'
import type { OptimisticRef } from '@/api/commandDb'
import { Scope } from '@/api/scope'
import { countSessionEnd } from '@/api/signIns'
import {
  makeEvent,
  makeTaskItem,
  makeTaskList,
  okResponse,
} from '@/test/factories'
import { CommandQueuedError, useCommandQueueStore } from './commandQueue'
import { useObjectPoolStore } from './objectPool'
import { createRef, overlayRef } from './optimisticChanges'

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
  const pool = useObjectPoolStore()
  const refs: OptimisticRef[] = [
    createRef(makeTaskItem({ id: 'new', content: 'New' }), [scope]),
    overlayRef('event', 'evt-1', { changes: { name: 'Renamed' } }),
    { kind: 'destroy', removed: pool.cascadeOf('taskList', 'list-gone') },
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
      'Disk full'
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

  it('[SYNC-G-601] still undoes what was shown when the user signed in again meanwhile', async () => {
    network.answer.mockImplementation(async () => {
      countSessionEnd()
      throw refused
    })

    await useCommandQueueStore()
      .enqueue('POST', '/x', {}, changes())
      .catch(() => {})

    expect(seen()).toMatchObject({ created: undefined, renamed: 'Original' })
  })

  it('[SYNC-G-101] shows a held change at once, and undoes it when it is taken back', async () => {
    const queue = useCommandQueueStore()

    const id = await queue.hold('POST', '/x', 60_000, {}, changes())
    expect(seen()).toEqual(after)

    expect(await queue.cancelHeld(id)).toBe(true)
    expect(seen()).toEqual(before)
    expect(useObjectPoolStore().hasUnconfirmedWork()).toBe(false)
  })

  it('[SYNC-G-202] also removes what was added to an object while its deletion was stored', async () => {
    network.answer.mockResolvedValue(okResponse(null))
    const pool = useObjectPoolStore()
    const refs = changes()
    pool.importObjects(
      [makeTaskItem({ id: 'late', taskListId: 'list-gone' })],
      { scope }
    )

    await useCommandQueueStore().enqueue('DELETE', '/x', undefined, refs)

    expect(pool.get('taskItem', 'late')).toBeUndefined()
  })
})
