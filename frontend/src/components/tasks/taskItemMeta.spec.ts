import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { useObjectPoolStore } from '@/stores/objectPool'
import type { PoolTaskItem } from '@/types/pool'
import { makeMember, makeTaskList } from '@/test/factories'
import { taskItemMeta } from './taskItemMeta'

function item(overrides: Partial<PoolTaskItem> = {}): PoolTaskItem {
  return {
    id: 'item-1',
    objectType: 'taskItem',
    taskListId: 'list-1',
    userId: 'user-1',
    content: 'Buy milk',
    completedAt: null,
    position: 1,
    due: null,
    showWithoutTime: false,
    assigneeUserId: null,
    completedByUserId: null,
    recurrenceRules: null,
    repeatFrom: null,
    description: null,
    createdAt: '2026-07-10T09:30:00.000Z',
    updatedAt: '2026-07-10T09:30:00.000Z',
    ...overrides,
  }
}

describe('taskItemMeta', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('says who added it and when, on one line', () => {
    const pool = useObjectPoolStore()
    pool.set(makeMember({ userId: 'user-1', name: 'Alex' }), {
      scope: Scope.workspace('test'),
    })
    const added = item()
    pool.set(added, { scope: Scope.workspace('test') })

    expect(taskItemMeta(added, pool, 'en')).toEqual([
      expect.stringMatching(/^Added by Alex, .*Jul/),
    ])
  })

  it('[SYNC-G-406] says who added it, but not when, while it is not saved yet', () => {
    const pool = useObjectPoolStore()
    const added = item()
    pool.set(added, { isTemp: true, scope: Scope.workspace('test') })

    expect(taskItemMeta(added, pool, 'en')).toEqual([
      'Added by Unknown just now, not saved yet',
    ])
  })

  it('[SYNC-G-406] shows the completion time of an item the pool has no server copy of', () => {
    const lines = taskItemMeta(
      item({ completedAt: '2026-07-11T14:05:00.000Z' }),
      useObjectPoolStore(),
      'en'
    )

    expect(lines[1]).toMatch(/^Completed .*Jul/)
  })

  it('[SYNC-G-406] shows a saved completion as final', () => {
    const pool = useObjectPoolStore()
    const done = item({ completedAt: '2026-07-11T14:05:00.000Z' })
    pool.set(done, { scope: Scope.workspace('test') })

    expect(taskItemMeta(done, pool, 'en')[1]).toMatch(/^Completed .*Jul/)
  })

  it('says who completed it', () => {
    const pool = useObjectPoolStore()
    const list = makeTaskList({ id: item().taskListId, workspaceId: 'test' })
    pool.set(list, { scope: Scope.workspace('test') })
    pool.set(
      makeMember({ userId: 'user-2', name: 'Alex', workspaceId: 'test' }),
      { scope: Scope.workspace('test') }
    )
    const done = item({
      completedAt: '2026-07-11T14:05:00.000Z',
      completedByUserId: 'user-2',
    })
    pool.set(done, { scope: Scope.workspace('test') })

    expect(taskItemMeta(done, pool, 'en')[1]).toMatch(
      /^Completed by Alex, .*Jul/
    )
  })

  it('leaves out who completed it when they are only in another workspace now', () => {
    const pool = useObjectPoolStore()
    const list = makeTaskList({ id: item().taskListId, workspaceId: 'test' })
    pool.set(list, { scope: Scope.workspace('test') })
    pool.set(
      makeMember({ userId: 'user-2', name: 'Alex', workspaceId: 'other' }),
      { scope: Scope.workspace('other') }
    )
    const done = item({
      completedAt: '2026-07-11T14:05:00.000Z',
      completedByUserId: 'user-2',
    })
    pool.set(done, { scope: Scope.workspace('test') })

    expect(taskItemMeta(done, pool, 'en')[1]).not.toContain('Alex')
  })

  it("leaves out who completed it once they're gone", () => {
    const pool = useObjectPoolStore()
    const done = item({
      completedAt: '2026-07-11T14:05:00.000Z',
      completedByUserId: 'user-gone',
    })
    pool.set(done, { scope: Scope.workspace('test') })

    expect(taskItemMeta(done, pool, 'en')[1]).toMatch(/^Completed .*Jul/)
    expect(taskItemMeta(done, pool, 'en')[1]).not.toContain('Unknown')
  })
})
