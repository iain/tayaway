/**
 * Starts the app again, for when the browser's session turns out to be
 * another user's than this page shows: they signed in from another tab. That
 * tab already prepared the storage they share, so this page may not write
 * the previous user's data there any more.
 */
export async function restartPage(
  location: Pick<Location, 'reload'> = window.location
): Promise<void> {
  const { poolPersistence } = await import('@/api/poolPersistence')
  poolPersistence.stopPersisting()
  location.reload()
}
