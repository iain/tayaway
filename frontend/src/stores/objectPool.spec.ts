import { Scope } from '@/api/scope'
import type { ObjectType } from '@/types/pool'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { computed, isReactive, reactive, watchEffect } from 'vue'
import {
  useObjectPoolStore,
  onPoolChange,
  offPoolChange,
  type PoolChange,
} from './objectPool'
import {
  makeEvent,
  makeAttendance,
  makeTaskItem,
  makeDatePoll,
  makeDateRange,
  makeVote,
  makeExpense,
  makeExpenseParticipant,
  makeSettlement,
  makeSettlementTransfer,
  makeChoreRoster,
  makeChore,
  makeChoreAssignment,
  makeTaskList,
  makeMember,
  makeWorkspace,
  makeGuest,
} from '@/test/factories'

describe('objectPool store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  describe('the scope of an object imported without one', () => {
    it('keeps an object in the scopes it is already in', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.personal() })

      pool.importObjects([makeEvent({ updatedAt: '2026-01-02T00:00:00.000Z' })])

      expect(pool.scopesOf('evt-1')).toEqual([Scope.personal()])
    })

    it("files a new object under its own workspace, not the user's current one", async () => {
      const { useWorkspaceStore } = await import('./workspace')
      useWorkspaceStore().initialize(['ws-current'])
      const pool = useObjectPoolStore()

      pool.importObjects([makeEvent({ workspaceId: 'ws-home' })])

      expect(pool.scopesOf('evt-1')).toEqual([Scope.workspace('ws-home')])
    })

    it('files an object that names no workspace under that of the one it belongs to', async () => {
      const { useWorkspaceStore } = await import('./workspace')
      useWorkspaceStore().initialize(['ws-current'])
      const pool = useObjectPoolStore()
      const scopes = [Scope.personal(), Scope.workspace('ws-other')]
      for (const scope of scopes) {
        pool.set(makeTaskList({ id: 'list-1' }), { scope })
      }

      const item = makeTaskItem({ id: 'item-1', taskListId: 'list-1' })

      expect(pool.deriveScope(item)).toBe(Scope.workspace('ws-other'))
    })

    it("files an object that names no workspace under the user's current one", async () => {
      const { useWorkspaceStore } = await import('./workspace')
      useWorkspaceStore().initialize(['ws-current'])
      const pool = useObjectPoolStore()

      pool.importObjects([makeDateRange()])

      expect(pool.scopesOf('dr-1')).toEqual([Scope.workspace('ws-current')])
    })

    it('refuses an object it cannot place in any workspace', () => {
      const pool = useObjectPoolStore()

      expect(() => pool.importObjects([makeDateRange()])).toThrow(
        'no scope could be derived for dateRange:dr-1'
      )
    })
  })

  describe('importObjects', () => {
    it('imports a new object into the pool', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent()

      pool.importObjects([event], { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')).toEqual(event)
    })

    it('updates an existing object when newer', () => {
      const pool = useObjectPoolStore()
      const old = makeEvent({ updatedAt: '2026-01-01T00:00:00.000Z' })
      const newer = makeEvent({
        updatedAt: '2026-01-02T00:00:00.000Z',
        name: 'Updated',
      })

      pool.importObjects([old], { scope: Scope.workspace('test') })
      pool.importObjects([newer], { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')?.name).toBe('Updated')
    })

    it('ignores an older object', () => {
      const pool = useObjectPoolStore()
      const newer = makeEvent({
        updatedAt: '2026-01-02T00:00:00.000Z',
        name: 'Newer',
      })
      const older = makeEvent({
        updatedAt: '2026-01-01T00:00:00.000Z',
        name: 'Older',
      })

      pool.importObjects([newer], { scope: Scope.workspace('test') })
      pool.importObjects([older], { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')?.name).toBe('Newer')
    })

    it('tells two commits within one millisecond apart', () => {
      const pool = useObjectPoolStore()
      const first = makeEvent({
        updatedAt: '2026-01-01T00:00:00.123400Z',
        name: 'First',
      })
      const second = makeEvent({
        updatedAt: '2026-01-01T00:00:00.123900Z',
        name: 'Second',
      })

      pool.importObjects([first], { scope: Scope.workspace('test') })
      pool.importObjects([second], { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')?.name).toBe('Second')
    })

    it('compares a millisecond stamp with a microsecond one by their value', () => {
      const pool = useObjectPoolStore()
      const cached = makeEvent({
        updatedAt: '2026-01-01T00:00:00.123Z',
        name: 'Cached',
      })
      const fresh = makeEvent({
        updatedAt: '2026-01-01T00:00:00.123400Z',
        name: 'Fresh',
      })

      pool.importObjects([cached], { scope: Scope.workspace('test') })
      pool.importObjects([fresh], { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')?.name).toBe('Fresh')
    })

    it('prefers a permissioned copy over a permissionless one at the same version', () => {
      const pool = useObjectPoolStore()
      // Personal sync delivers the workspace without permissions; the
      // workspace sync delivers the same version WITH permissions. They share
      // an updatedAt, so the permissioned copy must not lose the tie.
      const bare = makeWorkspace({ updatedAt: '2026-01-01T00:00:00.000Z' })
      const permissioned = makeWorkspace({
        updatedAt: '2026-01-01T00:00:00.000Z',
        permissions: { invite: { allowed: true } },
      })

      pool.importObjects([bare], { scope: Scope.personal() })
      pool.importObjects([permissioned], { scope: Scope.workspace('ws-1') })

      expect(pool.get('workspace', 'ws-1')?.permissions?.invite).toEqual({
        allowed: true,
      })
    })

    it('keeps permissions when a permissionless copy arrives at the same version', () => {
      const pool = useObjectPoolStore()
      // Reverse arrival order: the permissioned copy is already in the pool
      // when a bare copy of the same version lands. It must not be stripped.
      const permissioned = makeWorkspace({
        updatedAt: '2026-01-01T00:00:00.000Z',
        permissions: { invite: { allowed: true } },
      })
      const bare = makeWorkspace({ updatedAt: '2026-01-01T00:00:00.000Z' })

      pool.importObjects([permissioned], { scope: Scope.workspace('ws-1') })
      pool.importObjects([bare], { scope: Scope.personal() })

      expect(pool.get('workspace', 'ws-1')?.permissions?.invite).toEqual({
        allowed: true,
      })
    })

    it('lets the server confirmation upgrade a temp create whose clock ran ahead', () => {
      const pool = useObjectPoolStore()
      // Optimistic create: the temp copy carries no permissions and is stamped
      // with the browser clock (nowIso()). When the browser runs ahead of the
      // server, the temp's updatedAt is LATER than the server's authoritative
      // copy. The server confirmation carries the viewer permissions, so it
      // must win despite being "older" — otherwise the permissionless temp
      // shadows it and permission-gated UI (edit/delete buttons) stays hidden.
      const tempExpense = makeExpense({
        id: 'exp-boodschappen',
        updatedAt: '2026-07-15T13:25:12.000Z', // browser clock, ahead of server
      })
      pool.set(tempExpense, {
        scope: Scope.workspace('ws-1'),
        isTemp: true,
      })

      const confirmed = makeExpense({
        id: 'exp-boodschappen',
        updatedAt: '2026-07-15T13:25:08.029Z', // server clock, behind browser
        permissions: { edit: { allowed: true }, delete: { allowed: true } },
      })
      pool.importObjects([confirmed], { scope: Scope.workspace('ws-1') })

      expect(
        pool.get('expense', 'exp-boodschappen')?.permissions?.edit
      ).toEqual({ allowed: true })
    })

    it('imports multiple objects of different types', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent()
      const item = makeTaskItem()

      pool.importObjects([event, item], { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')).toEqual(event)
      expect(pool.get('taskItem', 'item-1')).toEqual(item)
    })

    // Newer server state may be someone else's edit that doesn't include
    // this change yet; only the change's own confirmation ends it.
    it('[SYNC-G-403] keeps a pending update when newer server state arrives', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent({ updatedAt: '2026-01-01T00:00:00.000Z' })
      pool.importObjects([event], { scope: Scope.workspace('test') })

      pool.addPending('event', 'evt-1', { name: 'Optimistic' })
      const serverUpdate = makeEvent({
        updatedAt: '2099-01-01T00:00:00.000Z',
        name: 'Server',
      })
      pool.importObjects([serverUpdate], { scope: Scope.workspace('test') })

      expect(pool.hasPending('event', 'evt-1')).toBe(true)
      expect(pool.get('event', 'evt-1')?.name).toBe('Optimistic')
    })

    it('[SYNC-G-806] counts a correction when a confirmed change shows the server value instead of the one shown', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Before' })], {
        scope: Scope.workspace('test'),
      })
      const trimmed = pool.addPending('event', 'evt-1', { name: ' Mine ' })
      const kept = pool.addPending('event', 'evt-1', { name: 'Mine' })
      pool.importObjects(
        [makeEvent({ name: 'Mine', updatedAt: '2099-01-01T00:00:00.000Z' })],
        { scope: Scope.workspace('test') }
      )

      pool.confirmPending(trimmed)
      expect(pool.corrections).toBe(0)
      pool.confirmPending(kept)
      expect(pool.corrections).toBe(0)

      const corrected = pool.addPending('event', 'evt-1', { name: ' Again ' })
      pool.importObjects(
        [makeEvent({ name: 'Again', updatedAt: '2099-01-02T00:00:00.000Z' })],
        { scope: Scope.workspace('test') }
      )
      pool.confirmPending(corrected)

      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(pool.corrections).toBe(1)
      pool.confirmPending(corrected)
      expect(pool.corrections).toBe(1)
    })

    it('[SYNC-G-402] preserves pending updates when they are newer than server object', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent({ updatedAt: '2026-01-01T00:00:00.000Z' })
      pool.importObjects([event], { scope: Scope.workspace('test') })

      // Add pending — its timestamp will be Date.now() which is newer than 2026-01-02
      pool.addPending('event', 'evt-1', { name: 'Optimistic' })

      // Import server object that is newer than original but older than pending
      const serverUpdate = makeEvent({
        updatedAt: '2026-01-02T00:00:00.000Z',
        name: 'Server',
      })
      pool.importObjects([serverUpdate], { scope: Scope.workspace('test') })

      // Pending should still be there since Date.now() > 2026-01-02 timestamp
      expect(pool.hasPending('event', 'evt-1')).toBe(true)
      expect(pool.get('event', 'evt-1')?.name).toBe('Optimistic')
    })
  })

  describe('get with pending overlay', () => {
    it('returns server data when no pending updates', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent({ name: 'Original' })
      pool.importObjects([event], { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')?.name).toBe('Original')
    })

    it('merges pending updates over server data', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent({ name: 'Original', description: 'desc' })
      pool.importObjects([event], { scope: Scope.workspace('test') })

      pool.addPending('event', 'evt-1', { name: 'Pending Name' })

      const result = pool.get('event', 'evt-1')
      expect(result?.name).toBe('Pending Name')
      expect(result?.description).toBe('desc') // unchanged field preserved
    })

    it('merges multiple pending updates in order', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent({ name: 'Original' })
      pool.importObjects([event], { scope: Scope.workspace('test') })

      pool.addPending('event', 'evt-1', { name: 'First' })
      pool.addPending('event', 'evt-1', { name: 'Second' })

      expect(pool.get('event', 'evt-1')?.name).toBe('Second')
    })

    it('returns undefined for nonexistent objects', () => {
      const pool = useObjectPoolStore()
      expect(pool.get('event', 'nonexistent')).toBeUndefined()
    })
  })

  describe('addPending / removePending lifecycle', () => {
    it('addPending returns a unique pendingId', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent()
      pool.importObjects([event], { scope: Scope.workspace('test') })

      const id1 = pool.addPending('event', 'evt-1', { name: 'A' })
      const id2 = pool.addPending('event', 'evt-1', { name: 'B' })

      expect(id1).not.toBe(id2)
    })

    it('removePending rolls back a specific pending update', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent({ name: 'Original' })
      pool.importObjects([event], { scope: Scope.workspace('test') })

      const pendingId = pool.addPending('event', 'evt-1', {
        name: 'Optimistic',
      })
      expect(pool.get('event', 'evt-1')?.name).toBe('Optimistic')

      pool.removePending(pendingId)
      expect(pool.get('event', 'evt-1')?.name).toBe('Original')
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
    })

    it('removePending only removes the targeted update', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent({ name: 'Original' })
      pool.importObjects([event], { scope: Scope.workspace('test') })

      const id1 = pool.addPending('event', 'evt-1', { name: 'First' })
      pool.addPending('event', 'evt-1', { description: 'Added desc' })

      pool.removePending(id1)

      const result = pool.get('event', 'evt-1')
      expect(result?.name).toBe('Original') // rolled back
      expect(result?.description).toBe('Added desc') // still pending
      expect(pool.hasPending('event', 'evt-1')).toBe(true)
    })

    it('hasPending returns false when no pending updates exist', () => {
      const pool = useObjectPoolStore()
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
    })
  })

  describe('set', () => {
    it('inserts a new object directly', () => {
      const pool = useObjectPoolStore()
      const event = makeEvent()

      pool.set(event, { scope: Scope.workspace('test') })

      expect(pool.get('event', 'evt-1')).toEqual(event)
    })

    it('overwrites an existing object', () => {
      const pool = useObjectPoolStore()
      pool.set(makeEvent({ name: 'First' }), { scope: Scope.workspace('test') })
      pool.set(makeEvent({ name: 'Second' }), {
        scope: Scope.workspace('test'),
      })

      expect(pool.get('event', 'evt-1')?.name).toBe('Second')
    })
  })

  describe('remove', () => {
    it('removes an object from the pool', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })

      pool.remove('event', 'evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })

    it('clears pending updates for the removed object', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      pool.addPending('event', 'evt-1', { name: 'Pending' })

      pool.remove('event', 'evt-1')

      expect(pool.hasPending('event', 'evt-1')).toBe(false)
    })

    it('takes the object out of every scope and tells persistence which', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeMember()], { scope: Scope.personal() })
      pool.importObjects([makeMember()], { scope: Scope.workspace('ws-1') })
      const changes: unknown[] = []
      const listen = (change: unknown) => changes.push(change)
      onPoolChange(listen)

      pool.remove('member', 'mem-1')
      offPoolChange(listen)

      expect(pool.scopesOf('mem-1')).toEqual([])
      expect(pool.serverObjectsIn(Scope.personal())).toEqual([])
      expect(changes).toEqual([
        {
          type: 'remove',
          objectType: 'member',
          id: 'mem-1',
          scopes: [Scope.personal(), Scope.workspace('ws-1')],
        },
      ])
    })

    it('ignores an object of a type it does not know', () => {
      const pool = useObjectPoolStore()

      expect(() =>
        pool.remove('unknownType' as ObjectType, 'x-1')
      ).not.toThrow()
    })

    it('forgets that a removed object was an unconfirmed create', () => {
      const pool = useObjectPoolStore()
      pool.set(makeEvent({ id: 'temp-1' }), { isTemp: true })

      pool.remove('event', 'temp-1')

      expect(pool.isTemp('temp-1')).toBe(false)
    })

    it('leaves a removed child out of its old parent once it moves', () => {
      const pool = useObjectPoolStore()
      const scope = Scope.workspace('ws-1')
      pool.importObjects(
        [
          makeEvent({ id: 'evt-a' }),
          makeEvent({ id: 'evt-b' }),
          makeAttendance({ id: 'att-1', eventId: 'evt-a' }),
        ],
        { scope }
      )

      pool.remove('attendance', 'att-1')
      pool.importObjects([makeAttendance({ id: 'att-1', eventId: 'evt-b' })], {
        scope,
      })

      expect(pool.cascadeOf('event', 'evt-a').map((e) => e.object.id)).toEqual([
        'evt-a',
      ])
    })

    it("forgets a removed object's pending changes", () => {
      const pool = useObjectPoolStore()
      const scope = Scope.workspace('ws-1')
      pool.importObjects([makeEvent()], { scope })
      const old = pool.addPending('event', 'evt-1', { name: 'Old' })
      pool.remove('event', 'evt-1')
      pool.importObjects([makeEvent()], { scope })
      pool.addPending('event', 'evt-1', { name: 'New' })
      const version = pool.getVersion('event')

      pool.removePending(old)

      expect(pool.getVersion('event')).toBe(version)
      expect(pool.get('event', 'evt-1')?.name).toBe('New')
    })
  })

  describe('getAll', () => {
    it('returns all objects of a type', () => {
      const pool = useObjectPoolStore()
      const e1 = makeEvent({ id: 'evt-1' })
      const e2 = makeEvent({ id: 'evt-2', name: 'Second' })
      pool.importObjects([e1, e2], { scope: Scope.workspace('test') })

      const all = pool.getAll('event')
      expect(all).toHaveLength(2)
    })

    it('returns objects with pending updates merged', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      pool.addPending('event', 'evt-1', { name: 'Pending' })

      const all = pool.getAll('event')
      expect(all).toHaveLength(1)
      expect(all[0]!.name).toBe('Pending')
    })

    it('returns empty array for type with no objects', () => {
      const pool = useObjectPoolStore()
      expect(pool.getAll('event')).toEqual([])
    })

    it('returns the same array reference when nothing has changed (cache hit)', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-1' })], {
        scope: Scope.workspace('test'),
      })

      const first = pool.getAll('event')
      const second = pool.getAll('event')

      expect(second).toBe(first)
    })

    it('returns a new array reference after an import (cache miss)', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-1' })], {
        scope: Scope.workspace('test'),
      })

      const first = pool.getAll('event')

      pool.importObjects([makeEvent({ id: 'evt-2', name: 'Second' })], {
        scope: Scope.workspace('test'),
      })
      const second = pool.getAll('event')

      expect(second).not.toBe(first)
      expect(second).toHaveLength(2)
    })

    it('returns a new array reference after remove (cache miss)', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-1' })], {
        scope: Scope.workspace('test'),
      })

      const first = pool.getAll('event')
      pool.remove('event', 'evt-1')
      const second = pool.getAll('event')

      expect(second).not.toBe(first)
      expect(second).toHaveLength(0)
    })

    it('returns a new array reference after addPending (cache miss)', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-1', name: 'Original' })], {
        scope: Scope.workspace('test'),
      })

      const first = pool.getAll('event')
      pool.addPending('event', 'evt-1', { name: 'Pending' })
      const second = pool.getAll('event')

      expect(second).not.toBe(first)
      expect(second[0]!.name).toBe('Pending')
    })

    it('does not invalidate cache for an unrelated type mutation', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-1' }), makeTaskItem()], {
        scope: Scope.workspace('test'),
      })

      const eventsBefore = pool.getAll('event')

      // mutate taskItem type only
      pool.remove('taskItem', 'item-1')

      const eventsAfter = pool.getAll('event')
      expect(eventsAfter).toBe(eventsBefore)
    })
  })

  describe('findBy', () => {
    it('finds an object by a field value', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent({ id: 'evt-1', userId: 'user-a' }),
          makeEvent({ id: 'evt-2', userId: 'user-b' }),
        ],
        { scope: Scope.workspace('test') }
      )

      const found = pool.findBy('event', 'userId', 'user-b')
      expect(found?.id).toBe('evt-2')
    })

    it('returns undefined when no match', () => {
      const pool = useObjectPoolStore()
      expect(pool.findBy('event', 'userId', 'nope')).toBeUndefined()
    })
  })

  describe('getServer', () => {
    it('returns raw server data without pending overlay', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Server Name' })], {
        scope: Scope.workspace('test'),
      })
      pool.addPending('event', 'evt-1', { name: 'Pending' })

      const server = pool.getServer('event', 'evt-1')
      expect(server?.name).toBe('Server Name')
    })

    it('returns undefined for nonexistent objects', () => {
      const pool = useObjectPoolStore()
      expect(pool.getServer('event', 'nope')).toBeUndefined()
    })
  })

  describe('replaceObjects', () => {
    it('replaces all pool data with the given objects', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [makeEvent({ id: 'evt-1' }), makeEvent({ id: 'evt-2' })],
        { scope: Scope.workspace('test') }
      )

      pool.replaceScope(Scope.workspace('test'), [
        makeEvent({ id: 'evt-3', name: 'New' }),
      ])

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.get('event', 'evt-2')).toBeUndefined()
      expect(pool.get('event', 'evt-3')?.name).toBe('New')
    })

    it('preserves pending updates newer than server data', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      pool.addPending('event', 'evt-1', { name: 'Pending' })

      // Replace with server data that has an old updatedAt
      pool.replaceScope(Scope.workspace('test'), [makeEvent()])

      // Pending update was created at Date.now() which is after 2026-01-01,
      // so it should be preserved
      expect(pool.hasPending('event', 'evt-1')).toBe(true)
    })

    it('[SYNC-G-402] preserves temp objects absent from server payload (queued create)', () => {
      const pool = useObjectPoolStore()
      // Simulate an optimistic create: object inserted directly via set(),
      // no server confirmation yet (create command still in queue)
      const tempEvent = makeEvent({ id: 'temp-1', name: 'Temp Event' })
      pool.set(tempEvent, { scope: Scope.workspace('test'), isTemp: true })

      // Full sync arrives — server does not know about temp-1 yet
      const serverEvent = makeEvent({ id: 'evt-2', name: 'Server Event' })
      pool.replaceScope(Scope.workspace('test'), [serverEvent])

      // Temp object must survive the sync so it stays visible in the UI
      expect(pool.get('event', 'temp-1')?.name).toBe('Temp Event')
      // Server object is present
      expect(pool.get('event', 'evt-2')?.name).toBe('Server Event')
    })

    it('[SYNC-G-304] forgets a temp object whose create a whole load includes and leaves unconfirmed: deleted since', async () => {
      const pool = useObjectPoolStore()
      const scope = Scope.workspace('test')
      for (const id of ['unsent', 'processed', 'later']) {
        pool.set(makeEvent({ id }), { scope, isTemp: true })
      }
      pool.markTempSent('processed', 4)
      pool.markTempSent('later', 5)

      pool.replaceScope(scope, [])
      pool.forgetProcessedCreates(scope, 4)

      expect(
        pool
          .getAll('event')
          .map((event) => event.id)
          .sort()
      ).toEqual(['later', 'unsent'])
    })

    it('[SYNC-G-304] forgets only creates in the scope that loaded', async () => {
      const pool = useObjectPoolStore()
      pool.set(makeEvent({ id: 'elsewhere' }), {
        scope: Scope.workspace('other'),
        isTemp: true,
      })
      pool.markTempSent('elsewhere', 4)

      pool.forgetProcessedCreates(Scope.workspace('test'), 4)

      expect(pool.get('event', 'elsewhere')).toBeDefined()
    })

    it('[SYNC-G-304] leaves no unconfirmed work behind for a temp object it drops', async () => {
      const pool = useObjectPoolStore()
      const scope = Scope.workspace('test')
      pool.set(makeEvent({ id: 'processed' }), { scope, isTemp: true })
      pool.markTempSent('processed', 4)

      pool.replaceScope(scope, [])
      pool.forgetProcessedCreates(scope, 4)

      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-304] tells what shows the objects when it forgets one', () => {
      const pool = useObjectPoolStore()
      const scope = Scope.workspace('test')
      pool.set(makeEvent({ id: 'processed' }), { scope, isTemp: true })
      pool.markTempSent('processed', 4)
      const version = pool.getVersion('event')

      pool.forgetProcessedCreates(scope, 4)

      expect(pool.getVersion('event')).not.toBe(version)
    })

    it('[SYNC-G-304] numbering an object that is no temp leaves no unconfirmed work', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'answered' })], {
        scope: Scope.workspace('test'),
      })

      pool.markTempSent('answered', 4)

      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-304] numbers only a temp mark it has: a create the server answered is no temp', async () => {
      const pool = useObjectPoolStore()
      const scope = Scope.workspace('test')
      pool.set(makeEvent({ id: 'answered' }), { scope })

      pool.markTempSent('answered', 4)
      pool.replaceScope(scope, [makeEvent({ id: 'answered' })])
      pool.forgetProcessedCreates(scope, 4)

      expect(pool.get('event', 'answered')).toBeDefined()
    })

    it('[SYNC-G-402] keeps the queued changes on a temp object it preserves', () => {
      const pool = useObjectPoolStore()
      const tempEvent = makeEvent({ id: 'temp-1', name: 'Temp Event' })
      pool.set(tempEvent, { scope: Scope.workspace('test'), isTemp: true })
      pool.addPending('event', 'temp-1', { name: 'Renamed' })

      pool.replaceScope(Scope.workspace('test'), [makeEvent({ id: 'evt-2' })])

      expect(pool.get('event', 'temp-1')?.name).toBe('Renamed')
    })

    it('removes server-imported objects that are absent from the server payload', () => {
      const pool = useObjectPoolStore()
      // Object confirmed by server (imported normally, not a temp)
      pool.importObjects([makeEvent({ id: 'evt-old' })], {
        scope: Scope.workspace('test'),
      })

      // Full sync omits evt-old (deleted server-side)
      pool.replaceScope(Scope.workspace('test'), [
        makeEvent({ id: 'evt-new', name: 'New' }),
      ])

      expect(pool.get('event', 'evt-old')).toBeUndefined()
      expect(pool.get('event', 'evt-new')?.name).toBe('New')
    })

    it('does not re-insert a temp object once the server confirms it', () => {
      const pool = useObjectPoolStore()
      const tempEvent = makeEvent({
        id: 'temp-1',
        name: 'Temp Event',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })
      pool.set(tempEvent, { scope: Scope.workspace('test'), isTemp: true })

      // Server now includes it (create command was executed)
      const confirmedEvent = makeEvent({
        id: 'temp-1',
        name: 'Confirmed',
        updatedAt: '2026-01-02T00:00:00.000Z',
      })
      pool.replaceScope(Scope.workspace('test'), [confirmedEvent])

      // Server version wins — temp is replaced, not duplicated or reverted
      expect(pool.get('event', 'temp-1')?.name).toBe('Confirmed')
    })

    it('does not preserve a temp object after cascadeRemove', () => {
      const pool = useObjectPoolStore()
      const tempEvent = makeEvent({ id: 'temp-1', name: 'Temp Event' })
      pool.set(tempEvent, { scope: Scope.workspace('test'), isTemp: true })

      // User cancels / error path removes the temp object
      pool.cascadeRemove('event', 'temp-1')

      // Full sync — temp-1 should not reappear
      pool.replaceScope(Scope.workspace('test'), [makeEvent({ id: 'evt-2' })])
      expect(pool.get('event', 'temp-1')).toBeUndefined()
    })

    it('[SYNC-G-307] applies a large payload in one step', () => {
      const pool = useObjectPoolStore()
      const events = Array.from({ length: 1200 }, (_, i) =>
        makeEvent({ id: `evt-${i}`, name: `Event ${i}` })
      )

      pool.replaceScope(Scope.workspace('test'), events)

      expect(pool.get('event', 'evt-0')?.name).toBe('Event 0')
      expect(pool.get('event', 'evt-1199')?.name).toBe('Event 1199')
    })

    // The workspace sync's copy of a multi-scope object (own member row)
    // carries viewer permissions the personal copy lacks, at the same
    // updatedAt. The insert guard must let that copy through — same rule as
    // importObjects' upgradesPermissions.
    it('upgrades a same-version surviving object with permissions', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeMember()], { scope: Scope.personal() })

      pool.replaceScope(Scope.workspace('test'), [
        makeMember({ permissions: { member: ['update'] } }),
      ])

      expect(pool.get('member', 'mem-1')?.permissions).toEqual({
        member: ['update'],
      })
    })

    // A reset after the user's role changed: the workspace row didn't
    // change, so it comes at the same updatedAt, but with the permissions
    // of the new role. It lives in the personal scope too, so it survives
    // the clear.
    it("[SYNC-G-702] takes a reset's permissions over a same-version surviving copy's", () => {
      const pool = useObjectPoolStore()
      const asAdmin = makeMember({ permissions: { member: ['update'] } })
      pool.importObjects([asAdmin], { scope: Scope.personal() })
      pool.importObjects([asAdmin], { scope: Scope.workspace('test') })

      pool.replaceScope(Scope.workspace('test'), [
        makeMember({ permissions: { member: [] } }),
      ])

      expect(pool.get('member', 'mem-1')?.permissions).toEqual({ member: [] })
    })

    // The personal scope brought a newer copy of the user's own membership
    // before the workspace's reset arrived
    it('[SYNC-G-702] keeps a newer surviving copy over an older reset with permissions', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeMember({
            role: 'admin',
            updatedAt: '2026-02-01T00:00:00.000Z',
          }),
        ],
        { scope: Scope.personal() }
      )

      pool.replaceScope(Scope.workspace('test'), [
        makeMember({ role: 'member', permissions: { member: [] } }),
      ])

      expect(pool.get('member', 'mem-1')?.role).toBe('admin')
    })

    it("[SYNC-G-702] keeps a surviving copy's permissions over a same-version reset without any", () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [makeMember({ permissions: { member: ['update'] } })],
        {
          scope: Scope.workspace('test'),
        }
      )
      pool.importObjects([makeMember()], { scope: Scope.personal() })

      pool.replaceScope(Scope.personal(), [makeMember()])

      expect(pool.get('member', 'mem-1')?.permissions).toEqual({
        member: ['update'],
      })
    })
  })

  describe('clearScope', () => {
    it('removes every object that lived only in the cleared scope', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent(), makeTaskItem()], {
        scope: Scope.workspace('A'),
      })

      pool.clearScope(Scope.workspace('A'))

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.get('taskItem', 'item-1')).toBeUndefined()
    })

    it('leaves objects in other scopes alone', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-A' })], {
        scope: Scope.workspace('A'),
      })
      pool.importObjects([makeEvent({ id: 'evt-B' })], {
        scope: Scope.workspace('B'),
      })

      pool.clearScope(Scope.workspace('A'))

      expect(pool.get('event', 'evt-A')).toBeUndefined()
      expect(pool.get('event', 'evt-B')).toBeDefined()
    })

    it('keeps multi-scope objects when only one of their scopes is cleared', () => {
      const pool = useObjectPoolStore()
      const ownMember = makeMember({ userId: 'user-1' })
      // The user's own member row is delivered on both the workspace channel
      // (for the team view) and the personal channel (for cross-workspace
      // visibility), so it ends up tagged with both scopes.
      pool.importObjects([ownMember], { scope: Scope.workspace('A') })
      pool.importObjects([ownMember], { scope: Scope.personal() })

      pool.clearScope(Scope.workspace('A'))

      expect(pool.get('member', ownMember.id)).toEqual(ownMember)
      expect(pool.scopesOf(ownMember.id)).toEqual([Scope.personal()])
    })

    it('clears pending updates only when the underlying object is removed', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('A') })
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('B') })
      pool.addPending('event', 'evt-1', { name: 'A' })
      pool.addPending('taskItem', 'item-1', { content: 'B' })

      pool.clearScope(Scope.workspace('A'))

      // The event was only in workspace:A and is gone, so its pending update
      // dies with it. The taskItem lives in a different scope, untouched.
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(pool.hasPending('taskItem', 'item-1')).toBe(true)
    })
  })

  describe('replaceScope', () => {
    it('replaces only the named scope; other scopes are untouched', async () => {
      const pool = useObjectPoolStore()
      const wsA = makeWorkspace({ id: 'ws-A', name: 'A' })
      const wsB = makeWorkspace({ id: 'ws-B', name: 'B' })
      pool.importObjects([wsA, wsB], { scope: Scope.personal() })

      // A workspace full-sync arrives for workspace:A's scope, carrying just
      // ws-A's data. The personal scope (which holds both workspace rows) is
      // not affected — both workspaces still appear in the pool.
      pool.replaceScope(Scope.workspace('A'), [makeEvent({ id: 'evt-1' })])

      expect(pool.get('workspace', 'ws-A')).toBeDefined()
      expect(pool.get('workspace', 'ws-B')).toBeDefined()
    })

    it('keeps multi-scope objects when only one of their scopes is replaced', async () => {
      const pool = useObjectPoolStore()
      const ownInA = makeMember({
        id: 'mem-a',
        workspaceId: 'ws-A',
        userId: 'user-1',
      })
      pool.importObjects([ownInA], { scope: Scope.personal() })
      pool.importObjects([ownInA], { scope: Scope.workspace('A') })

      // Replacing workspace:A with an empty payload removes the row from
      // workspace:A's scope but leaves it in `personal`.
      pool.replaceScope(Scope.workspace('A'), [])

      expect(pool.get('member', 'mem-a')).toBeDefined()
      expect(pool.scopesOf('mem-a')).toEqual([Scope.personal()])
    })

    it('drops objects whose only scope is replaced and not re-listed', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [makeEvent({ id: 'gone' }), makeEvent({ id: 'kept' })],
        { scope: Scope.workspace('A') }
      )

      pool.replaceScope(Scope.workspace('A'), [makeEvent({ id: 'kept' })])

      expect(pool.get('event', 'gone')).toBeUndefined()
      expect(pool.get('event', 'kept')).toBeDefined()
    })

    it('clears pending updates for objects dropped by the replace', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'gone' })], {
        scope: Scope.workspace('A'),
      })
      pool.addPending('event', 'gone', { name: 'Optimistic' })
      expect(pool.hasPending('event', 'gone')).toBe(true)

      // Server replay no longer lists 'gone' — drop both the object and any
      // pending overlay so the pending update can't linger as a zombie.
      pool.replaceScope(Scope.workspace('A'), [])

      expect(pool.get('event', 'gone')).toBeUndefined()
      expect(pool.hasPending('event', 'gone')).toBe(false)
    })
  })

  describe('markTemp', () => {
    // Cache-hydrated optimistic creates arrive unmarked (tempObjectIds is
    // in-memory); re-marking them keeps reconciliation full syncs from
    // dropping objects whose create command is still queued.
    it('lets a cache-hydrated optimistic object survive replaceScope', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'temp-1' })], {
        scope: Scope.workspace('A'),
      })

      pool.markTemp('temp-1')
      pool.replaceScope(Scope.workspace('A'), [])

      expect(pool.get('event', 'temp-1')).toBeDefined()
    })
  })

  describe('an object whose deletion waits', () => {
    const wsA = Scope.workspace('A')
    const newer = makeEvent({
      name: 'Newer',
      updatedAt: '2026-02-01T00:00:00.000Z',
    })
    const newest = makeEvent({
      name: 'Newest',
      updatedAt: '2026-03-01T00:00:00.000Z',
    })

    const removed = [{ object: makeEvent(), scopes: [wsA] }]

    function poolWithDeleted() {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: wsA })
      pool.hide([makeEvent()])
      return pool
    }

    it('is hidden, whatever the server or the cache brings of it', () => {
      const pool = poolWithDeleted()
      expect(pool.getAll('event')).toEqual([])

      pool.importObjects([newer], { scope: wsA })
      expect(pool.get('event', 'evt-1')).toBeUndefined()
      pool.importObjects([newer], { scope: wsA, fromCache: true })
      expect(pool.get('event', 'evt-1')).toBeUndefined()
      pool.replaceScope(wsA, [newest])
      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.getServer('event', 'evt-1')).toEqual(newest)
    })

    it('comes back in its latest version, in every scope it came in', () => {
      const pool = poolWithDeleted()
      pool.importObjects([newest], { scope: wsA })
      pool.importObjects([newer], { scope: Scope.personal() })
      expect(pool.getAll('event')).toEqual([])

      pool.unhide(['evt-1'])

      expect(pool.getAll('event')).toEqual([newest])
      expect(pool.scopesOf('evt-1')).toEqual([wsA, Scope.personal()])
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('comes back with the permissions of the latest whole load', () => {
      const pool = poolWithDeleted()
      const mayNot = makeEvent({ permissions: { delete: { allowed: false } } })
      pool.replaceScope(wsA, [
        makeEvent({ permissions: { delete: { allowed: true } } }),
      ])
      pool.replaceScope(wsA, [mayNot])

      pool.unhide(['evt-1'])

      expect(pool.get('event', 'evt-1')).toEqual(mayNot)
    })

    it.each([
      ['a whole load without it', 'replace'],
      ['losing its workspace', 'forget'],
      ['its deletion in an answer', 'remove'],
    ])('stays away after %s', (_, how) => {
      const pool = poolWithDeleted()

      if (how === 'replace') {
        pool.replaceScope(wsA, [])
      } else if (how === 'forget') {
        pool.forgetScope(wsA)
      } else {
        pool.remove('event', 'evt-1')
      }
      pool.unhide(['evt-1'])

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it.each([
      ['a change', 'merge'],
      ['a whole load', 'replace'],
    ] as const)(
      'shows again when the server sends it in %s after accepting the deletion',
      (_, kind) => {
        const pool = poolWithDeleted()
        pool.acceptDeletion(removed)
        pool.importObjects([makeEvent()], { scope: wsA, fromCache: true })
        expect(pool.get('event', 'evt-1')).toBeUndefined()

        pool.applyUpdate(wsA, { kind, objects: [makeEvent()] })

        expect(pool.getAll('event')).toEqual([makeEvent()])
        expect(pool.hasUnconfirmedWork()).toBe(false)
      }
    )

    it('stays hidden while its deletion is queued or being confirmed', () => {
      const pool = poolWithDeleted()

      pool.retainHidden(new Set(['evt-1']))
      expect(pool.getAll('event')).toEqual([])
      pool.importObjects([newer], { scope: wsA })
      pool.acceptDeletion(removed)
      pool.retainHidden(new Set())
      expect(pool.getAll('event')).toEqual([])
    })

    it('goes once the server accepts its deletion, unless a newer version arrived meanwhile', () => {
      const pool = poolWithDeleted()
      pool.hide([makeEvent({ id: 'evt-2' })])
      pool.importObjects(
        [makeEvent({ id: 'evt-2' }), makeEvent({ id: 'not-hidden' })],
        { scope: wsA }
      )
      pool.importObjects([newer], { scope: wsA })

      pool.acceptDeletion(
        ['evt-1', 'evt-2', 'not-hidden'].map((id) => ({
          object: makeEvent({ id }),
          scopes: [wsA],
        }))
      )

      expect(pool.getServer('event', 'evt-1')).toEqual(newer)
      expect(pool.getServer('event', 'evt-2')).toBeUndefined()
      expect(pool.getAll('event').map(({ id }) => id)).toEqual(['not-hidden'])
      expect(pool.hasUnconfirmedWork()).toBe(true)
    })

    it('leaves what depends on other types alone when nothing new is hidden', () => {
      const pool = poolWithDeleted()
      const version = pool.getVersion('event')

      pool.hide([makeEvent()])

      expect(pool.getVersion('event')).toBe(version)
    })

    it('shows when its deletion is no longer queued', () => {
      const pool = poolWithDeleted()

      pool.retainHidden(new Set())

      expect(pool.getAll('event')).toHaveLength(1)
    })

    it('is not part of what deleting its parent takes along', () => {
      const pool = useObjectPoolStore()
      const attendance = makeAttendance({ eventId: 'evt-1' })
      pool.importObjects([makeEvent(), attendance], { scope: wsA })
      pool.hide([attendance])

      const removed = pool.cascadeOf('event', 'evt-1')
      expect(removed.map(({ object }) => object.id)).toEqual(['evt-1'])

      pool.cascadeRemove('event', 'evt-1')
      expect(pool.getServer('attendance', attendance.id)).toBeUndefined()
    })
  })

  describe('getVersion', () => {
    it('returns 0 for an untouched type', () => {
      const pool = useObjectPoolStore()
      expect(pool.getVersion('event')).toBe(0)
    })

    it('increments only the affected type when an object is imported', () => {
      const pool = useObjectPoolStore()
      const eventVersionBefore = pool.getVersion('event')
      const taskItemVersionBefore = pool.getVersion('taskItem')

      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })

      expect(pool.getVersion('event')).toBe(eventVersionBefore + 1)
      // Unrelated type must not be bumped
      expect(pool.getVersion('taskItem')).toBe(taskItemVersionBefore)
    })

    it('increments only the affected type when an object is set', () => {
      const pool = useObjectPoolStore()
      const taskItemVersionBefore = pool.getVersion('taskItem')

      pool.set(makeEvent(), { scope: Scope.workspace('test') })

      expect(pool.getVersion('taskItem')).toBe(taskItemVersionBefore)
    })

    it('increments only the affected type when an object is removed', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      const taskItemVersionBefore = pool.getVersion('taskItem')

      pool.remove('event', 'evt-1')

      expect(pool.getVersion('taskItem')).toBe(taskItemVersionBefore)
    })
  })

  describe('$reset', () => {
    it('clears all objects and pending updates', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      pool.addPending('event', 'evt-1', { name: 'Pending' })

      pool.$reset()

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
    })

    it('[SYNC-G-106] [SYNC-G-305] lists nothing of what it held, and tells what read it', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      expect(pool.getAll('event')).toHaveLength(1)
      const events = computed(() => pool.getAll('event'))
      expect(events.value).toHaveLength(1)

      pool.$reset()

      expect(events.value).toEqual([])
      expect(pool.getAll('event')).toEqual([])
    })
  })

  describe('cascadeRemove', () => {
    it('removes the object itself', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })

    it('takes the revert of an expense along, once', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          makeExpense({ id: 'dinner' }),
          makeExpense({ id: 'revert', revertsExpenseId: 'dinner' }),
          makeExpense({ id: 'hotel' }),
        ],
        { scope: Scope.workspace('test') }
      )

      const idsWith = (type: 'event' | 'expense', id: string) =>
        pool.cascadeOf(type, id).map(({ object }) => object.id)

      expect(idsWith('expense', 'dinner')).toEqual(['dinner', 'revert'])
      expect(idsWith('event', 'evt-1').sort()).toEqual([
        'dinner',
        'evt-1',
        'hotel',
        'revert',
      ])
    })

    it('removes deeply nested children in a single pass', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          makeDatePoll(),
          makeDateRange(),
          makeVote(),
          makeVote({ id: 'vote-2' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.get('datePoll', 'poll-1')).toBeUndefined()
      expect(pool.get('dateRange', 'dr-1')).toBeUndefined()
      expect(pool.get('vote', 'vote-1')).toBeUndefined()
      expect(pool.get('vote', 'vote-2')).toBeUndefined()
    })

    it('only removes children belonging to the deleted parent', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent({ id: 'evt-1' }),
          makeEvent({ id: 'evt-2' }),
          makeDatePoll({ id: 'poll-1', eventId: 'evt-1' }),
          makeDatePoll({ id: 'poll-2', eventId: 'evt-2' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('datePoll', 'poll-1')).toBeUndefined()
      expect(pool.get('datePoll', 'poll-2')).toBeDefined()
      expect(pool.get('event', 'evt-2')).toBeDefined()
    })

    it('bumps the version exactly once per affected type regardless of child count', () => {
      const pool = useObjectPoolStore()
      // 1 event → 1 datePoll → 3 dateRanges → 2 votes each = 8 total objects
      pool.importObjects(
        [
          makeEvent(),
          makeDatePoll(),
          makeDateRange({ id: 'dr-1', datePollId: 'poll-1' }),
          makeDateRange({ id: 'dr-2', datePollId: 'poll-1' }),
          makeDateRange({ id: 'dr-3', datePollId: 'poll-1' }),
          makeVote({ id: 'vote-1', dateRangeId: 'dr-1' }),
          makeVote({ id: 'vote-2', dateRangeId: 'dr-1' }),
          makeVote({ id: 'vote-3', dateRangeId: 'dr-2' }),
          makeVote({ id: 'vote-4', dateRangeId: 'dr-2' }),
        ],
        { scope: Scope.workspace('test') }
      )

      const pollVersionBefore = pool.getVersion('datePoll')
      const dateRangeVersionBefore = pool.getVersion('dateRange')
      const voteVersionBefore = pool.getVersion('vote')
      // Types not involved should not change
      const taskItemVersionBefore = pool.getVersion('taskItem')

      pool.cascadeRemove('event', 'evt-1')

      // Each affected type version should increment by exactly 1 (one change)
      expect(pool.getVersion('datePoll')).toBe(pollVersionBefore + 1)
      expect(pool.getVersion('dateRange')).toBe(dateRangeVersionBefore + 1)
      expect(pool.getVersion('vote')).toBe(voteVersionBefore + 1)
      // Unaffected types must not be bumped
      expect(pool.getVersion('taskItem')).toBe(taskItemVersionBefore)
    })

    it('clears pending updates for removed objects', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent(), makeDatePoll()], {
        scope: Scope.workspace('test'),
      })
      pool.addPending('datePoll', 'poll-1', {
        deadline: '2099-01-01T00:00:00.000Z',
      })

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.hasPending('datePoll', 'poll-1')).toBe(false)
    })

    it('handles cascading a nonexistent object without throwing', () => {
      const pool = useObjectPoolStore()

      expect(() => pool.cascadeRemove('event', 'nonexistent')).not.toThrow()
    })

    it('fully removes a multi-scope object across every scope it lived in', () => {
      // A delete signal means the entity is gone from the system, not from
      // one channel. The realistic case is the user's own member row being
      // deleted (they were removed from a workspace) — it lives in both
      // `personal` and `workspace:A`, and either channel's delete should
      // clean up both. We lock this in here so a future scope-gating
      // refactor doesn't accidentally leave a stale copy behind in one
      // scope with no future signal scheduled to clean it up.
      const pool = useObjectPoolStore()
      const ownMember = makeMember({ userId: 'user-1' })
      pool.importObjects([ownMember], { scope: Scope.workspace('A') })
      pool.importObjects([ownMember], { scope: Scope.personal() })
      expect(pool.scopesOf(ownMember.id).sort()).toEqual([
        Scope.personal(),
        Scope.workspace('A'),
      ])

      pool.cascadeRemove('member', ownMember.id)

      expect(pool.get('member', ownMember.id)).toBeUndefined()
      expect(pool.scopesOf(ownMember.id)).toEqual([])
    })

    it('removes event and its attendances', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          makeAttendance({ id: 'r1', eventId: 'evt-1' }),
          makeAttendance({ id: 'r2', eventId: 'evt-1', userId: 'user-2' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.get('attendance', 'r1')).toBeUndefined()
      expect(pool.get('attendance', 'r2')).toBeUndefined()
    })

    it('removes event and its expenses with their participants', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          makeExpense({ id: 'exp-1', eventId: 'evt-1' }),
          makeExpenseParticipant({ id: 'ep-1', expenseId: 'exp-1' }),
          makeExpenseParticipant({ id: 'ep-2', expenseId: 'exp-1' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.get('expense', 'exp-1')).toBeUndefined()
      expect(pool.get('expenseParticipant', 'ep-1')).toBeUndefined()
      expect(pool.get('expenseParticipant', 'ep-2')).toBeUndefined()
    })

    it('removes event and its settlements with their transfers', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          makeSettlement({ id: 'settlement-1', eventId: 'evt-1' }),
          makeSettlementTransfer({ id: 't1', settlementId: 'settlement-1' }),
          makeSettlementTransfer({ id: 't2', settlementId: 'settlement-1' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.get('settlement', 'settlement-1')).toBeUndefined()
      expect(pool.get('settlementTransfer', 't1')).toBeUndefined()
      expect(pool.get('settlementTransfer', 't2')).toBeUndefined()
    })

    it('removes event and its choreRoster, chores, and assignments', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          makeChoreRoster({ id: 'roster-1', eventId: 'evt-1' }),
          makeChore({ id: 'chore-1', choreRosterId: 'roster-1' }),
          makeChoreAssignment({ id: 'assign-1', choreId: 'chore-1' }),
          makeChoreAssignment({ id: 'assign-2', choreId: 'chore-1' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(pool.get('choreRoster', 'roster-1')).toBeUndefined()
      expect(pool.get('chore', 'chore-1')).toBeUndefined()
      expect(pool.get('choreAssignment', 'assign-1')).toBeUndefined()
      expect(pool.get('choreAssignment', 'assign-2')).toBeUndefined()
    })

    it('removes settlement and its transfers when settlement is deleted directly', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeSettlement(),
          makeSettlementTransfer({ id: 't1', settlementId: 'settlement-1' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('settlement', 'settlement-1')

      expect(pool.get('settlement', 'settlement-1')).toBeUndefined()
      expect(pool.get('settlementTransfer', 't1')).toBeUndefined()
    })

    it('removes choreRoster, chores, and assignments when roster is deleted directly', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeChoreRoster(),
          makeChore({ id: 'c1', choreRosterId: 'roster-1' }),
          makeChore({ id: 'c2', choreRosterId: 'roster-1' }),
          makeChoreAssignment({ id: 'a1', choreId: 'c1' }),
          makeChoreAssignment({ id: 'a2', choreId: 'c2' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('choreRoster', 'roster-1')

      expect(pool.get('choreRoster', 'roster-1')).toBeUndefined()
      expect(pool.get('chore', 'c1')).toBeUndefined()
      expect(pool.get('chore', 'c2')).toBeUndefined()
      expect(pool.get('choreAssignment', 'a1')).toBeUndefined()
      expect(pool.get('choreAssignment', 'a2')).toBeUndefined()
    })

    it('removes expense and its participants when expense is deleted directly', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeExpense(),
          makeExpenseParticipant({ id: 'ep-1', expenseId: 'exp-1' }),
          makeExpenseParticipant({ id: 'ep-2', expenseId: 'exp-1' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('expense', 'exp-1')

      expect(pool.get('expense', 'exp-1')).toBeUndefined()
      expect(pool.get('expenseParticipant', 'ep-1')).toBeUndefined()
      expect(pool.get('expenseParticipant', 'ep-2')).toBeUndefined()
    })

    it('removes taskList and its items', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskList(),
          makeTaskItem({ id: 'i1', taskListId: 'list-1' }),
          makeTaskItem({ id: 'i2', taskListId: 'list-1' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('taskList', 'list-1')

      expect(pool.get('taskList', 'list-1')).toBeUndefined()
      expect(pool.get('taskItem', 'i1')).toBeUndefined()
      expect(pool.get('taskItem', 'i2')).toBeUndefined()
    })

    it('does not remove sibling objects belonging to a different parent', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent({ id: 'evt-1' }),
          makeEvent({ id: 'evt-2' }),
          makeAttendance({ id: 'r1', eventId: 'evt-1' }),
          makeAttendance({ id: 'r2', eventId: 'evt-2' }),
          makeExpense({ id: 'e1', eventId: 'evt-1' }),
          makeExpense({ id: 'e2', eventId: 'evt-2' }),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('event', 'evt-2')).toBeDefined()
      expect(pool.get('attendance', 'r2')).toBeDefined()
      expect(pool.get('expense', 'e2')).toBeDefined()
      expect(pool.get('attendance', 'r1')).toBeUndefined()
      expect(pool.get('expense', 'e1')).toBeUndefined()
    })

    it('removes all children across every cascade chain in one event deletion', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          // Poll chain
          makeDatePoll(),
          makeDateRange(),
          makeVote(),
          // RSVP
          makeAttendance(),
          // Expense chain
          makeExpense(),
          makeExpenseParticipant(),
          // Settlement chain
          makeSettlement(),
          makeSettlementTransfer(),
          // Chore chain
          makeChoreRoster(),
          makeChore(),
          makeChoreAssignment(),
        ],
        { scope: Scope.workspace('test') }
      )

      pool.cascadeRemove('event', 'evt-1')

      const types = [
        'event',
        'datePoll',
        'dateRange',
        'vote',
        'attendance',
        'expense',
        'expenseParticipant',
        'settlement',
        'settlementTransfer',
        'choreRoster',
        'chore',
        'choreAssignment',
      ] as const
      for (const type of types) {
        expect(pool.getAll(type)).toHaveLength(0)
      }
    })

    it('keeps reverse index consistent after remove so re-added children are found', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent(),
          makeAttendance({ id: 'r1', eventId: 'evt-1' }),
          makeAttendance({ id: 'r2', eventId: 'evt-1' }),
        ],
        { scope: Scope.workspace('test') }
      )

      // Remove one child and re-add it
      pool.remove('attendance', 'r1')
      pool.importObjects([makeAttendance({ id: 'r1', eventId: 'evt-1' })], {
        scope: Scope.workspace('test'),
      })

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('attendance', 'r1')).toBeUndefined()
      expect(pool.get('attendance', 'r2')).toBeUndefined()
    })

    it('keeps reverse index consistent after set so children added via set are cascaded', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      pool.set(makeAttendance({ id: 'r1', eventId: 'evt-1' }), {
        scope: Scope.workspace('test'),
      })
      pool.set(makeAttendance({ id: 'r2', eventId: 'evt-1' }), {
        scope: Scope.workspace('test'),
      })

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('attendance', 'r1')).toBeUndefined()
      expect(pool.get('attendance', 'r2')).toBeUndefined()
    })

    it('rebuilds reverse index correctly after replaceObjects', async () => {
      const pool = useObjectPoolStore()
      // First populate with some objects
      pool.importObjects(
        [
          makeEvent({ id: 'evt-old' }),
          makeAttendance({ id: 'r-old', eventId: 'evt-old' }),
        ],
        { scope: Scope.workspace('test') }
      )

      // Replace with a different set
      pool.replaceScope(Scope.workspace('test'), [
        makeEvent({ id: 'evt-1' }),
        makeAttendance({ id: 'r1', eventId: 'evt-1' }),
        makeAttendance({ id: 'r2', eventId: 'evt-1' }),
      ])

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('attendance', 'r1')).toBeUndefined()
      expect(pool.get('attendance', 'r2')).toBeUndefined()
      // Old objects should be gone from the replace
      expect(pool.get('attendance', 'r-old')).toBeUndefined()
    })

    it('handles large numbers of children with O(1) index — all children removed', () => {
      const pool = useObjectPoolStore()
      const childCount = 200
      const children = Array.from({ length: childCount }, (_, i) =>
        makeAttendance({ id: `r${i}`, eventId: 'evt-1' })
      )
      pool.importObjects([makeEvent(), ...children], {
        scope: Scope.workspace('test'),
      })

      pool.cascadeRemove('event', 'evt-1')

      expect(pool.getAll('attendance')).toHaveLength(0)
    })
  })

  describe('reactivity', () => {
    const scope = Scope.workspace('test')

    // Vue would track every field of every object, on top of the versions
    it.each([
      ['as it came', makeTaskItem()],
      ['also when a component handed it over', reactive(makeTaskItem())],
    ])('hands out plain objects, %s', (_how, item) => {
      const pool = useObjectPoolStore()
      pool.importObjects([item], { scope })

      expect(isReactive(pool.get('taskItem', 'item-1'))).toBe(false)
      expect(isReactive(pool.getAll('taskItem')[0])).toBe(false)
      expect(isReactive(pool.getServer('taskItem', 'item-1'))).toBe(false)
    })

    it("follows the server's copy of an object", () => {
      const pool = useObjectPoolStore()
      const title = computed(() => pool.getServer('event', 'evt-1')?.name)
      expect(title.value).toBeUndefined()

      pool.importObjects([makeEvent({ name: 'A' })], { scope })
      expect(title.value).toBe('A')

      pool.remove('event', 'evt-1')
      expect(title.value).toBeUndefined()
    })

    // An object without a time makes the pool fail on it
    const broken = makeEvent({ id: 'evt-2', updatedAt: null as never })

    it('shows what applied of a batch that failed halfway', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-2' })], { scope })
      const names = computed(() => pool.getAll('event').map((e) => e.id))
      expect(names.value).toEqual(['evt-2'])

      expect(() =>
        pool.importObjects([makeEvent(), broken], { scope })
      ).toThrow()

      expect(names.value).toEqual(['evt-2', 'evt-1'])
    })

    it('stops showing what a replace dropped before it failed', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-2' })], {
        scope: Scope.personal(),
      })
      pool.importObjects([makeEvent({ id: 'evt-2' }), makeVote()], { scope })
      const votes = computed(() => pool.getAll('vote').length)
      expect(votes.value).toBe(1)

      expect(() => pool.replaceScope(scope, [broken])).toThrow()

      expect(votes.value).toBe(0)
    })

    it('[SYNC-G-307] shows a message in one step, with all it deletes', () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [makeEvent({ id: 'evt-1' }), makeEvent({ id: 'evt-2' })],
        { scope }
      )
      const seen: string[][] = []
      watchEffect(
        () => {
          seen.push(pool.getAll('event').map((e) => e.id))
        },
        { flush: 'sync' }
      )

      pool.applyUpdate(scope, {
        kind: 'merge',
        objects: [makeEvent({ id: 'evt-3' })],
        deleted: [
          { objectType: 'event', id: 'evt-1' },
          { objectType: 'event', id: 'evt-2' },
        ],
      })

      expect(seen).toEqual([['evt-1', 'evt-2'], ['evt-3']])
    })

    it('stops following an object once its deletion is accepted', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope })
      const removed = pool.cascadeOf('event', 'evt-1')
      pool.hide([makeEvent()])
      const held = computed(() => pool.getServer('event', 'evt-1')?.id)
      expect(held.value).toBe('evt-1')

      pool.acceptDeletion(removed)

      expect(held.value).toBeUndefined()
    })

    it('tells listeners of plain objects, which IndexedDB can store', () => {
      const pool = useObjectPoolStore()
      const told: unknown[] = []
      const listen = (change: PoolChange) => {
        if (change.type === 'import') told.push(...change.objects)
        if (change.type === 'set') told.push(change.object)
      }
      onPoolChange(listen)

      pool.importObjects([reactive(makeEvent())], { scope })
      pool.set(reactive(makeTaskItem()), { scope })
      offPoolChange(listen)

      expect(told).toHaveLength(2)
      expect(told.some(isReactive)).toBe(false)
    })

    it('follows whether an object has pending changes', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope })
      const pending = computed(() => pool.hasPending('event', 'evt-1'))
      expect(pending.value).toBe(false)

      const id = pool.addPending('event', 'evt-1', { name: 'B' })
      expect(pending.value).toBe(true)

      pool.removePending(id)
      expect(pending.value).toBe(false)
    })
  })

  describe('importObjects reactivity debounce', () => {
    it('coalesces multiple importObjects calls within one tick into a single trigger', async () => {
      const pool = useObjectPoolStore()
      let triggerCount = 0

      // watchEffect runs once synchronously on setup, then re-runs whenever
      // a reactive dependency it read changes. getAll() reads typeVersions,
      // so it establishes a scoped reactivity dependency.
      const stop = watchEffect(() => {
        pool.getAll('event')
        triggerCount++
      })

      // Initial synchronous run
      expect(triggerCount).toBe(1)

      // Two separate importObjects calls — both in the same synchronous tick
      pool.importObjects([makeEvent({ id: 'evt-1', name: 'A' })], {
        scope: Scope.workspace('test'),
      })
      pool.importObjects(
        [
          makeEvent({
            id: 'evt-2',
            name: 'B',
            updatedAt: '2026-06-01T00:00:00.000Z',
          }),
        ],
        { scope: Scope.workspace('test') }
      )

      // Triggers have NOT fired yet (microtask is still pending)
      expect(triggerCount).toBe(1)

      // Flush the microtask queue — exactly one trigger should fire for both imports
      await Promise.resolve()

      expect(triggerCount).toBe(2)

      stop()
    })

    it('fires separate triggers for imports in different event loop ticks', async () => {
      const pool = useObjectPoolStore()
      let triggerCount = 0

      const stop = watchEffect(() => {
        pool.getAll('event')
        triggerCount++
      })

      expect(triggerCount).toBe(1)

      // First tick
      pool.importObjects([makeEvent({ id: 'evt-1' })], {
        scope: Scope.workspace('test'),
      })
      await Promise.resolve()
      expect(triggerCount).toBe(2)

      // Second tick (new event loop turn)
      pool.importObjects(
        [makeEvent({ id: 'evt-2', updatedAt: '2026-06-01T00:00:00.000Z' })],
        { scope: Scope.workspace('test') }
      )
      await Promise.resolve()
      expect(triggerCount).toBe(3)

      stop()
    })

    it('reflects all coalesced objects after the deferred trigger fires', async () => {
      const pool = useObjectPoolStore()

      pool.importObjects([makeEvent({ id: 'evt-1', name: 'Alpha' })], {
        scope: Scope.workspace('test'),
      })
      pool.importObjects(
        [
          makeEvent({
            id: 'evt-2',
            name: 'Beta',
            updatedAt: '2026-06-01T00:00:00.000Z',
          }),
        ],
        { scope: Scope.workspace('test') }
      )

      await Promise.resolve()

      const all = pool.getAll('event')
      expect(all).toHaveLength(2)
      expect(all.map((e) => e.name).sort()).toEqual(['Alpha', 'Beta'])
    })
  })
})

