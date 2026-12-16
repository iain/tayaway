import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { useMutation } from '@/composables/useMutation'
import { useObjectPoolStore } from './objectPool'
import { useAuthStore } from './auth'
import type { PoolApiResponse } from '@/types/pool'
import type { OptimisticRef } from '@/api/commandDb'
import { once } from '@/utils/once'

// Links each transfer's overlay to the command, so the queue clears them
// when it is confirmed, rolls them back if it is rejected, and shows them
// again if the pool cache is gone.
function transferRefs(
  transferIds: string[],
  pendingIds: string[],
  changes: { paidAt: string | null; paidByUserId: string | null }
): OptimisticRef[] {
  return transferIds.map((objectId, i) => ({
    kind: 'update',
    objectType: 'settlementTransfer',
    objectId,
    pendingId: pendingIds[i]!,
    overlay: { changes: { ...changes } },
  }))
}

export const useSettlementsStore = defineStore('settlements', () => {
  const { loading, error, mutate, update, destroy } = useMutation()

  async function createSettlement(eventId: string) {
    return await mutate('Failed to create settlement', (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>('POST', '/settlements', {
        event_id: eventId,
      })
    )
  }

  async function deleteSettlement(id: string) {
    await destroy(
      'Failed to delete settlement',
      'settlement',
      id,
      (commandQueue) => commandQueue.enqueue('DELETE', `/settlements/${id}`)
    )
  }

  async function markTransferPaid(transferId: string, paid: boolean) {
    await update(
      'Failed to update transfer',
      'settlementTransfer',
      transferId,
      { paidAt: paid ? nowIso() : null },
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'PUT',
          `/settlements/transfers/${transferId}`,
          { paid }
        )
    )
  }

  /**
   * Marks every underlying per-event transfer in a netted pair as paid in
   * one atomic server call. Used by the workspace-level Settle Up page.
   *
   * Optimistic state is added to *every* underlying transfer at once and
   * rolled back together on rejection — useMutation.update's single-object
   * shape doesn't fit, so we manage pending IDs directly.
   */
  async function markNetPaid(args: {
    workspaceId: string
    counterpartyUserId: string
    expectedAmount: number
    underlyingTransferIds: string[]
  }) {
    const auth = useAuthStore()
    // Stamp paidByUserId optimistically so the row jumps straight into
    // "Recently settled" with the right "Marked by you" attribution; the
    // server is still authoritative once the response lands.
    await markTransfers(
      'Failed to settle up',
      args.underlyingTransferIds,
      { paidAt: nowIso(), paidByUserId: auth.currentUserId },
      `/settlements/net-transfers/mark-paid?workspace_id=${encodeURIComponent(args.workspaceId)}`,
      {
        counterparty: args.counterpartyUserId,
        expected_amount: args.expectedAmount,
      }
    )
  }

  /**
   * Reverses a workspace-level mark-paid for a counterparty pair, clearing
   * paid_at on every transfer the caller passes (server filters strictly to
   * matching workspace + pair so over-broad lists are safe). Optimistic
   * pending updates flip paid_at to null on each row; the command queue
   * clears them once the command is confirmed.
   */
  async function markNetUnpaid(args: {
    workspaceId: string
    counterpartyUserId: string
    underlyingTransferIds: string[]
  }) {
    await markTransfers(
      'Failed to unmark settlement',
      args.underlyingTransferIds,
      { paidAt: null, paidByUserId: null },
      `/settlements/net-transfers/mark-unpaid?workspace_id=${encodeURIComponent(args.workspaceId)}`,
      {
        counterparty: args.counterpartyUserId,
        transfer_ids: args.underlyingTransferIds,
      }
    )
  }

  // Overlays every transfer once the command is stored (SYNC-G-101) and
  // rolls them all back if the server rejects it
  async function markTransfers(
    errorMessage: string,
    transferIds: string[],
    changes: { paidAt: string | null; paidByUserId: string | null },
    path: string,
    body: unknown
  ) {
    const pool = useObjectPoolStore()
    const pendingIds = transferIds.map(() => pool.newPendingId())
    const show = once(() => {
      transferIds.forEach((id, i) => {
        pool.addPending(
          'settlementTransfer',
          id,
          changes,
          undefined,
          pendingIds[i]
        )
      })
    })

    try {
      // mutate() swallows CommandQueuedError into a queued: true return
      await mutate(errorMessage, (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'PUT',
          path,
          body,
          transferRefs(transferIds, pendingIds, changes),
          { onStored: show.run }
        )
      )
      show.run()
    } catch (e) {
      for (const id of pendingIds) pool.removePending(id)
      throw e
    }
  }

  function $reset() {
    loading.value = false
    error.value = null
  }

  return {
    loading,
    error,
    createSettlement,
    deleteSettlement,
    markTransferPaid,
    markNetPaid,
    markNetUnpaid,
    $reset,
  }
})
