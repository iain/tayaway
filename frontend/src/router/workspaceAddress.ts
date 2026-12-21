import { watch } from 'vue'
import type { RouteLocationNormalized, Router } from 'vue-router'

// Workspace pages, such as Members, name their workspace in the address:
// /workspaces/:workspaceId/members. The app still shows one workspace at a
// time, so the address and the current workspace are kept the same: opening
// a page makes its workspace current, and when the current one changes some
// other way the address goes along. See doc/workspaces/across-workspaces.md.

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

function workspaceInAddress(route: RouteLocationNormalized): string | null {
  const workspaceId = route.params.workspaceId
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
  // Opening a workspace page makes its workspace current before the address
  // changes; until that navigation ends, the address isn't behind
  let opening: string | null = null

  router.beforeEach(async (to) => {
    const workspaceId = workspaceInAddress(to)
    if (workspaceId === null) {
      return undefined
    } else {
      opening = workspaceId
      await workspaces.openFromLink(workspaceId)
      return yoursInstead(to, workspaceId)
    }
  })

  // A navigation that failed, such as one another navigation cancelled,
  // leaves the address to the navigation that took its place
  router.afterEach((_to, _from, failure) => {
    opening = null
    if (!failure) followCurrentWorkspace()
  })

  // A navigation that throws ends without afterEach, perhaps after its
  // workspace became current
  router.onError(() => {
    opening = null
    followCurrentWorkspace()
  })

  // A workspace you're not in gives your own
  function yoursInstead(to: RouteLocationNormalized, workspaceId: string) {
    const current = workspaces.currentWorkspaceId
    if (current !== null && current !== workspaceId) {
      return {
        name: to.name,
        params: { ...to.params, workspaceId: current },
        query: to.query,
        hash: to.hash,
      }
    } else {
      return undefined
    }
  }

  function followCurrentWorkspace(): void {
    const route = router.currentRoute.value
    const inAddress = workspaceInAddress(route)
    const current = workspaces.currentWorkspaceId
    if (
      inAddress !== null &&
      current !== null &&
      inAddress !== current &&
      current !== opening
    ) {
      moveAddressTo(route, inAddress, current)
    }
  }

  // A switch from a workspace of yours is a step Back can undo; from one
  // that's no longer yours, or one start-up didn't keep, it's a correction
  function moveAddressTo(
    route: RouteLocationNormalized,
    inAddress: string,
    current: string
  ): void {
    const stillYours = workspaces.isYours(inAddress)
    void router.push({
      name: route.name,
      params: { ...route.params, workspaceId: current },
      query: route.query,
      hash: route.hash,
      replace: !stillYours,
    })
  }

  watch(() => workspaces.currentWorkspaceId, followCurrentWorkspace)
}
