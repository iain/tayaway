import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { useObjectPoolStore } from '@/stores/objectPool'
import { makeEvent, makeMember, makeWorkspace } from '@/test/factories'
import { processPoolResponse } from './processPoolResponse'

describe('processPoolResponse', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('[SYNC-G-315] files each object where the server says it changed it, the rest under the given scope', () => {
    const pool = useObjectPoolStore()
    const workspace = makeWorkspace({ id: 'ws-new' })
    const member = makeMember({ id: 'mem-new', workspaceId: 'ws-new' })
    const event = makeEvent({ id: 'evt-1', workspaceId: 'ws-1' })

    processPoolResponse(
      {
        objects: [workspace, member, event],
        objectScopes: {
          'ws-new': ['user:u-1', 'workspace:ws-new'],
          'mem-new': ['user:u-1', 'workspace:ws-new'],
        },
      },
      Scope.workspace('ws-1')
    )

    const both = [Scope.personal(), Scope.workspace('ws-new')]
    expect(pool.scopesOf('ws-new')).toEqual(both)
    expect(pool.scopesOf('mem-new')).toEqual(both)
    expect(pool.scopesOf('evt-1')).toEqual([Scope.workspace('ws-1')])
  })

  it('files an object under the given scope when it knows none of the scopes the server named', () => {
    const pool = useObjectPoolStore()

    processPoolResponse(
      { objects: [makeEvent()], objectScopes: { 'evt-1': ['team:t-1'] } },
      Scope.workspace('ws-1')
    )

    expect(pool.scopesOf('evt-1')).toEqual([Scope.workspace('ws-1')])
  })
})
