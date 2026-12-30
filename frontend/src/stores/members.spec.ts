import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { makeMember, makeWorkspaceInvite } from '@/test/factories'
import type { PoolObject } from '@/types/pool'
import { useMembersStore } from './members'

vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => ({ currentWorkspaceId: 'ws-1' }),
}))

// Stand-in pool, so this file never loads the real store
let pooled: PoolObject[] = []

vi.mock('@/stores/objectPool', () => ({
  useObjectPoolStore: () => ({
    getAll: (type: string) => pooled.filter((o) => o.objectType === type),
    importObjects: vi.fn(),
    remove: vi.fn(),
  }),
}))

vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({ showError: vi.fn() }),
}))

// Everything the roster reads is derived from the pool by workspace id.
// Settings administers workspaces that aren't the active one, so the getters
// take an id and only default to the active workspace.
describe('members store — workspace scoping', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    pooled = []
  })

  it('lists members of the workspace asked for, not the active one', () => {
    pooled = [
      makeMember({ id: 'mem-here', workspaceId: 'ws-1', name: 'Alice' }),
      makeMember({ id: 'mem-there', workspaceId: 'ws-2', name: 'Bob' }),
    ]

    const store = useMembersStore()

    expect(store.membersIn('ws-2').map((m) => m.name)).toEqual(['Bob'])
    expect(store.members.map((m) => m.name)).toEqual(['Alice'])
  })

  it('lists pending invites of the workspace asked for', () => {
    pooled = [
      makeWorkspaceInvite({ id: 'inv-here', workspaceId: 'ws-1' }),
      makeWorkspaceInvite({
        id: 'inv-there',
        workspaceId: 'ws-2',
        email: 'carol@example.com',
      }),
      makeWorkspaceInvite({
        id: 'inv-accepted',
        workspaceId: 'ws-2',
        email: 'dan@example.com',
        acceptedAt: '2026-01-02T00:00:00.000Z',
      }),
    ]

    const store = useMembersStore()

    expect(store.pendingInvitesIn('ws-2').map((i) => i.email)).toEqual([
      'carol@example.com',
    ])
  })
})
