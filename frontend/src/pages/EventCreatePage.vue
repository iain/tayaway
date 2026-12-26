<script setup lang="ts">
import { useRouter } from 'vue-router'
import { PlusCircleIcon } from '@heroicons/vue/24/outline'
import EventForm, {
  type EventFormData,
} from '@/components/events/EventForm.vue'
import NewEventWorkspaceNotice from '@/components/events/NewEventWorkspaceNotice.vue'
import { useSubmit } from '@/composables/useSubmit'
import { useEventsStore, useNotificationsStore } from '@/stores'
import { useSyncStatusStore } from '@/stores/syncStatus'
import AlertBox from '@/components/common/AlertBox.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import BaseCard from '@/components/common/BaseCard.vue'

const router = useRouter()
const eventsStore = useEventsStore()
const form = useSubmit('Failed to create event')

async function handleSubmit(data: EventFormData): Promise<void> {
  await form.submit(
    async () => {
      const { queued } = await eventsStore.createEvent({
        name: data.name,
        description: data.description || undefined,
        startDate: data.startDate || undefined,
        endDate: data.endDate || undefined,
        locationName: data.locationName || undefined,
        latitude: data.latitude ?? undefined,
        longitude: data.longitude ?? undefined,
      })
      if (queued && useSyncStatusStore().waitingForNetwork) {
        useNotificationsStore().showInfo(
          'Event will be created when back online'
        )
      }
    },
    // Also in another workspace, as the form still holds this event
    () => void router.push('/events')
  )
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
        <AlertBox v-if="form.error" class="mb-4">{{ form.error }}</AlertBox>

        <NewEventWorkspaceNotice :saving="form.saving" class="mb-6" />

        <EventForm
          submit-label="Create Event"
          :loading="form.saving"
          @submit="handleSubmit"
          @cancel="handleCancel"
        />
      </div>
    </BaseCard>
  </div>
</template>
