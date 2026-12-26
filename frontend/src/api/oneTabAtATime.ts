export async function oneTabAtATime(
  lockName: string,
  work: () => Promise<void>
): Promise<void> {
  // Every browser the build targets has Web Locks; see tabCoordinator.ts
  if (navigator.locks) {
    await navigator.locks.request(lockName, work)
  } else {
    await work()
  }
}
