<script setup lang="ts">
import { computed } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import AppButton from '@/components/common/AppButton.vue'
import TimeAnchor from '@/components/common/TimeAnchor.vue'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useCommandQueueStore } from '@/stores/commandQueue'

// What the user can see about sync (doc/sync/spec.md, "Never surprised"):
// the connection, whether what's shown may be out of date, every change
// not yet saved, and every change that failed, with what to do about it.

defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const status = useSyncStatusStore()
const queue = useCommandQueueStore()

const connectionLabel = computed(() => {
  if (status.connection === 'offline') return 'Offline'
  if (status.connection === 'degraded') return 'Connection is poor'
  return 'Connected'
})

function describe(change: { label: string | null; method: string }): string {
  const what = change.label ?? 'change'
  if (change.method === 'POST') return `New ${what}`
  if (change.method === 'DELETE') return `Deleted ${what}`
  return `Changed ${what}`
}

function stateText(change: {
  state: string
  stuck: boolean
  held: boolean
}): string {
  if (change.held) return 'can still be undone'
  if (change.stuck) return 'not getting through, still trying'
  if (change.state === 'queued') return 'waiting to be sent'
  return 'being saved'
}

const progressText = computed(() => {
  const progress = queue.progress
  if (!progress) return null
  return `Sending ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`
})
</script>

<template>
  <BaseModal :open="open" title="Sync status" @close="emit('close')">
    <section class="space-y-4 text-sm" data-testid="sync-status-panel">
      <div class="flex items-center justify-between gap-3">
        <div>
          <p class="text-ink font-medium">{{ connectionLabel }}</p>
          <p v-if="status.lastContactAt" class="text-ink-muted text-xs">
            <TimeAnchor :at="new Date(status.lastContactAt).toISOString()">
              Last heard from the server
            </TimeAnchor>
          </p>
        </div>
        <AppButton
          v-if="status.connection !== 'connected'"
          data-testid="retry-connection"
          size="sm"
          variant="secondary"
          @click="status.retryNow()"
        >
          Try again now
        </AppButton>
      </div>

      <p v-if="status.storageAtRisk" class="text-ink">
        This device may not keep changes made offline (private browsing or low
        storage). Stay online until they are saved.
      </p>

      <p v-if="status.possiblyOutOfDate" class="text-ink-muted">
        What you see may be out of date until the app catches up.
      </p>

      <p v-if="status.everythingSaved" class="text-ink">
        All changes are saved.
      </p>

      <p v-if="progressText" class="text-ink-muted text-xs">
        {{ progressText }}
      </p>

      <div v-if="queue.pendingList.length > 0">
        <h3 class="text-ink font-medium">Not saved yet</h3>
        <ul class="mt-1 space-y-1">
          <li
            v-for="change in queue.pendingList"
            :key="change.id"
            class="text-ink"
          >
            {{ describe(change) }}
            <span class="text-ink-muted">· {{ stateText(change) }}</span>
          </li>
        </ul>
      </div>

      <div v-if="queue.rejections.length > 0">
        <h3 class="text-ink font-medium">Couldn't be saved</h3>
        <ul class="mt-1 space-y-3">
          <li v-for="rejection in queue.rejections" :key="rejection.id">
            <p class="text-ink">
              {{ describe(rejection) }} couldn't be saved:
              {{ rejection.reason }}
            </p>
            <div class="mt-1 flex gap-2">
              <AppButton
                data-testid="retry-rejection"
                size="sm"
                variant="secondary"
                @click="queue.retryRejection(rejection.id)"
              >
                Try again
              </AppButton>
              <AppButton
                data-testid="dismiss-rejection"
                size="sm"
                variant="secondary"
                @click="queue.acknowledgeRejection(rejection.id)"
              >
                Dismiss
              </AppButton>
            </div>
          </li>
        </ul>
      </div>
    </section>
  </BaseModal>
</template>
