import { onUnmounted, reactive, ref } from 'vue'
import { useLeaving } from './useLeaving'

export interface Submit {
  readonly saving: boolean
  readonly error: string | null
  /**
   * Saves once, and then calls `done`, unless the form is gone or was reset.
   * `movedWorkspace` says whether the user went to another workspace since,
   * where they shouldn't be taken away from.
   */
  submit: <R>(
    save: () => Promise<R>,
    done: (result: R, movedWorkspace: boolean) => unknown
  ) => Promise<void>
  /** Starts anew, leaving a save that is on its way to itself. */
  reset: () => void
}

/**
 * The state of a form that creates something. On a slow connection the user
 * can be somewhere else by the time it's saved. For a form that changes
 * something that exists, see `useEditor`.
 */
export function useSubmit(refusal: string): Submit {
  const watchForLeaving = useLeaving()
  const saving = ref(false)
  const error = ref<string | null>(null)
  let timesReset = 0

  function reset(): void {
    timesReset++
    saving.value = false
    error.value = null
  }

  onUnmounted(reset)

  // It exists by now, so this isn't a refusal: trying again would make a
  // second one.
  async function goOn(done: () => unknown): Promise<void> {
    const before = timesReset
    try {
      await done()
    } catch (failure) {
      if (before === timesReset) {
        error.value =
          "It was created, but something went wrong after that. Don't create it again."
      }
      throw failure
    }
  }

  async function submit<R>(
    save: () => Promise<R>,
    done: (result: R, movedWorkspace: boolean) => unknown
  ): Promise<void> {
    if (!saving.value) {
      const before = timesReset
      const hasLeft = watchForLeaving()
      saving.value = true
      error.value = null
      try {
        await save().then(
          async (result) => {
            if (before === timesReset) {
              await goOn(() => done(result, hasLeft()))
            }
          },
          () => {
            if (before === timesReset) {
              error.value = refusal
            }
          }
        )
      } finally {
        if (before === timesReset) {
          saving.value = false
        }
      }
    }
  }

  return reactive({ saving, error, submit, reset })
}
