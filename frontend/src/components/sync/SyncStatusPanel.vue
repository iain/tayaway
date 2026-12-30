<script setup lang="ts">
import { ref } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import AppButton from '@/components/common/AppButton.vue'
import TimeAnchor from '@/components/common/TimeAnchor.vue'
import AppVersionSection from '@/components/sync/AppVersionSection.vue'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useCommandQueueStore } from '@/stores/commandQueue'
import {
  useRetryRejection,
  isSuperseded,
} from '@/composables/useRetryRejection'
import {
  connectionLabel,
  describeChange,
  changeState,
  progressText,
  diagnosticsText,
} from '@/components/sync/syncStatusText'

// What the user can see about sync (doc/sync/spec.md, "Never surprised"):
// the connection, whether what's shown may be out of date, every change
// not yet saved, and every change that failed, with what to do about it.

defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const status = useSyncStatusStore()
const queue = useCommandQueueStore()
const { retry } = useRetryRejection()

// For a bug report (SYNC-G-1105): no change content, only sync state
const COPY_LABELS = {
  idle: 'Copy diagnostics',
  copied: 'Copied',
  failed: "Couldn't copy",
} as const
const copyState = ref<keyof typeof COPY_LABELS>('idle')
let copyReset: ReturnType<typeof setTimeout> | undefined

// The clipboard is missing outside secure pages, and a browser may refuse it
async function copyDiagnostics(): Promise<void> {
  try {
    await navigator.clipboard.writeText(diagnosticsText(status.diagnostics()))
    copyState.value = 'copied'
  } catch {
    copyState.value = 'failed'
  }
  clearTimeout(copyReset)
  copyReset = setTimeout(() => {
    copyState.value = 'idle'
  }, 2000)
}
</script>

<template>
  <BaseModal :open="open" title="Sync status" @close="emit('close')">
    <section class="space-y-4 text-sm" data-testid="sync-status-panel">
      <div class="flex items-center justify-between gap-3">
        <div>
          <p class="text-ink font-medium">
            {{ connectionLabel(status.connection) }}
          </p>
          <p v-if="status.lastContactAt" class="text-ink-muted text-xs">
            <TimeAnchor :at="new Date(status.lastContactAt).toISOString()"
              >Last heard from the server</TimeAnchor
            >
          </p>
        </div>
        <AppButton
          v-if="status.connection !== 'connected'"
          class="shrink-0 whitespace-nowrap"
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

      <!-- Always there, so that a screen reader hears it change -->
      <div role="status">
        <p v-if="status.everythingSaved" class="text-ink">
          All changes are saved, and everything is downloaded.
        </p>
        <p v-else-if="status.stillDownloading" class="text-ink-muted">
          Not everything is downloaded yet.
        </p>
      </div>

      <p v-if="queue.progress" class="text-ink-muted text-xs">
        {{ progressText(queue.progress) }}
      </p>

      <div v-if="queue.pendingList.length > 0">
        <h3 class="text-ink font-medium">Not saved yet</h3>
        <ul class="mt-1 space-y-1">
          <li
            v-for="change in queue.pendingList"
            :key="change.id"
            class="text-ink"
          >
            {{ describeChange(change) }}
            <span class="text-ink-muted">· {{ changeState(change) }}</span>
          </li>
        </ul>
      </div>

      <div v-if="queue.rejections.length > 0">
        <h3 class="text-ink font-medium">Couldn't be saved</h3>
        <ul class="mt-1 space-y-3">
          <li v-for="rejection in queue.rejections" :key="rejection.id">
            <p class="text-ink">
              {{ describeChange(rejection) }} couldn't be saved:
              {{ rejection.reason }}
            </p>
            <div class="mt-1 flex gap-2">
              <!-- Not once changed since: it would undo that change -->
              <AppButton
                v-if="!isSuperseded(rejection)"
                data-testid="retry-rejection"
                size="sm"
                variant="secondary"
                @click="retry(rejection)"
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
      <div class="border-line border-t pt-3">
        <!-- Mounted while open, so an old check's outcome doesn't linger -->
        <AppVersionSection v-if="open" />
      </div>

      <div class="border-line border-t pt-3">
        <p class="text-ink-muted text-xs">
          If something looks wrong, reload everything from the server. Changes
          that are not saved yet are kept and sent afterwards.
        </p>
        <div class="mt-2 flex flex-wrap gap-2">
          <AppButton
            data-testid="repair"
            :disabled="status.connection === 'offline'"
            size="sm"
            variant="secondary"
            @click="status.repair()"
          >
            Reload from the server
          </AppButton>
          <AppButton
            data-testid="copy-diagnostics"
            size="sm"
            variant="secondary"
            @click="copyDiagnostics"
          >
            {{ COPY_LABELS[copyState] }}
          </AppButton>
        </div>
        <details class="mt-2 text-sm" data-testid="diagnostics-preview">
          <summary class="text-ink-muted cursor-pointer">
            What diagnostics include
          </summary>
          <p class="text-ink-muted mt-1">
            Copying puts this on your clipboard and sends nothing. Paste it into
            a report only if you want to share it.
          </p>
          <pre class="mt-1 max-h-48 overflow-auto text-xs">{{
            diagnosticsText(status.diagnostics())
          }}</pre>
        </details>
      </div>
    </section>
  </BaseModal>
</template>
