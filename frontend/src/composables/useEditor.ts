import { nextTick, reactive, ref, watch, type Ref } from 'vue'
import { changedFields } from '@/utils/changedFields'

// Changes are found by comparing values, which doesn't work for lists
type Fields<T> = Record<keyof T, string | number | boolean | null>

interface EditorOptions<T extends Fields<T>> {
  /** The values as they are now; one that can be missing gives null or ''. */
  values: () => T
  /** `seen` holds the values the user had in front of them. */
  save: (changes: Partial<NoInfer<T>>, seen: NoInfer<T>) => Promise<unknown>
  /** What was typed, as it should be saved: trimmed, for example. */
  tidy?: (draft: T) => T
  /** Fields that only make sense together: a place and its coordinates. */
  groups?: (keyof T)[][]
  /**
   * The field is one to search in, which keeps the text to itself until
   * something is picked. It stays as it was opened: following others would
   * replace that text, or count a value it doesn't show as seen.
   */
  isSearch?: boolean
  focus?: () => void
}

export interface Editor<T extends Fields<T>> {
  draft: T
  readonly isOpen: boolean
  readonly saving: boolean
  readonly error: string | null
  open: () => void
  cancel: () => void
  /** Whether there is something to save. */
  isChanged: () => boolean
  /** Saves what the user changed. */
  save: () => Promise<void>
  /** Saves these values, such as an empty one for a button that clears. */
  send: (changes: Partial<T>) => Promise<void>
}

/**
 * The state of a form that edits something others can change too. While it's
 * open, a field the user left alone follows their changes. One the user
 * changed keeps their text, and remembers what they saw before.
 */
export function useEditor<T extends Fields<T>>({
  values,
  save: saveChanges,
  tidy = (draft) => draft,
  groups = [],
  isSearch = false,
  focus = () => {},
}: EditorOptions<T>): Editor<T> {
  const draft = ref(values()) as Ref<T>
  let seen = values()
  const isOpen = ref(false)
  const saving = ref(false)
  const error = ref<string | null>(null)
  let timesOpened = 0

  function open(): void {
    if (!isOpen.value) {
      timesOpened++
      seen = values()
      draft.value = { ...seen }
      error.value = null
      // One that was cancelled can still be on its way
      saving.value = false
      isOpen.value = true
    }
    void nextTick(focus)
  }

  function cancel(): void {
    isOpen.value = false
  }

  function changes(): Partial<T> {
    return changedFields(seen, tidy({ ...draft.value }), groups)
  }

  function isChanged(): boolean {
    return Object.keys(changes()).length > 0
  }

  // A save shows its own change before the answer, so that one doesn't count
  watch(values, () => {
    if (!saving.value) {
      followOthers()
    }
  })

  function followOthers(): void {
    if (!isSearch) {
      const now = values()
      const mine = changes()
      for (const key of Object.keys(now) as (keyof T)[]) {
        if (!(key in mine) && now[key] !== seen[key]) {
          seen[key] = now[key]
          draft.value[key] = now[key]
        }
      }
    }
  }

  async function save(): Promise<void> {
    if (isOpen.value && isChanged()) {
      await send(changes())
    } else if (!saving.value) {
      isOpen.value = false
    }
  }

  async function send(changed: Partial<T>): Promise<void> {
    if (!saving.value) {
      await sendNow(changed)
    }
  }

  async function sendNow(changed: Partial<T>): Promise<void> {
    const opening = timesOpened
    saving.value = true
    error.value = null
    try {
      await saveChanges(changed, { ...seen })
      if (opening === timesOpened) {
        isOpen.value = false
      }
    } catch {
      if (opening === timesOpened) {
        error.value = "Couldn't save. Try again."
      }
    } finally {
      if (opening === timesOpened) {
        saving.value = false
        followOthers()
      }
    }
  }

  return reactive({
    draft,
    isOpen,
    saving,
    error,
    open,
    cancel,
    isChanged,
    save,
    send,
  }) as Editor<T>
}