// Sync Engine v2: doc/sync/spec.md. The pool decides confirmation by comparing
// the server's updatedAt with the phone's clock, which SYNC-P-7 rules out.
describe('[SYNC-G-403] pending state ends only on confirmation', () => {
  const scope = Scope.workspace('test')
  const HOUR = 60 * 60 * 1000

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // The command queue confirms a change when its request succeeds; server
  // state arriving on its own never does, whatever the clocks say.
  it('clears a pending change once its mutation is confirmed, even when the phone clock runs an hour ahead', () => {
    const serverNow = new Date('2026-06-01T12:00:00.000Z').getTime()
    vi.setSystemTime(serverNow + HOUR)
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeEvent({ updatedAt: '2026-06-01T11:00:00.000Z', name: 'Original' })],
      { scope }
    )

    const pendingId = pool.addPending('event', 'evt-1', { name: 'Renamed' })
    pool.importObjects(
      [makeEvent({ updatedAt: '2026-06-01T12:00:01.000Z', name: 'Renamed' })],
      { scope }
    )
    expect(pool.hasPending('event', 'evt-1')).toBe(true)

    pool.removePending(pendingId)
    expect(pool.hasPending('event', 'evt-1')).toBe(false)
    expect(pool.get('event', 'evt-1')?.name).toBe('Renamed')
  })

  it('[SYNC-G-402] keeps a change pending when older server state arrives, even when the phone clock runs an hour behind', () => {
    const serverNow = new Date('2026-06-01T12:00:00.000Z').getTime()
    vi.setSystemTime(serverNow - HOUR)
    const pool = useObjectPoolStore()
    pool.importObjects(
      [
        makeEvent({
          updatedAt: '2026-06-01T11:00:00.000Z',
          name: 'Original',
        }),
      ],
      { scope }
    )

    pool.addPending('event', 'evt-1', { name: 'Renamed' })
    // Someone else's edit, applied before the server has seen the rename.
    pool.importObjects(
      [
        makeEvent({
          updatedAt: '2026-06-01T11:59:59.000Z',
          name: 'Original',
          description: 'Edited by someone else',
        }),
      ],
      { scope }
    )

    expect(pool.hasPending('event', 'evt-1')).toBe(true)
  })
})

