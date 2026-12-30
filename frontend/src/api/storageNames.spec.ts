import { describe, expect, it } from 'vitest'
import { STORAGE_NAMES } from './storageNames'

// Clients in the field keep their queue and cache under these names, so a
// change here strands their data. A host application picks its own names
// before its first release, never afterwards.
describe('storage names', () => {
  it('keeps the names deployed clients already use', () => {
    expect(STORAGE_NAMES).toEqual({
      commandDb: 'tayaway-command-queue',
      poolDb: 'tayaway-pool-cache',
      lockName: 'tayaway-command-queue',
      channelName: 'tayaway-command-queue',
      accountLockName: 'tayaway-account',
      queueOwnerKey: 'tayaway_last_user_id',
      sessionEndedKey: 'tayaway_session_ended',
      syncReportsKey: 'tayaway_sync_reports',
      backlogReportedKey: 'tayaway_backlog_reported',
      syncReportsLockName: 'tayaway-sync-reports',
      storageMarkerKey: 'tayaway_storage_marker',
      cacheFailedKey: 'tayaway_cache_failed',
      queueFailedKey: 'tayaway_queue_failed',
      lastViewedKey: 'tayaway_last_viewed',
      pushUnregisteredKey: 'tayaway_push_unregistered',
      pushLockName: 'tayaway-push-subscription',
    })
  })
})
