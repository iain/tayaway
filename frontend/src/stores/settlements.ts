import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { useMutation } from '@/composables/useMutation'
import { useAuthStore } from './auth'
import { useObjectPoolStore } from './objectPool'
import { overlayRef } from './optimisticChanges'
import type { PoolApiResponse } from '@/types/pool'

export const useSettlementsStore = defineStore('settlements', () => {
  const { loading, error, mutate, update, destroy } = useMutation()

  async function createSettlement(eventId: string) {
    return await mutate('Failed to create settlement', (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>(
        'POST',
        '/settlements',
        { event_id: eventId },
        undefined,
        { workspaceId: useObjectPoolStore().workspaceIdOf(eventId) }
      )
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

  // One change of the user's: the transfers show it, and roll back, together
  async function markTransfers(
    errorMessage: string,
    transferIds: string[],
    changes: { paidAt: string | null; paidByUserId: string | null },
    path: string,
    body: unknown
  ) {
    await mutate(errorMessage, (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>(
        'PUT',
        path,
        body,
        transferIds.map((id) =>
          overlayRef('settlementTransfer', id, { changes })
        )
      )
    )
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