// Local state is server state with pending intents replayed on top
// (doc/sync/protocol-redesign.md, section 5): an intent is recomputed
// against the latest server state, not kept as a stale snapshot.
describe('[SYNC-G-404] pending intents are recomputed', () => {
  const scope = Scope.workspace('test')

  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('adds a date range on top of ranges others added meanwhile', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeDatePoll({ id: 'poll-1', dateRangeIds: ['a'] })], {
      scope,
    })
    pool.addPending(
      'datePoll',
      'poll-1',
      { dateRangeIds: ['a', 'mine'] },
      { name: 'datePoll.addDateRange', args: { dateRangeId: 'mine' } }
    )

    pool.importObjects(
      [
        makeDatePoll({
          id: 'poll-1',
          dateRangeIds: ['a', 'theirs'],
          updatedAt: '2099-01-01T00:00:00.000Z',
        }),
      ],
      { scope }
    )

    expect(pool.get('datePoll', 'poll-1')?.dateRangeIds).toEqual([
      'a',
      'theirs',
      'mine',
    ])
  })

  it('removes a date range from whatever the server holds now', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeDatePoll({ id: 'poll-1', dateRangeIds: ['a', 'b'] })],
      { scope }
    )
    pool.addPending(
      'datePoll',
      'poll-1',
      { dateRangeIds: ['b'] },
      { name: 'datePoll.removeDateRange', args: { dateRangeId: 'a' } }
    )

    pool.importObjects(
      [
        makeDatePoll({
          id: 'poll-1',
          dateRangeIds: ['a', 'b', 'c'],
          updatedAt: '2099-01-01T00:00:00.000Z',
        }),
      ],
      { scope }
    )

    expect(pool.get('datePoll', 'poll-1')?.dateRangeIds).toEqual(['b', 'c'])
  })

  it('[SYNC-G-405] gives the same result every time, without touching server state', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeDatePoll({ id: 'poll-1', dateRangeIds: ['a'] })], {
      scope,
    })
    pool.addPending(
      'datePoll',
      'poll-1',
      { dateRangeIds: ['a', 'mine'] },
      { name: 'datePoll.addDateRange', args: { dateRangeId: 'mine' } }
    )

    const first = pool.get('datePoll', 'poll-1')?.dateRangeIds
    const second = pool.get('datePoll', 'poll-1')?.dateRangeIds

    expect(second).toEqual(first)
    expect(pool.getServer('datePoll', 'poll-1')?.dateRangeIds).toEqual(['a'])
  })

  it('falls back to the recorded changes for an intent this build does not know', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeDatePoll({ id: 'poll-1', dateRangeIds: ['a'] })], {
      scope,
    })
    pool.addPending(
      'datePoll',
      'poll-1',
      { dateRangeIds: ['a', 'x'] },
      { name: 'datePoll.fromTheFuture', args: {} }
    )

    expect(pool.get('datePoll', 'poll-1')?.dateRangeIds).toEqual(['a', 'x'])
  })

  it('[SYNC-G-405] keeps a change pending, as recorded, when recomputing it fails here', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeDatePoll({ id: 'poll-1', dateRangeIds: ['a'] })], {
      scope,
    })
    pool.addPending(
      'datePoll',
      'poll-1',
      { dateRangeIds: ['a', 'x'] },
      { name: 'datePoll.addDateRange', args: null }
    )

    expect(pool.get('datePoll', 'poll-1')?.dateRangeIds).toEqual(['a', 'x'])
    expect(pool.hasPending('datePoll', 'poll-1')).toBe(true)
  })
})

