<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { mayHaveWorked, wasRefused } from '@/api/networkError'
import { useAuthStore } from '@/stores/auth'
import AppButton from '@/components/common/AppButton.vue'
import appIcon from '@/assets/app-icon.svg'
import { useOnlineOnly } from '@/composables/useOnlineOnly'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const { available: online, reason: offlineReason } = useOnlineOnly('signIn')

const token = route.query.token as string | undefined
const verifying = ref(false)
const error = ref(
  token ? '' : 'This link is incomplete. Open the full link from your email.'
)
const failed = ref(false)
// Whether any try may have used the link
const mayBeUsed = ref(false)

async function handleSignIn() {
  if (!token) return
  verifying.value = true

  try {
    await authStore.verifyToken(token)
    void router.push('/')
  } catch (e) {
    if (wasRefused(e)) {
      error.value =
        'This login link has expired or was already used. Request a new one to log in.'
    } else {
      failed.value = true
    }
    if (mayHaveWorked(e)) {
      mayBeUsed.value = true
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
      <img :src="appIcon" alt="Tayaway" class="mx-auto mb-8 size-16" />
      <div v-if="!error">
        <h1 class="text-ink mb-2 text-2xl font-bold">Log in to Tayaway</h1>
        <p class="text-ink-muted mb-8 text-sm/6">
          Click the button below to complete login.
        </p>
        <p
          v-if="failed && !verifying"
          role="alert"
          data-testid="verify-failed"
          class="mb-6 text-sm text-red-400"
        >
          Couldn't log you in. Try again in a moment.
        </p>
        <AppButton
          data-testid="confirm-login"
          variant="amber"
          :loading="verifying"
          :disabled="!online"
          loading-label="Logging in..."
          full-width
          @click="handleSignIn"
        >
          Log in
        </AppButton>
        <p
          v-if="offlineReason"
          data-testid="online-only-reason"
          class="text-ink-muted mt-4 text-sm"
        >
          {{ offlineReason }}
        </p>
      </div>

      <div v-else>
        <h1 class="text-ink mb-4 text-2xl font-bold">Verification Failed</h1>
        <div role="alert" class="mb-6 space-y-6 text-sm">
          <p data-testid="verify-error" class="text-red-400">{{ error }}</p>
          <p v-if="mayBeUsed" class="text-ink-muted">
            You may be logged in already, by an earlier try. Go back to login to
            find out.
          </p>
        </div>
        <AppButton variant="amber" to="/login">Back to login</AppButton>
      </div>
    </div>
  </main>
</template>
