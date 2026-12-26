<script setup lang="ts">
import { ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import { PlusCircleIcon } from '@heroicons/vue/24/outline'
import EventForm, {
  type EventFormData,
} from '@/components/events/EventForm.vue'
import {
  useEventsStore,
  useNotificationsStore,
  useWorkspaceStore,
} from '@/stores'
import { useLeaving } from '@/composables/useLeaving'
import AlertBox from '@/components/common/AlertBox.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import BaseCard from '@/components/common/BaseCard.vue'

const router = useRouter()
const eventsStore = useEventsStore()
const { loading, error } = storeToRefs(eventsStore)
const formError = ref<string | null>(null)
const watchForLeaving = useLeaving()

// What was filled in goes along to the workspace you switch to
const { currentWorkspace, currentWorkspaceId } =
  storeToRefs(useWorkspaceStore())
const switched = ref(false)
const submitting = ref(false)
watch(currentWorkspaceId, (_now, before) => {
  if (before !== null) {
    if (submitting.value) {
      // It's on its way to the workspace it was filled in for
      void router.push('/events')
    } else {
      switched.value = true
    }
  }
})

async function handleSubmit(data: EventFormData): Promise<void> {
  formError.value = null
  submitting.value = true
  const hasLeft = watchForLeaving()
  try {
    const { queued } = await eventsStore.createEvent({
      name: data.name,
      description: data.description || undefined,
      startDate: data.startDate || undefined,
      endDate: data.endDate || undefined,
      locationName: data.locationName || undefined,
      latitude: data.latitude ?? undefined,
      longitude: data.longitude ?? undefined,
    })
    if (queued) {
      const notifications = useNotificationsStore()
      notifications.showInfo('Event will be created when back online')
    }
    if (!hasLeft()) {
      void router.push('/events')
    }
  } catch {
    formError.value = error.value || 'Failed to create event'
  } finally {
    submitting.value = false
  }
}

function handleCancel(): void {
  void router.push('/events')
}
</script>

<template>
  <div>
    <PageHeader title="Create Event" :icon="PlusCircleIcon" />

    <BaseCard>
      <div class="px-4 py-5 sm:p-6">
        <div v-if="formError" class="text-state-danger-ink mb-4">
          {{ formError }}
        </div>

        <AlertBox
          v-if="switched && currentWorkspace"
          variant="warning"
          class="mb-6"
        >
          This event will be created in {{ currentWorkspace.name }}.
        </AlertBox>

        <EventForm
          submit-label="Create Event"
          :loading="loading"
          @submit="handleSubmit"
          @cancel="handleCancel"
        />
      </div>
    </BaseCard>
  </div>
</template>