describe('[SYNC-G-801] a reset keeps unsynced work', () => {
  const scope = Scope.workspace('test')

  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('keeps pending changes and unconfirmed creates when the scope is replaced', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ id: 'evt-1', name: 'Server' })], { scope })
    pool.addPending('event', 'evt-1', { name: 'Mine' })
    pool.set(makeEvent({ id: 'evt-new', name: 'Not sent yet' }), {
      scope,
      isTemp: true,
    })

    pool.applyUpdate(scope, {
      kind: 'replace',
      objects: [makeEvent({ id: 'evt-1', name: 'Server, reset' })],
    })

    expect(pool.get('event', 'evt-1')?.name).toBe('Mine')
    expect(pool.get('event', 'evt-new')?.name).toBe('Not sent yet')
  })
})

describe('objectPool store — what it tells and keeps', () => {
  let changes: PoolChange[]
  const listen = (change: PoolChange) => changes.push(change)
  const ws1 = Scope.workspace('ws-1')
  const ws2 = Scope.workspace('ws-2')

  beforeEach(() => {
    setActivePinia(createPinia())
    changes = []
    onPoolChange(listen)
  })

  afterEach(() => {
    offPoolChange(listen)
    vi.useRealTimers()
  })

  function kinds(): string[] {
    return changes.map((c) => c.type)
  }

  it('stores what the server sends of a hidden object, and removes it when the server deletes it', () => {
    const pool = useObjectPoolStore()
    const newer = makeEvent({ updatedAt: '2026-02-01T00:00:00.000Z' })
    pool.importObjects([makeEvent()], { scope: ws1, fromCache: true })
    changes.length = 0
    pool.hide([makeEvent()])

    pool.importObjects([newer], { scope: ws1 })
    pool.importObjects([makeEvent()], { scope: ws1 })
    pool.cascadeRemove('event', 'evt-1')

    expect(changes).toEqual([
      { type: 'import', scope: ws1, objects: [newer], fromCache: false },
      { type: 'remove', objectType: 'event', id: 'evt-1', scopes: [ws1] },
    ])
  })

  it('has the cache let go of an accepted deletion, wherever the object is filed', () => {
    const pool = useObjectPoolStore()
    const event = makeEvent()
    pool.importObjects([event], { scope: ws1, fromCache: true })
    pool.importObjects([event], { scope: Scope.personal(), fromCache: true })
    pool.hide([event])
    changes.length = 0

    pool.acceptDeletion([{ object: event, scopes: [ws1] }])

    expect(changes).toEqual([
      {
        type: 'acceptDeletion',
        removed: [{ object: event, scopes: [ws1, Scope.personal()] }],
      },
    ])
  })

  it('tells listeners of an import once per scope, and nothing after they stop listening', () => {
    const pool = useObjectPoolStore()

    pool.importObjects([makeEvent({ id: 'e-1', workspaceId: 'ws-1' })], {
      scope: ws1,
    })
    pool.importObjects([
      makeEvent({ id: 'e-2', workspaceId: 'ws-1' }),
      makeEvent({ id: 'e-3', workspaceId: 'ws-2' }),
      makeEvent({ id: 'e-4', workspaceId: 'ws-2' }),
    ])

    expect(changes).toEqual([
      {
        type: 'import',
        fromCache: false,
        scope: ws1,
        objects: [expect.objectContaining({ id: 'e-1' })],
      },
      {
        type: 'import',
        fromCache: false,
        scope: ws1,
        objects: [expect.objectContaining({ id: 'e-2' })],
      },
      {
        type: 'import',
        fromCache: false,
        scope: ws2,
        objects: [
          expect.objectContaining({ id: 'e-3' }),
          expect.objectContaining({ id: 'e-4' }),
        ],
      },
    ])
    offPoolChange(listen)
    pool.importObjects([makeEvent({ id: 'e-5' })], { scope: ws1 })
    expect(changes).toHaveLength(3)
  })

  it('tells of an object that was known through another scope only', () => {
    const pool = useObjectPoolStore()
    const event = makeEvent({ id: 'e-1' })
    pool.importObjects([event], { scope: ws1 })

    pool.importObjects([event], { scope: ws2 })
    pool.importObjects([event], { scope: ws2 })

    expect(changes.slice(1)).toEqual([
      { type: 'import', fromCache: false, scope: ws2, objects: [event] },
    ])
  })

  it('[SYNC-G-802] ignores an object of a type it does not know, wherever it comes in', () => {
    const pool = useObjectPoolStore()
    const odd = {
      id: 'x-1',
      objectType: 'hologram',
      updatedAt: '2026-01-01T00:00:00Z',
    }

    pool.importObjects([odd as never], { scope: ws1 })
    pool.set(odd as never, { scope: ws1 })
    pool.replaceScope(ws1, [odd as never])

    expect(pool.get('hologram' as ObjectType, 'x-1')).toBeUndefined()
    expect(pool.getServer('hologram' as ObjectType, 'x-1')).toBeUndefined()
    expect(pool.getAll('hologram' as ObjectType)).toEqual([])
    expect(pool.scopesOf('x-1')).toEqual([])
  })

  it('[SYNC-G-802] takes in an object with a field it does not know, wherever it comes in', () => {
    const pool = useObjectPoolStore()
    const newer = { ...makeEvent({ name: 'Newer' }), hologram: { colour: 1 } }

    pool.importObjects([newer], { scope: ws1 })
    pool.set({ ...newer, name: 'Set' }, { scope: ws1 })
    pool.replaceScope(ws1, [{ ...newer, name: 'Replaced' }])

    expect(pool.get('event', newer.id)?.name).toBe('Replaced')
  })

  it('tells listeners of a set in every scope the object is in', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeMember({ id: 'm-1' })], { scope: ws1 })
    pool.importObjects([makeMember({ id: 'm-1' })], { scope: Scope.personal() })
    changes = []

    pool.set(makeMember({ id: 'm-1', name: 'New' }))

    expect(changes).toEqual([
      {
        type: 'set',
        scope: ws1,
        object: expect.objectContaining({ name: 'New' }),
      },
      {
        type: 'set',
        scope: Scope.personal(),
        object: expect.objectContaining({ name: 'New' }),
      },
    ])
  })

  it('sets an object into the scope given, or the one it belongs to', () => {
    const pool = useObjectPoolStore()

    pool.set(makeEvent({ id: 'e-1', workspaceId: 'ws-2' }), { scope: ws1 })
    pool.set(makeEvent({ id: 'e-2', workspaceId: 'ws-2' }))

    expect(pool.scopesOf('e-1')).toEqual([ws1])
    expect(pool.scopesOf('e-2')).toEqual([ws2])
    expect(changes.map((c) => (c as { scope: Scope }).scope)).toEqual([
      ws1,
      ws2,
    ])
  })

  it('marks a set object as unconfirmed only when asked', () => {
    const pool = useObjectPoolStore()

    pool.set(makeEvent({ id: 'e-1' }), { scope: ws1 })
    pool.set(makeEvent({ id: 'e-2' }), { scope: ws1, isTemp: true })

    expect(pool.isTemp('e-1')).toBe(false)
    expect(pool.isTemp('e-2')).toBe(true)
  })

  it.each([
    [
      'import',
      (
        pool: ReturnType<typeof useObjectPoolStore>,
        att: ReturnType<typeof makeAttendance>
      ) => pool.importObjects([att], { scope: ws1 }),
    ],
    [
      'set',
      (
        pool: ReturnType<typeof useObjectPoolStore>,
        att: ReturnType<typeof makeAttendance>
      ) => pool.set(att, { scope: ws1 }),
    ],
    [
      'replace',
      (
        pool: ReturnType<typeof useObjectPoolStore>,
        att: ReturnType<typeof makeAttendance>
      ) =>
        pool.replaceScope(ws1, [
          makeEvent({ id: 'evt-1' }),
          makeEvent({ id: 'evt-2' }),
          att,
        ]),
    ],
  ])(
    '[SYNC-G-303] files a child that moved parent by %s under its new parent only',
    (_, move) => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeEvent({ id: 'evt-1' }),
          makeEvent({ id: 'evt-2' }),
          makeAttendance({ id: 'att-1', eventId: 'evt-1' }),
        ],
        { scope: ws1 }
      )
      pool.importObjects([makeAttendance({ id: 'att-1', eventId: 'evt-1' })], {
        scope: Scope.personal(),
      })

      move(
        pool,
        makeAttendance({
          id: 'att-1',
          eventId: 'evt-2',
          updatedAt: '2026-02-01T00:00:00.000Z',
        })
      )
      pool.cascadeRemove('event', 'evt-1')

      expect(pool.get('attendance', 'att-1')).toBeDefined()
    }
  )

  it("[SYNC-G-303] takes a workspace's guests with it", () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeWorkspace({ id: 'ws-1' }), makeGuest()], {
      scope: ws1,
    })

    pool.cascadeRemove('workspace', 'ws-1')

    expect(pool.get('guest', 'guest-1')).toBeUndefined()
  })

  it('[SYNC-G-303] tells listeners of each object a cascade removed, with its scopes', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent(), makeAttendance()], { scope: ws1 })
    changes = []

    pool.cascadeRemove('event', 'evt-1')

    expect(changes).toEqual(
      expect.arrayContaining([
        { type: 'remove', objectType: 'event', id: 'evt-1', scopes: [ws1] },
        {
          type: 'remove',
          objectType: 'attendance',
          id: 'att-1',
          scopes: [ws1],
        },
      ])
    )
    expect(changes).toHaveLength(2)
  })

  it('[SYNC-G-303] forgets the pending changes and temp marks of what a cascade removed', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent()], { scope: ws1 })
    pool.set(makeAttendance(), { scope: ws1, isTemp: true })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Draft' })

    pool.cascadeRemove('event', 'evt-1')
    pool.removePending(pendingId)

    expect(pool.hasUnconfirmedWork()).toBe(false)
    expect(pool.isTemp('att-1')).toBe(false)
  })

  it('changes no version for a cascade that found nothing', () => {
    const pool = useObjectPoolStore()
    const before = pool.getVersion('event')

    pool.cascadeRemove('event', 'nope')

    expect(pool.getVersion('event')).toBe(before)
  })

  it('collects an object with all its children, however deep', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeEvent(), makeDatePoll(), makeDateRange(), makeVote()],
      { scope: ws1 }
    )

    expect(
      pool
        .cascadeOf('event', 'evt-1')
        .map((e) => e.object.id)
        .sort()
    ).toEqual(['dr-1', 'evt-1', 'poll-1', 'vote-1'].sort())
    expect(pool.cascadeOf('event', 'nope')).toEqual([])
  })

  it('tells listeners of each object removed, with its scopes', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeTaskItem({ id: 't-1' }), makeTaskItem({ id: 't-2' })],
      {
        scope: ws1,
      }
    )
    const pendingId = pool.addPending('taskItem', 't-1', { content: 'Draft' })
    pool.set(makeTaskItem({ id: 't-2' }), { scope: ws1, isTemp: true })
    changes = []

    pool.remove('taskItem', 't-1')
    pool.remove('taskItem', 't-2')
    pool.removePending(pendingId)

    expect(changes).toEqual([
      { type: 'remove', objectType: 'taskItem', id: 't-1', scopes: [ws1] },
      { type: 'remove', objectType: 'taskItem', id: 't-2', scopes: [ws1] },
    ])
    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  it('[SYNC-G-701] tells listeners a scope was cleared, and forgets what only it held', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent()], { scope: ws1 })
    pool.set(makeTaskItem({ id: 't-1' }), { scope: ws1, isTemp: true })
    pool.addPending('event', 'evt-1', { name: 'Draft' })
    const before = pool.getVersion('event')

    pool.clearScope(ws1)

    expect(kinds()).toContain('clearScope')
    expect(pool.getVersion('event')).toBe(before + 1)
    expect(pool.hasUnconfirmedWork()).toBe(false)
    expect(pool.serverObjectsIn(ws1)).toEqual([])
    expect(pool.scopesOf('evt-1')).toEqual([])
  })

  it('[SYNC-G-701] keeps an unconfirmed create that is still in another scope', () => {
    const pool = useObjectPoolStore()
    pool.set(makeMember({ id: 'm-1' }), { scope: ws1, isTemp: true })
    pool.set(makeMember({ id: 'm-1' }), { scope: Scope.personal() })

    pool.clearScope(ws1)

    expect(pool.isTemp('m-1')).toBe(true)
    expect(pool.serverObjectsIn(ws1)).toEqual([])
    expect(pool.scopesOf('m-1')).toEqual([Scope.personal()])
  })

  it('[SYNC-G-701] changes no version clearing a scope that held nothing of its own', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeMember({ id: 'm-1' })], { scope: ws1 })
    pool.importObjects([makeMember({ id: 'm-1' })], { scope: Scope.personal() })
    const before = pool.getVersion('member')

    pool.clearScope(ws1)
    pool.clearScope(ws2)

    expect(pool.getVersion('member')).toBe(before)
    expect(pool.scopesOf('m-1')).toEqual([Scope.personal()])
    expect(pool.serverObjectsIn(ws1)).toEqual([])
  })

  it('[SYNC-G-701] forgets where a child dropped with its scope was filed', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeAttendance()], { scope: ws1 })
    pool.clearScope(ws1)

    pool.importObjects(
      [makeEvent({ id: 'evt-1' }), makeAttendance({ eventId: 'evt-2' })],
      { scope: ws2 }
    )
    pool.cascadeRemove('event', 'evt-1')

    expect(pool.get('attendance', 'att-1')).toBeDefined()
  })

  it("[SYNC-G-701] drops an object from a cleared scope's cascade index", () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent(), makeAttendance()], { scope: ws1 })
    pool.importObjects([makeEvent()], { scope: ws2 })

    pool.clearScope(ws1)
    pool.importObjects([makeAttendance({ id: 'att-2' })], { scope: ws2 })
    pool.cascadeRemove('event', 'evt-1')

    expect(pool.get('attendance', 'att-2')).toBeUndefined()
  })

  it('knows when local work is unconfirmed, whatever kind it is', () => {
    const pool = useObjectPoolStore()
    expect(pool.hasUnconfirmedWork()).toBe(false)

    const pendingId = pool.addPending('event', 'evt-1', { name: 'Draft' })
    expect(pool.hasUnconfirmedWork()).toBe(true)
    pool.removePending(pendingId)
    expect(pool.hasUnconfirmedWork()).toBe(false)

    pool.markTemp('evt-1')
    expect(pool.hasUnconfirmedWork()).toBe(true)
    pool.importObjects([makeEvent()], { scope: ws1 })
    expect(pool.hasUnconfirmedWork()).toBe(false)

    pool.hide([makeEvent()])
    expect(pool.hasUnconfirmedWork()).toBe(true)
  })

  it('removes one pending change, keeps the others, and does nothing twice', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Server' })], { scope: ws1 })
    const first = pool.addPending('event', 'evt-1', { name: 'First' })
    pool.addPending('event', 'evt-1', { description: 'Second' })
    const before = pool.getVersion('event')

    pool.removePending(first)
    pool.removePending(first)
    pool.removePending('never-added')

    expect(pool.get('event', 'evt-1')).toMatchObject({
      name: 'Server',
      description: 'Second',
    })
    expect(pool.hasPending('event', 'evt-1')).toBe(true)
    expect(pool.getVersion('event')).toBe(before + 1)
  })

  it('gives each pending change its own id', () => {
    const pool = useObjectPoolStore()

    const first = pool.newPendingId()
    const second = pool.newPendingId()

    expect(first).not.toBe(second)
    expect(first).toMatch(/^pending_\d+_\d+$/)
  })

  it('counts only server copies in a scope, not unconfirmed creates or other scopes', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ id: 'e-1' })], { scope: ws1 })
    pool.importObjects([makeEvent({ id: 'e-2' })], { scope: ws2 })
    pool.set(makeEvent({ id: 'e-3' }), { scope: ws1, isTemp: true })

    expect(pool.serverObjectsIn(ws1).map((o) => o.id)).toEqual(['e-1'])
  })

  it('[SYNC-G-404] takes an import with permissions over a same-version copy without, and only that', () => {
    const pool = useObjectPoolStore()
    const at = '2026-01-01T00:00:00.000Z'
    pool.importObjects([makeEvent({ updatedAt: at, permissions: undefined })], {
      scope: ws1,
    })

    pool.importObjects(
      [
        makeEvent({
          updatedAt: '2025-12-31T00:00:00.000Z',
          name: 'Older',
          permissions: { canEdit: true } as never,
        }),
      ],
      { scope: ws1 }
    )
    expect(pool.get('event', 'evt-1')!.name).not.toBe('Older')

    pool.importObjects([makeEvent({ updatedAt: at, name: 'Bare' })], {
      scope: ws1,
    })
    expect(pool.get('event', 'evt-1')!.name).not.toBe('Bare')

    pool.importObjects(
      [
        makeEvent({
          updatedAt: at,
          name: 'Allowed',
          permissions: { canEdit: true } as never,
        }),
      ],
      { scope: ws1 }
    )
    expect(pool.get('event', 'evt-1')!.name).toBe('Allowed')

    pool.importObjects(
      [
        makeEvent({
          updatedAt: at,
          name: 'Again',
          permissions: { canEdit: false } as never,
        }),
      ],
      { scope: ws1 }
    )
    expect(pool.get('event', 'evt-1')!.name).toBe('Allowed')
  })

  it('merges an update into the scope given', () => {
    const pool = useObjectPoolStore()

    pool.applyUpdate(ws2, {
      kind: 'merge',
      objects: [makeEvent({ workspaceId: 'ws-1' })],
    })

    expect(pool.scopesOf('evt-1')).toEqual([ws2])
  })

  it('forgets everything on a reset', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeEvent({ id: 'e-1' }), makeAttendance({ eventId: 'e-1' })],
      {
        scope: ws1,
      }
    )
    expect(pool.getAll('event').map((e) => e.id)).toEqual(['e-1'])
    pool.set(makeTaskItem(), { scope: ws1, isTemp: true })
    const pendingId = pool.addPending('event', 'e-1', { name: 'Draft' })
    pool.hide([makeEvent({ id: 'e-9' })])

    pool.$reset()

    expect(pool.hasUnconfirmedWork()).toBe(false)
    expect(pool.scopesOf('e-1')).toEqual([])
    expect(pool.serverObjectsIn(ws1)).toEqual([])
    pool.importObjects([makeEvent({ id: 'e-2' })], { scope: ws1 })
    expect(pool.getAll('event').map((e) => e.id)).toEqual(['e-2'])
    pool.importObjects([makeEvent({ id: 'e-9' })], { scope: ws1 })
    expect(pool.get('event', 'e-9')).toBeDefined()
    pool.addPending('event', 'e-2', { name: 'Kept' })
    pool.removePending(pendingId)
    expect(pool.get('event', 'e-2')!.name).toBe('Kept')
    pool.importObjects(
      [makeEvent({ id: 'e-1' }), makeAttendance({ eventId: 'e-2' })],
      { scope: ws1 }
    )
    pool.cascadeRemove('event', 'e-1')
    expect(pool.get('attendance', 'att-1')).toBeDefined()
    expect(() => pool.clearScope(ws1)).not.toThrow()
  })

  it('[SYNC-G-303] forgets where a cascade-removed child was filed', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ id: 'evt-1' }), makeAttendance()], {
      scope: ws1,
    })
    pool.cascadeRemove('event', 'evt-1')

    pool.importObjects(
      [makeEvent({ id: 'evt-1' }), makeAttendance({ eventId: 'evt-2' })],
      { scope: ws1 }
    )
    pool.cascadeRemove('event', 'evt-1')

    expect(pool.get('attendance', 'att-1')).toBeDefined()
  })

  it('drops a deletion of a type it does not know', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pool = useObjectPoolStore()

    expect(() =>
      pool.cascadeRemove('hologram' as ObjectType, 'x-1')
    ).not.toThrow()
  })

  it('shows no pending change for an object it does not hold', () => {
    const pool = useObjectPoolStore()

    pool.addPending('event', 'nope', { name: 'Draft' })

    expect(pool.get('event', 'nope')).toBeUndefined()
  })

  describe('replacing a scope', () => {
    const at = (iso: string) => new Date(iso).getTime()

    it('[SYNC-G-403] keeps a pending change however the phone clock compares with the server copy', () => {
      vi.useFakeTimers({
        now: at('2026-01-01T00:00:00.000Z'),
        toFake: ['Date'],
      })
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Old' })], { scope: ws1 })
      pool.addPending('event', 'evt-1', { name: 'Mine' })

      pool.replaceScope(ws1, [
        makeEvent({ name: 'Server', updatedAt: '2026-01-02T00:00:00.000Z' }),
      ])

      expect(pool.get('event', 'evt-1')?.name).toBe('Mine')
    })

    it('[SYNC-G-403] drops every pending change to an object the server no longer has', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: ws1 })
      pool.addPending('event', 'evt-1', { name: 'Draft' })

      pool.replaceScope(ws1, [])

      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('keeps an unconfirmed create of this scope, and confirms one the server sent', () => {
      const pool = useObjectPoolStore()
      pool.set(makeEvent({ id: 'e-new' }), { scope: ws1, isTemp: true })
      pool.set(makeEvent({ id: 'e-sent' }), { scope: ws1, isTemp: true })
      pool.set(makeEvent({ id: 'e-other' }), { scope: ws2, isTemp: true })

      pool.replaceScope(ws1, [makeEvent({ id: 'e-sent' })])

      expect(pool.get('event', 'e-new')).toBeDefined()
      expect(pool.isTemp('e-new')).toBe(true)
      expect(pool.isTemp('e-sent')).toBe(false)
      expect(pool.scopesOf('e-other')).toEqual([ws2])
    })

    it('changes the version of what it dropped and of what it brought', () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: ws1 })
      const events = pool.getVersion('event')
      const votes = pool.getVersion('vote')

      pool.replaceScope(ws1, [makeVote()])

      expect(pool.getVersion('event')).toBe(events + 1)
      expect(pool.getVersion('vote')).toBe(votes + 1)
    })

    it('tells listeners once, with the server objects, however large the replace', () => {
      const pool = useObjectPoolStore()
      const objects = Array.from({ length: 400 }, (_, i) =>
        makeEvent({ id: `e-${i}` })
      )
      const before = pool.getVersion('event')

      pool.replaceScope(ws1, objects)

      expect(pool.getAll('event')).toHaveLength(400)
      expect(changes).toEqual([{ type: 'replaceScope', scope: ws1, objects }])
      expect(pool.getVersion('event')).toBe(before + 1)
    })
  })
})
