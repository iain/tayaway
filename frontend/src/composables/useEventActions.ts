import { ref } from 'vue'
import { useActionTrigger } from './useActionTrigger'

const pendingNewEventRef = ref(false)

export function useEventActions() {
  const {
    pending: pendingNewEvent,
    trigger: triggerNewEvent,
    reset: resetNewEvent,
  } = useActionTrigger(pendingNewEventRef)
  return { pendingNewEvent, triggerNewEvent, resetNewEvent }
}
