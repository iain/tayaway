import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { useObjectPoolStore } from '@/stores/objectPool'
import type { PoolTaskItem } from '@/types/pool'
import { makeMember } from '@/test/factories'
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

  it('[SYNC-G-406] shows the completion time of an item the pool has no server copy of', () => {
    const lines = taskItemMeta(
      item({ completedAt: '2026-07-11T14:05:00.000Z' }),
      useObjectPoolStore(),
      'en'
    )

    expect(lines[2]).toMatch(/^Completed .*Jul/)
  })

  it('[SYNC-G-406] shows a saved completion as final', () => {
    const pool = useObjectPoolStore()
    const done = item({ completedAt: '2026-07-11T14:05:00.000Z' })
    pool.set(done, { scope: Scope.workspace('test') })

    expect(taskItemMeta(done, pool, 'en')[2]).toMatch(/^Completed .*Jul/)
  })

  it('says who completed it', () => {
    const pool = useObjectPoolStore()
    pool.set(makeMember({ userId: 'user-2', name: 'Alex' }), {
      scope: Scope.workspace('test'),
    })
    const done = item({
      completedAt: '2026-07-11T14:05:00.000Z',
      completedByUserId: 'user-2',
    })
    pool.set(done, { scope: Scope.workspace('test') })

    expect(taskItemMeta(done, pool, 'en')[2]).toMatch(
      /^Completed by Alex, .*Jul/
    )
  })

  it("leaves out who completed it once they're gone", () => {
    const pool = useObjectPoolStore()
    const done = item({
      completedAt: '2026-07-11T14:05:00.000Z',
      completedByUserId: 'user-gone',
    })
    pool.set(done, { scope: Scope.workspace('test') })

    expect(taskItemMeta(done, pool, 'en')[2]).toMatch(/^Completed .*Jul/)
    expect(taskItemMeta(done, pool, 'en')[2]).not.toContain('Unknown')
  })
})
