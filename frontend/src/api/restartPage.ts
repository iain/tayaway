import { reloadAt } from '@/api/autoUpdate'

/**
 * Starts the app again, without writing anything more to the storage: it may
 * be another user's by now, who signed in from another tab and shares it.
 */
export async function restartPage(
  location: Pick<Location, 'reload'> = window.location
): Promise<void> {
  const { poolPersistence } = await import('@/api/poolPersistence')
  poolPersistence.stopPersisting()
  location.reload()
}

// Where the page is can be a link that works only once
export async function restartAtHome(): Promise<void> {
  const { poolPersistence } = await import('@/api/poolPersistence')
  poolPersistence.stopPersisting()
  reloadAt('/')
}
