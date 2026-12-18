import { describe, expect, it } from 'vitest'
import {
  areasOf,
  hasArea,
  isEventsRoute,
  type WorkspaceArea,
} from './workspaceAreas'

describe('hasArea', () => {
  it('reads the areas a workspace switched on', () => {
    const justTasks = { features: ['tasks'] as const }

    expect(hasArea(justTasks, 'tasks')).toBe(true)
    expect(hasArea(justTasks, 'events')).toBe(false)
  })

  // Hiding what a workspace uses while it loads would flash the wrong app
  it('counts every area on while the workspace is unknown', () => {
    expect(hasArea(undefined, 'events')).toBe(true)
  })

  // A copy cached from a server that predates areas has no list at all
  it('counts every area on when the workspace has no list of areas', () => {
    const fromOlderServer = {} as { features: readonly WorkspaceArea[] }

    expect(hasArea(fromOlderServer, 'events')).toBe(true)
    expect(areasOf(fromOlderServer)).toEqual(['events', 'tasks'])
  })
})

describe('isEventsRoute', () => {
  it('covers the dashboard, events and what belongs to events', () => {
    for (const name of [
      'home',
      'events',
      'events-new',
      'event',
      'event-planning-vote',
      'event-chores',
      'chores',
      'settle-up',
    ]) {
      expect(isEventsRoute(name)).toBe(true)
    }
  })

  it('leaves tasks, members and settings alone', () => {
    for (const name of ['tasks', 'members', 'settings', 'settings-profile']) {
      expect(isEventsRoute(name)).toBe(false)
    }
  })
})
