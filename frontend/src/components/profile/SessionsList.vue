<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { rawApi } from '@/api/client'
import TimeAnchor from '@/components/common/TimeAnchor.vue'
import type { Session, SessionsResponse } from '@/types'
import { useNotificationsStore } from '@/stores'
import { useLocale } from '@/composables/useLocale'
import { formatDateShort } from '@/utils/date'
import BaseCard from '@/components/common/BaseCard.vue'
import AppBadge from '@/components/common/AppBadge.vue'
import TextButton from '@/components/common/TextButton.vue'
import ConfirmRemoval from '@/components/profile/ConfirmRemoval.vue'
import { useOnlineOnly } from '@/composables/useOnlineOnly'

defineProps<{
  bare?: boolean
}>()

const notifications = useNotificationsStore()
// Revoking goes straight to the server (SYNC-G-706)
const { available: online, reason: offlineReason } =
  useOnlineOnly('manageSessions')
const { locale } = useLocale()
const sessions = ref<Session[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

const hasOtherSessions = computed(() => sessions.value.some((s) => !s.current))

const hasGeolocation = computed(() =>
  sessions.value.some((s) => s.city || s.country)
)

// The one the user is asked about, or was last
const revoking = ref<Session | null>(null)
const asking = ref<'one' | 'all others' | null>(null)

async function fetchSessions() {
  loading.value = true
  error.value = null
  try {
    const { data } = await rawApi.get<SessionsResponse>('/auth/sessions')
    sessions.value = data.sessions
  } catch {
    error.value = 'Could not load sessions. Please try again.'
  } finally {
    loading.value = false
  }
}

function askToRevoke(session: Session): void {
  revoking.value = session
  asking.value = 'one'
}

function askToRevokeOthers(): void {
  asking.value = 'all others'
}

async function revoke(): Promise<void> {
  await rawApi.delete(`/auth/sessions/${revoking.value!.id}`, { silent: true })
}

async function revokeOthers(): Promise<void> {
  await rawApi.delete('/auth/sessions', { silent: true })
}

function onRevoked(): void {
  sessions.value = sessions.value.filter((s) => s.id !== revoking.value?.id)
  asking.value = null
  notifications.showInfo('Session revoked')
}

function onOthersRevoked(): void {
  sessions.value = sessions.value.filter((s) => s.current)
  asking.value = null
  notifications.showInfo('All other sessions revoked')
}

function formatDate(iso: string): string {
  return formatDateShort(iso, locale.value)
}

function sessionContext(session: Session): string {
  const parts: string[] = []
  if (session.browser_name || session.os_name) {
    const device = [session.browser_name, session.os_name]
      .filter(Boolean)
      .join(' on ')
    parts.push(device)
  }
  if (session.city || session.country) {
    const location = [session.city, session.country].filter(Boolean).join(', ')
    parts.push(location)
  }
  return parts.join(' \u2014 ')
}

defineExpose({
  online,
  offlineReason,
  hasOtherSessions,
  loading,
  error,
  askToRevokeOthers,
})

// Offline the list can't be read: it says so, and loads once back online
watch(
  online,
  (isOnline) => {
    if (isOnline && loading.value) {
      void fetchSessions()
    }
  },
  { immediate: true }
)
</script>

<template>
  <component
    :is="bare ? 'div' : BaseCard"
    :class="bare ? undefined : 'overflow-hidden'"
  >
    <div :class="bare ? undefined : 'px-4 py-5 sm:p-6'">
      <div :class="bare ? undefined : 'space-y-4'">
        <div v-if="!bare">
          <h3
            data-testid="active-sessions-heading"
            class="text-ink text-lg font-semibold"
          >
            Active Sessions
          </h3>
          <p class="text-ink-muted mt-1 text-sm">
            Devices where you're currently signed in.
          </p>
        </div>

        <div
          v-if="loading && offlineReason"
          data-testid="online-only-reason"
          class="text-ink-muted py-4 text-sm"
        >
          {{ offlineReason }}
        </div>

        <div
          v-else-if="loading"
          role="status"
          aria-live="polite"
          class="text-ink-muted py-4 text-sm"
        >
          Loading sessions...
        </div>

        <div
          v-else-if="error"
          role="alert"
          class="text-state-danger-ink py-4 text-sm"
        >
          {{ error }}
        </div>

        <template v-else>
          <ul
            :class="['divide-line divide-y', !bare && 'border-line border-t']"
          >
            <li
              v-for="session in sessions"
              :key="session.id"
              class="flex items-center justify-between py-4"
            >
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <p class="text-ink truncate text-sm font-medium">
                    {{ sessionContext(session) || 'Unknown device' }}
                  </p>
                  <AppBadge
                    v-if="session.current"
                    data-testid="current-session-badge"
                    variant="success"
                  >
                    Current session
                  </AppBadge>
                </div>
                <p class="text-ink-muted mt-0.5 text-xs">
                  <template v-if="session.last_active_at">
                    <TimeAnchor :at="session.last_active_at"
                      >Last active</TimeAnchor
                    >
                    &middot;
                  </template>
                  Expires {{ formatDate(session.expires_at) }}
                </p>
              </div>
              <TextButton
                v-if="!session.current"
                variant="danger"
                class="ml-4 shrink-0"
                :disabled="!online"
                :title="offlineReason ?? undefined"
                @click="askToRevoke(session)"
              >
                Revoke
              </TextButton>
            </li>
          </ul>
        </template>

        <p v-if="offlineReason" class="text-ink-muted text-xs">
          {{ offlineReason }}
        </p>

        <p v-if="hasGeolocation" class="text-ink-muted text-xs">
          IP Geolocation by
          <a
            href="https://db-ip.com"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="DB-IP (opens in new tab)"
            class="hover:text-ink-muted underline"
            >DB-IP</a
          >
        </p>
      </div>
    </div>

    <ConfirmRemoval
      :open="asking === 'one'"
      title="Revoke session"
      confirm-label="Revoke session"
      :offline-reason="offlineReason"
      :remove="revoke"
      @close="asking = null"
      @removed="onRevoked"
    >
      <template v-if="revoking">
        Log out
        <strong class="text-ink">{{
          sessionContext(revoking) || 'this unknown device'
        }}</strong>? It has to sign in again to use your account.
        <TimeAnchor v-if="revoking.last_active_at" :at="revoking.last_active_at"
          >Last active</TimeAnchor
        >
      </template>
    </ConfirmRemoval>

    <ConfirmRemoval
      :open="asking === 'all others'"
      title="Log out all other sessions"
      confirm-label="Log out all"
      :offline-reason="offlineReason"
      :remove="revokeOthers"
      @close="asking = null"
      @removed="onOthersRevoked"
    >
      Log out everywhere except here? Your other devices have to sign in again
      to use your account.
    </ConfirmRemoval>
  </component>
</template>
