// The areas a workspace can switch on and off (doc/tasks/scope.md), as the
// server lists them in a workspace's `features`. Expenses and chores belong
// to events, so they come and go with them.
export type WorkspaceArea = 'events' | 'tasks'

export const WORKSPACE_AREAS: readonly WorkspaceArea[] = ['events', 'tasks']

// Pages that exist only for events. The dashboard is one: it's made of event
// sections, so a just-tasks workspace opens on its lists instead.
const EVENTS_ONLY_ROUTES = new Set(['home', 'chores', 'settle-up'])

export function hasArea(
  workspace: { features: readonly WorkspaceArea[] } | undefined,
  area: WorkspaceArea
): boolean {
  if (workspace === undefined) return true
  return workspace.features.includes(area)
}

export function isEventsRoute(routeName: string): boolean {
  return EVENTS_ONLY_ROUTES.has(routeName) || routeName.startsWith('event')
}
