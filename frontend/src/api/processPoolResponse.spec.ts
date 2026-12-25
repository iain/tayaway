import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { useAuthStore } from '@/stores/auth'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import { makeEvent, makeMember, makeWorkspace } from '@/test/factories'
import type { AuthUser } from '@/types'
import { processPoolResponse } from './processPoolResponse'

describe('processPoolResponse', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useAuthStore().account = { id: 'u-1' } as AuthUser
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
      Scope.workspace('ws-2')
    )

    expect(pool.scopesOf('evt-1')).toEqual([Scope.workspace('ws-2')])
  })

  it("[SYNC-G-315] files nothing of another member's own scope under the user's", () => {
    const pool = useObjectPoolStore()
    const colleague = makeMember({ id: 'mem-2', workspaceId: 'ws-1' })
    const theirs = makeMember({ id: 'mem-3', workspaceId: 'ws-1' })

    processPoolResponse(
      {
        objects: [colleague, theirs],
        objectScopes: {
          'mem-2': ['user:u-2', 'workspace:ws-1'],
          'mem-3': ['user:u-2'],
        },
      },
      Scope.workspace('ws-1')
    )

    expect(pool.scopesOf('mem-2')).toEqual([Scope.workspace('ws-1')])
    expect(pool.get('member', 'mem-3')).toBeUndefined()
  })

  it('[SYNC-G-303] files nothing under a scope whose stream has overtaken the response, by the name the server gave it', () => {
    const pool = useObjectPoolStore()
    const workspace = makeWorkspace({ id: 'ws-new' })
    const event = makeEvent({ id: 'evt-1', workspaceId: 'ws-1' })

    processPoolResponse(
      {
        objects: [workspace, event],
        objectScopes: { 'ws-new': ['user:u-1', 'workspace:ws-new'] },
      },
      Scope.workspace('ws-1'),
      (scope) => scope === 'user:u-1' || scope === 'workspace:ws-1'
    )

    expect(pool.scopesOf('ws-new')).toEqual([Scope.workspace('ws-new')])
    expect(pool.get('event', 'evt-1')).toBeUndefined()
  })

  it.each([null, undefined, 'text', 42])(
    'ignores a body that is not an object: %s',
    (body) => {
      const pool = useObjectPoolStore()

      expect(() =>
        processPoolResponse(body, Scope.workspace('ws-1'))
      ).not.toThrow()
      expect(pool.getAll('event')).toEqual([])
    }
  )

  it('ignores objects and deletions that are not lists', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ id: 'evt-1' })], {
      scope: Scope.workspace('ws-1'),
    })

    expect(() =>
      processPoolResponse({ objects: {}, deleted: {} }, Scope.workspace('ws-1'))
    ).not.toThrow()
    expect(pool.get('event', 'evt-1')).toBeDefined()
  })

  it('files nothing but the listed objects, when the server named no scopes', () => {
    const pool = useObjectPoolStore()
    const event = makeEvent({ id: 'evt-1' })

    processPoolResponse({ objects: [event] }, Scope.workspace('ws-1'))

    expect(pool.getAll('event')).toEqual([event])
    expect(pool.scopesOf('evt-1')).toEqual([Scope.workspace('ws-1')])
  })

  it('files an object under the scope of the current workspace when given none', () => {
    const pool = useObjectPoolStore()
    useWorkspaceStore().currentWorkspaceId = 'ws-9'

    processPoolResponse({ objects: [makeEvent({ id: 'evt-1' })] })

    expect(pool.scopesOf('evt-1')).toEqual([Scope.workspace('ws-9')])
  })

  describe('without any scope to file under', () => {
    it('drops the unplaced objects and warns how many', () => {
      const pool = useObjectPoolStore()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      processPoolResponse({
        objects: [makeEvent({ id: 'evt-1' }), makeEvent({ id: 'evt-2' })],
      })

      expect(pool.getAll('event')).toEqual([])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(
        '[processPoolResponse] dropping 2 pool object(s): no workspace scope available'
      )
      warn.mockRestore()
    })

    it('stays quiet when there is nothing unplaced to drop', () => {
      const pool = useObjectPoolStore()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      processPoolResponse({
        objects: [makeEvent({ id: 'evt-1' })],
        objectScopes: { 'evt-1': ['workspace:ws-1'] },
      })
      processPoolResponse({ objects: [] })

      expect(pool.scopesOf('evt-1')).toEqual([Scope.workspace('ws-1')])
      expect(warn).not.toHaveBeenCalled()
      warn.mockRestore()
    })
  })

  it('removes the objects the response lists as deleted', () => {
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    pool.importObjects(
      [makeEvent({ id: 'evt-1' }), makeEvent({ id: 'evt-2' })],
      { scope }
    )

    processPoolResponse(
      { deleted: [{ objectType: 'event', id: 'evt-1' }] },
      scope
    )

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('event', 'evt-2')).toBeDefined()
  })
})
