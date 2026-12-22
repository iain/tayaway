import { reloadAt } from '@/api/autoUpdate'

/**
 * Starts the app again, for when the browser's session turns out to be
 * another user's than this page shows: they signed in from another tab. That
 * tab already prepared the storage they share, so this page may not write
 * the previous user's data there any more. It starts at targetUrl when given,
 * otherwise where it is.
 */
export async function restartPage(
  targetUrl?: string,
  location: Pick<Location, 'reload'> = window.location
): Promise<void> {
  const { poolPersistence } = await import('@/api/poolPersistence')
  poolPersistence.stopPersisting()
  reloadAt(targetUrl, window.history, location)
}
