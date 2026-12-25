import * as poolDb from '@/api/poolDb'

export async function resetLocalCache(
  location: Pick<Location, 'reload'> = window.location
): Promise<void> {
  try {
    await poolDb.clearAll()
  } catch (error) {
    // Closed or damaged, for which the page has to load again as well
    console.error('Could not empty the cache:', error)
  }
  location.reload()
}
