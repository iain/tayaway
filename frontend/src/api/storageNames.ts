// Every name the sync engine keeps data under in the browser: databases,
// the tab lock and channel, and the keys in localStorage and sessionStorage.
// One place, so a host application sets its own prefix once. Changing a value
// after release strands the data deployed clients hold under it.
const APP = 'tayaway'

export const STORAGE_NAMES = {
  commandDb: `${APP}-command-queue`,
  poolDb: `${APP}-pool-cache`,
  lockName: `${APP}-command-queue`,
  channelName: `${APP}-command-queue`,
  accountLockName: `${APP}-account`,
  // Who the persisted queue and cache belong to; auth keeps it for the
  // signed-in user and across an expired session
  queueOwnerKey: `${APP}_last_user_id`,
  // Set for a moment when the session expired, to tell the other tabs
  sessionEndedKey: `${APP}_session_ended`,
  syncReportsKey: `${APP}_sync_reports`,
  syncReportsLockName: `${APP}-sync-reports`,
  // When a tab last reported how many changes wait
  backlogReportedKey: `${APP}_backlog_reported`,
  storageMarkerKey: `${APP}_storage_marker`,
  // When a start couldn't open the pool cache, if none could since
  cacheFailedKey: `${APP}_cache_failed`,
  // In sessionStorage: a start of this tab couldn't open the command queue, or
  // lost it, and none could open it since
  queueFailedKey: `${APP}_queue_failed`,
  lastViewedKey: `${APP}_last_viewed`,
  // A push subscription the server doesn't have yet, and for whom
  pushUnregisteredKey: `${APP}_push_unregistered`,
  pushLockName: `${APP}-push-subscription`,
} as const

// The owner while the storage is being cleared. The other tabs stop writing to
// it at once, and if the clearing is interrupted, the next sign-in finds the
// storage isn't its user's and clears it again.
export const BEING_CLEARED = 'being-cleared'
