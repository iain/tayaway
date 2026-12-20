import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTaskAlertsStore } from './taskAlerts'
import { useObjectPoolStore } from './objectPool'
import type { PoolTaskAlert } from '@/types/pool'
import type { ApiResponse } from '@/api/client'

// What the pool showed while the command was out
let duringCall: (() => void) | null = null

const enqueueMock = vi.fn().mockImplementation((...args: unknown[]) => {
  ;(args[4] as { onStored?: () => void } | undefined)?.onStored?.()
  duringCall?.()
  return Promise.resolve({
    data: { objects: [] },
    status: 200,
  } as ApiResponse<unknown>)
})

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return { ...actual, useCommandQueueStore: () => ({ enqueue: enqueueMock }) }
})

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ currentUserId: 'user-1' }),
}))

function makeAlert(overrides: Partial<PoolTaskAlert> = {}): PoolTaskAlert {
  return {
    id: 'alert-1',
    objectType: 'taskAlert',
    userId: 'user-1',
    workspaceId: 'ws-1',
    taskItemId: 'item-1',
    trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'end' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

const PATH = '/task-lists/list-1/items/item-1/alert'

describe('taskAlerts store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    enqueueMock.mockClear()
    duringCall = null
  })

  it("finds the user's own reminder on a task, not a partner's", () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [
        makeAlert({ id: 'theirs', userId: 'user-2' }),
        makeAlert({ id: 'mine' }),
      ],
      { scope: Scope.personal() }
    )

    expect(useTaskAlertsStore().alertFor('item-1')?.id).toBe('mine')
    expect(useTaskAlertsStore().alertFor('item-2')).toBeUndefined()
  })

  it('sets a reminder in the personal scope, shown at once', async () => {
    const pool = useObjectPoolStore()
    const store = useTaskAlertsStore()
    let shown: { offset?: string; scopes?: unknown } = {}
    duringCall = () => {
      const alert = store.alertFor('item-1')
      shown = {
        offset: alert?.trigger.offset,
        scopes: alert && pool.scopesOf(alert.id),
      }
    }

    await store.setAlert('ws-1', 'list-1', 'item-1', '-PT1H')

    expect(shown).toEqual({
      offset: '-PT1H',
      scopes: [Scope.personal()],
    })
    const [method, path, body] = enqueueMock.mock.lastCall!
    expect([method, path, body]).toEqual([
      'PUT',
      PATH,
      {
        id: expect.any(String),
        trigger: {
          '@type': 'OffsetTrigger',
          offset: '-PT1H',
          relativeTo: 'end',
        },
      },
    ])
  })

  it('changes the trigger of an existing reminder, keeping its id', async () => {
    useObjectPoolStore().importObjects([makeAlert()], {
      scope: Scope.personal(),
    })
    const store = useTaskAlertsStore()
    let shown: unknown
    duringCall = () => {
      shown = store.alertFor('item-1')
    }

    await store.setAlert('ws-1', 'list-1', 'item-1', '-P1D')

    expect(shown).toMatchObject({ id: 'alert-1', trigger: { offset: '-P1D' } })
    expect(enqueueMock.mock.lastCall![2]).toMatchObject({ id: 'alert-1' })
  })

  it('removes a reminder', async () => {
    useObjectPoolStore().importObjects([makeAlert()], {
      scope: Scope.personal(),
    })
    const store = useTaskAlertsStore()

    await store.setAlert('ws-1', 'list-1', 'item-1', null)

    expect(store.alertFor('item-1')).toBeUndefined()
    expect(enqueueMock.mock.lastCall!.slice(0, 2)).toEqual(['DELETE', PATH])
  })

  it('sends nothing when there is nothing to change', async () => {
    useObjectPoolStore().importObjects([makeAlert()], {
      scope: Scope.personal(),
    })
    const store = useTaskAlertsStore()

    await store.setAlert('ws-1', 'list-1', 'item-1', '-PT15M')
    await store.setAlert('ws-1', 'list-1', 'item-2', null)

    expect(enqueueMock).not.toHaveBeenCalled()
  })
})
