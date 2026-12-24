import type { OptimisticRef } from '@/api/commandDb'
import {
  optimisticRefs,
  showChange,
  undoChange,
} from '@/stores/optimisticChanges'

// What the real queue does on screen around a request, for specs that fake
// `enqueue`: shows the change once it is stored, and undoes a refused one.
// `args` are those of `enqueue`, `send` answers for the server.
export async function showingChange<T>(
  args: unknown[],
  send: () => Promise<T>
): Promise<T> {
  const refs = optimisticRefs(
    args[3] as OptimisticRef | OptimisticRef[] | undefined
  )
  const options = args[4] as { onStored?: () => void } | undefined
  for (const ref of refs) showChange(ref, null)
  options?.onStored?.()
  try {
    return await send()
  } catch (error) {
    // By name: importing the queue here would load it before its fake
    if ((error as Error).constructor.name !== 'CommandQueuedError') {
      for (const ref of refs) undoChange(ref)
    }
    throw error
  }
}
