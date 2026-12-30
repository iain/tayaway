import { computed } from 'vue'
import { defineStore } from 'pinia'
import { useMutation } from '@/composables/useMutation'
import { useObjectPoolStore } from './objectPool'
import { useWorkspaceStore } from './workspace'
import type {
  PoolApiResponse,
  PoolMember,
  PoolWorkspaceInvite,
} from '@/types/pool'

interface UpdateRoleResponse {
  objects?: PoolApiResponse['objects']
}

export const useMembersStore = defineStore('members', () => {
  // Every read and write below takes the workspace it applies to. The
  // directory works off the active one, but settings administers any
  // workspace you own.
  function activeWorkspaceId(): string | null {
    return useWorkspaceStore().currentWorkspaceId
  }

  // Members are derived directly from the pool — no cross-referencing needed
  function membersIn(workspaceId: string | null): PoolMember[] {
    const pool = useObjectPoolStore()

    return pool
      .getAll('member')
      .filter((m) => m.workspaceId === workspaceId)
      .sort((a, b) => {
        const nameA = a.name || a.email
        const nameB = b.name || b.email
        return nameA.localeCompare(nameB)
      })
  }

  // Pending invites derived from pool, filtered to workspace + non-accepted
  function pendingInvitesIn(workspaceId: string | null): PoolWorkspaceInvite[] {
    const pool = useObjectPoolStore()

    return pool
      .getAll('workspaceInvite')
      .filter((i) => i.workspaceId === workspaceId && !i.acceptedAt)
      .sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      )
  }

  const members = computed((): PoolMember[] => membersIn(activeWorkspaceId()))

  const pendingInvites = computed((): PoolWorkspaceInvite[] =>
    pendingInvitesIn(activeWorkspaceId())
  )

  async function createInvite(
    email: string,
    name?: string,
    workspaceId = activeWorkspaceId()
  ) {
    const { mutate } = useMutation()
    return await mutate('Failed to send invite', (commandQueue) =>
      commandQueue.enqueue(
        'POST',
        '/invites',
        { email, name, workspace_id: workspaceId },
        undefined,
        { workspaceId }
      )
    )
  }

  async function cancelInvite(id: string, workspaceId = activeWorkspaceId()) {
    const { destroy } = useMutation()
    await destroy(
      'Failed to cancel invite',
      'workspaceInvite',
      id,
      (commandQueue) =>
        commandQueue.enqueue(
          'DELETE',
          `/invites/${id}?workspace_id=${workspaceId}`
        )
    )
  }

  async function sendReminder(id: string, workspaceId = activeWorkspaceId()) {
    const { mutate } = useMutation()
    return await mutate('Failed to send reminder', (commandQueue) =>
      commandQueue.enqueue(
        'POST',
        `/invites/${id}/remind?workspace_id=${workspaceId}`,
        undefined,
        undefined,
        { workspaceId }
      )
    )
  }

  async function updateMemberRole(memberId: string, role: string) {
    const { update } = useMutation()
    return await update(
      'Failed to update member role',
      'member',
      memberId,
      { role },
      (commandQueue) =>
        commandQueue.enqueue<UpdateRoleResponse>(
          'PUT',
          `/members/${memberId}`,
          { role }
        )
    )
  }

  function $reset() {
    // All state is computed from pool — nothing to reset
  }

  return {
    members,
    pendingInvites,
    membersIn,
    pendingInvitesIn,
    createInvite,
    cancelInvite,
    sendReminder,
    updateMemberRole,
    $reset,
  }
})
