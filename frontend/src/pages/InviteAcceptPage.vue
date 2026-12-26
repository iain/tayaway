<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { rawApi } from '@/api/client'
import { wasRefused } from '@/api/networkError'
import type { InviteInfoResponse } from '@/types'
import AppButton from '@/components/common/AppButton.vue'
import appIcon from '@/assets/app-icon.svg'
import { useOnlineOnly } from '@/composables/useOnlineOnly'

const NOT_VALID =
  'This invitation is no longer valid. It may have expired or already been used.'

const route = useRoute()

const token = route.query.token as string | undefined
const loading = ref(true)
const accepting = ref(false)
const workspaceName = ref('')
const email = ref('')
const error = ref(token ? '' : 'Invalid invitation link. Missing token.')
const accepted = ref(false)
// Whether the server didn't answer the last time it was asked to load or
// accept the invitation
const loadUnanswered = ref(false)
const acceptUnanswered = ref(false)

// Offline the invite can't be looked up: say so rather than call it
// invalid, and look it up once back online (SYNC-G-706)
const { available: online, reason: offlineReason } =
  useOnlineOnly('acceptInvite')

watch(
  online,
  (isOnline) => {
    if (isOnline && loading.value) {
      void loadInvite()
    }
  },
  { immediate: true }
)

async function loadInvite(): Promise<void> {
  if (!token) {
    loading.value = false
    return
  }

  loadUnanswered.value = false
  try {
    const { data } = await rawApi.get<InviteInfoResponse>(
      `/invites/info?token=${encodeURIComponent(token)}`,
      { silent: true }
    )
    workspaceName.value = data.workspaceName
    email.value = data.email
    loading.value = false
  } catch (e) {
    if (wasRefused(e)) {
      error.value = NOT_VALID
      loading.value = false
    } else {
      loadUnanswered.value = true
    }
  }
}

async function handleAccept() {
  if (!token) return
  accepting.value = true

  try {
    await rawApi.post('/invites/accept', { token }, { silent: true })
    accepted.value = true
  } catch (e) {
    if (wasRefused(e)) {
      error.value = NOT_VALID
    } else {
      acceptUnanswered.value = true
    }
    accepting.value = false
  }
}
</script>

<template>
  <main
    class="bg-surface-page dark flex min-h-screen items-center justify-center"
  >
    <div class="w-full max-w-md px-6 text-center">
      <img :src="appIcon" alt="Tayaway" class="mx-auto mb-8 size-16" />

      <div v-if="loading && offlineReason" data-testid="online-only-reason">
        <p class="text-ink-muted">{{ offlineReason }}</p>
      </div>

      <div v-else-if="loading && loadUnanswered">
        <p role="alert" class="mb-6 text-sm text-red-400">
          Couldn't load your invitation. Check your connection and try again.
        </p>
        <AppButton
          data-testid="retry-invite"
          variant="amber"
          full-width
          @click="loadInvite"
        >
          Try again
        </AppButton>
      </div>

      <!-- Loading state -->
      <div v-else-if="loading">
        <p class="text-ink-muted">Loading invitation...</p>
      </div>

      <!-- Error state -->
      <div v-else-if="error">
        <h1 class="text-ink mb-4 text-2xl font-bold">Invitation Invalid</h1>
        <p role="alert" class="mb-6 text-sm text-red-400">
          {{ error }}
        </p>
        <p v-if="acceptUnanswered" class="text-ink-muted mb-6 text-sm">
          You may have joined already, by your first try. Check your email for a
          login link.
        </p>
        <AppButton variant="amber" to="/login">Go to login</AppButton>
      </div>

      <!-- Accepted state -->
      <div v-else-if="accepted">
        <h1 class="text-ink mb-2 text-2xl font-bold">
          You've joined {{ workspaceName }}
        </h1>
        <p class="text-ink-muted mb-6 text-sm/6">
          Check your email for a login link.
        </p>
        <AppButton variant="amber" to="/login">Go to login</AppButton>
      </div>

      <!-- Accept invitation state -->
      <div v-else>
        <h1 class="text-ink mb-8 text-2xl font-bold">
          Join {{ workspaceName }}
        </h1>
        <p
          v-if="acceptUnanswered && !accepting"
          role="alert"
          class="mb-6 text-sm text-red-400"
        >
          Couldn't accept the invitation. Check your connection and try again.
        </p>
        <AppButton
          data-testid="accept-invite"
          variant="amber"
          :loading="accepting"
          :disabled="!online"
          loading-label="Accepting..."
          full-width
          @click="handleAccept"
        >
          Accept invitation
        </AppButton>
        <p
          v-if="offlineReason"
          data-testid="online-only-reason"
          class="text-ink-muted mt-4 text-sm"
        >
          {{ offlineReason }}
        </p>
      </div>
    </div>
  </main>
</template>
