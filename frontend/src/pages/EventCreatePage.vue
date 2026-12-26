<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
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
import AlertBox from '@/components/common/AlertBox.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import BaseCard from '@/components/common/BaseCard.vue'

const router = useRouter()
const eventsStore = useEventsStore()
const { loading, error } = storeToRefs(eventsStore)
const formError = ref<string | null>(null)

// What was filled in goes along to the workspace you switch to
const { currentWorkspace, currentWorkspaceId } =
  storeToRefs(useWorkspaceStore())
const switched = ref(false)
watch(currentWorkspaceId, (_now, before) => {
  if (before !== null) {
    switched.value = true
  }
})

let leftPage = false
onUnmounted(() => {
  leftPage = true
})

const submitting = ref(false)

async function handleSubmit(data: EventFormData): Promise<void> {
  formError.value = null
  submitting.value = true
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
    if (!leftPage) {
      void router.push('/events')
    }
  } catch {
    formError.value = error.value || 'Failed to create event'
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
          v-if="switched && !submitting && currentWorkspace"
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
