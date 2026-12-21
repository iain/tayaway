import { useWorkspaceStore } from '@/stores/workspace'
import {
  workspacePagePath,
  type WorkspacePage,
} from '@/router/workspaceAddress'

// The link to a page of the current workspace. Before start-up has chosen
// one it's the page's old address, which waits for that choice.
export function useWorkspacePageLink(): (page: WorkspacePage) => string {
  const workspaces = useWorkspaceStore()

  return (page) => {
    if (workspaces.currentWorkspaceId) {
      return workspacePagePath(workspaces.currentWorkspaceId, page)
    } else {
      return `/${page}`
    }
  }
}
