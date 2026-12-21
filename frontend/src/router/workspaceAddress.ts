import { watch } from 'vue'
import type { RouteLocationNormalized, Router } from 'vue-router'

// Workspace pages, such as Members, name their workspace in the address:
// /workspaces/:workspaceId/members. The app still shows one workspace at a
// time, so the address and the current workspace are kept the same: opening
// a page makes its workspace current, and when the current one changes some
// other way the address goes along. See doc/workspaces/across-workspaces.md.
//
// A link from outside the app, such as a task reminder's, can name the
// workspace of any page with ?workspace=<id>. It's opened the same way, and
// the address goes on without it.

const WORKSPACE_PAGES = ['members', 'settle-up'] as const
export type WorkspacePage = (typeof WORKSPACE_PAGES)[number]

export function isWorkspacePage(name: unknown): name is WorkspacePage {
  return WORKSPACE_PAGES.some((page) => page === name)
}

export interface WorkspacesForAddress {
  currentWorkspaceId: string | null
  isYours: (id: string) => boolean
  openFromLink: (id: string) => Promise<void>
}

export function workspacePagePath(
  workspaceId: string,
  page: WorkspacePage
): string {
  return `/workspaces/${workspaceId}/${page}`
}

function workspaceInPath(route: RouteLocationNormalized): string | null {
  const workspaceId = route.params.workspaceId
  if (typeof workspaceId === 'string') {
    return workspaceId
  } else {
    return null
  }
}

function workspaceInQuery(route: RouteLocationNormalized): string | null {
  const workspaceId = route.query.workspace
  if (typeof workspaceId === 'string') {
    return workspaceId
  } else {
    return null
  }
}

export function installWorkspaceAddress(
  router: Router,
  workspaces: WorkspacesForAddress
): void {
  // Before start-up has chosen a workspace, a link has to be known in time
  // for that choice, which can come before the page has loaded
  router.beforeEach(async (to) => {
    const linked = workspaceInQuery(to) ?? workspaceInPath(to)
    if (linked !== null && workspaces.currentWorkspaceId === null) {
      await workspaces.openFromLink(linked)
    }
  })

  // A workspace is opened once its page is reached. Any earlier, the page
  // being left would react to the switch, and could cancel the navigation.
  router.afterEach((to, _from, failure) => {
    if (failure) return

    const inQuery = workspaceInQuery(to)
    const inPath = workspaceInPath(to)
    if (inQuery !== null) {
      void workspaces.openFromLink(inQuery)
      void router.replace(withoutWorkspaceQuery(to))
    } else if (inPath !== null && workspaces.isYours(inPath)) {
      void workspaces.openFromLink(inPath)
    } else {
      followCurrentWorkspace()
    }
  })

  function withoutWorkspaceQuery(route: RouteLocationNormalized) {
    const query = { ...route.query }
    delete query.workspace
    return { path: route.path, query, hash: route.hash }
  }

  // A switch from a workspace of yours is a step Back can undo; from one
  // that's no longer yours, or never was, it's a correction
  function followCurrentWorkspace(): void {
    const route = router.currentRoute.value
    const inPath = workspaceInPath(route)
    const current = workspaces.currentWorkspaceId
    if (inPath !== null && current !== null && inPath !== current) {
      void router.push({
        name: route.name,
        params: { ...route.params, workspaceId: current },
        query: route.query,
        hash: route.hash,
        replace: !workspaces.isYours(inPath),
      })
    }
  }

  watch(() => workspaces.currentWorkspaceId, followCurrentWorkspace)
}
