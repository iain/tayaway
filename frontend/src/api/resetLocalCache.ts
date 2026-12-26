import * as poolDb from '@/api/poolDb'
import { restartPage } from '@/api/restartPage'

export async function resetLocalCache(
  location: Pick<Location, 'reload'> = window.location
): Promise<void> {
  try {
    await poolDb.clearAll()
  } catch (error) {
    // Another tab holds on to it. Loading the page again is still what's left
    // to try.
    console.error('Could not empty the cache:', error)
  }
  await restartPage(location)
}
