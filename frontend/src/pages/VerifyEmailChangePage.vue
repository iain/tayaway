<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, type RouteLocationRaw } from 'vue-router'
import type { ApiError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import AppButton from '@/components/common/AppButton.vue'

const route = useRoute()
const authStore = useAuthStore()

const token = route.query.token as string | undefined
const verifying = ref(false)
const success = ref(false)
const loginPage = ref<RouteLocationRaw>({ name: 'login' })
const error = ref(token ? '' : 'Invalid verification link. Missing token.')
const unanswered = ref(false)

// The server says this about the link itself, so trying again won't help.
// Anything else says nothing about the link.
function refusalOf(e: unknown): string | null {
  const { status, message } = (e ?? {}) as Partial<ApiError>
  if (status === 400 && message) {
    return message
  } else {
    return null
  }
}

function explain(refusal: string): string {
  if (unanswered.value) {
    // The earlier try can have used up the link
    return `${refusal.replace(/\.$/, '')}. Your address may already have been changed by your first try: log in with the new one to find out.`
  } else {
    return refusal
  }
}

async function handleVerify() {
  if (!token) return
  verifying.value = true

  const wasSignedIn = authStore.isAuthenticated
  try {
    await authStore.verifyEmailChange(token)
    if (wasSignedIn && !authStore.isAuthenticated) {
      // So that it says which unsent changes are kept
      loginPage.value = { name: 'login', query: { reason: 'session_revoked' } }
    }
    success.value = true
  } catch (e) {
    const refusal = refusalOf(e)
    if (refusal) {
      error.value = explain(refusal)
    } else {
      unanswered.value = true
    }
    verifying.value = false
  }
}
</script>

<template>
  <main
    class="bg-surface-page dark flex min-h-screen items-center justify-center"
  >
    <div class="w-full max-w-md px-6 text-center">
      <div v-if="success" data-testid="email-change-success">
        <h1 class="text-ink mb-2 text-2xl font-bold">Email updated</h1>
        <p class="text-ink-muted mb-8 text-sm/6">
          Your email address has been changed successfully.
        </p>
        <AppButton :to="loginPage">Go to login</AppButton>
      </div>

      <div v-else-if="!error">
        <h1 class="text-ink mb-2 text-2xl font-bold">Confirm email change</h1>
        <p class="text-ink-muted mb-8 text-sm/6">
          Click the button below to confirm your new email address.
        </p>
        <p
          v-if="unanswered && !verifying"
          role="alert"
          data-testid="email-change-unanswered"
          class="mb-6 text-sm text-red-400"
        >
          Couldn't confirm your new address. Check your connection and try
          again.
        </p>
        <AppButton
          data-testid="confirm-email-change"
          :loading="verifying"
          loading-label="Confirming..."
          full-width
          @click="handleVerify"
        >
          Confirm email change
        </AppButton>
      </div>

      <div v-else data-testid="email-change-error">
        <h1 class="text-ink mb-4 text-2xl font-bold">Verification Failed</h1>
        <p data-testid="error-message" class="mb-6 text-sm text-red-400">
          {{ error }}
        </p>
        <p class="text-ink-muted mb-6 text-sm">
          You can request a new link in your login settings.
        </p>
        <AppButton v-if="authStore.isAuthenticated" to="/settings/login">
          Go to login settings
        </AppButton>
        <AppButton v-else to="/login">Back to login</AppButton>
      </div>
    </div>
  </main>
</template>
