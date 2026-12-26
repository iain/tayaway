<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { wasRefused } from '@/api/networkError'
import { useAuthStore } from '@/stores/auth'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { FormInput } from '@/components/form'
import AppButton from '@/components/common/AppButton.vue'
import { KeyIcon } from '@heroicons/vue/24/outline'
import appIcon from '@/assets/app-icon.svg'
import { useOnlineOnly } from '@/composables/useOnlineOnly'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const { available: online, reason: offlineReason } = useOnlineOnly('signIn')

const email = ref('')
const message = ref('')
const devLoginLink = ref('')
const error = ref('')
const loading = ref(false)
const passkeyLoading = ref(false)
const passkeyAvailable = ref(false)
const sessionRevoked = route.query.reason === 'session_revoked'
// An expired session keeps the queue for this user's next sign-in.
const keptChanges = ref(0)

const abortController = ref<AbortController | null>(null)

async function handleSubmit() {
  // Abort any pending conditional mediation when the user submits the email form
  abortController.value?.abort()
  abortController.value = null

  error.value = ''
  message.value = ''
  devLoginLink.value = ''
  loading.value = true

  try {
    const response = await authStore.requestLoginLink(email.value)
    message.value = response.message
    devLoginLink.value = response.loginLink ?? ''
    email.value = ''
  } catch (e) {
    if (wasRefused(e)) {
      error.value =
        'Could not send the login link. Check your email address and try again.'
    } else {
      error.value = 'Could not send the login link. Try again in a moment.'
    }
  } finally {
    loading.value = false
  }
}

async function handlePasskeyLogin() {
  error.value = ''
  message.value = ''
  passkeyLoading.value = true

  try {
    await authStore.authenticateWithPasskey()
    void router.push('/')
  } catch (e) {
    // Don't show error if user cancelled the ceremony
    if (e instanceof Error && e.name === 'NotAllowedError') return
    error.value = 'Passkey authentication failed. Please try again.'
  } finally {
    passkeyLoading.value = false
  }
}

async function countKeptChanges(): Promise<void> {
  try {
    keptChanges.value = await useCommandQueueStore().storedCount()
  } catch (e) {
    console.error('Could not read the queue:', e)
  }
}

onMounted(async () => {
  if (sessionRevoked) {
    void countKeptChanges()
  }

  // Check if WebAuthn is available
  if (!window.PublicKeyCredential) return
  passkeyAvailable.value = true

  // Start conditional mediation (passkey autofill) if supported
  const available =
    typeof PublicKeyCredential.isConditionalMediationAvailable === 'function' &&
    (await PublicKeyCredential.isConditionalMediationAvailable())
  if (!available) return

  try {
    abortController.value = new AbortController()
    await authStore.authenticateWithPasskey({
      mediation: 'conditional',
      signal: abortController.value.signal,
    })
    void router.push('/')
  } catch {
    // User cancelled or passkey failed — fall through to email form
  }
})

onUnmounted(() => {
  abortController.value?.abort()
})
</script>

<template>
  <main
    class="dark bg-surface-page flex min-h-screen flex-col items-center justify-center px-4"
  >
    <div class="w-full max-w-md">
      <img :src="appIcon" alt="Tayaway" class="mx-auto mb-8 size-16" />
    </div>
    <div
      class="border-line w-full max-w-md rounded-xl border bg-stone-800/40 p-8 shadow-xl sm:p-10"
    >
      <h1
        data-testid="login-title"
        class="text-ink mb-2 text-center text-2xl font-bold"
      >
        Log in to Tayaway
      </h1>
      <p class="text-ink-muted mb-8 text-center text-sm/6">
        We'll send you a login link. No password needed.
      </p>

      <div
        v-if="sessionRevoked"
        class="mb-6 rounded-md border border-amber-500/20 bg-amber-500/10 p-4"
      >
        <p class="text-sm text-amber-400">
          Your session has ended. Log in again to continue.
        </p>
        <p
          v-if="keptChanges > 0"
          data-testid="kept-changes"
          class="mt-2 text-sm text-amber-400"
        >
          Your
          {{
            keptChanges === 1
              ? '1 unsent change is'
              : `${keptChanges} unsent changes are`
          }}
          kept on this device and will be sent after you log in.
        </p>
      </div>

      <form class="space-y-6" @submit.prevent="handleSubmit">
        <FormInput
          id="email"
          v-model="email"
          label="Email address"
          type="email"
          placeholder="you@example.com"
          autocomplete="email webauthn"
          autofocus
          required
          :disabled="loading"
          data-testid="email-input"
        />

        <AppButton
          type="submit"
          data-testid="submit-button"
          variant="amber"
          :disabled="!email || !online"
          :loading="loading"
          loading-label="Sending..."
          full-width
        >
          Send login link
        </AppButton>
        <p
          v-if="offlineReason"
          data-testid="online-only-reason"
          class="text-ink-muted text-center text-sm"
        >
          {{ offlineReason }}
        </p>
      </form>

      <div v-if="passkeyAvailable" class="mt-4">
        <div class="my-4 flex items-center gap-3">
          <div class="h-px flex-1 bg-stone-700" />
          <span class="text-ink-muted text-sm">or</span>
          <div class="h-px flex-1 bg-stone-700" />
        </div>

        <AppButton
          data-testid="passkey-login-button"
          variant="secondary"
          :disabled="!online"
          :loading="passkeyLoading"
          loading-label="Authenticating..."
          full-width
          @click="handlePasskeyLogin"
        >
          <KeyIcon class="size-4" />
          Sign in with a passkey
        </AppButton>
      </div>

      <div
        v-if="message"
        data-testid="success-message"
        class="mt-6 rounded-md border border-green-500/20 bg-green-500/10 p-4"
      >
        <p class="text-sm text-green-400">
          {{ message }}
        </p>
        <a
          v-if="devLoginLink"
          data-testid="dev-login-link"
          :href="devLoginLink"
          class="mt-3 block text-sm font-medium text-green-300 underline"
        >
          Open login link (dev) &rarr;
        </a>
      </div>

      <div
        v-if="error"
        class="mt-6 rounded-md border border-red-500/20 bg-red-500/10 p-4"
      >
        <p class="text-sm text-red-400">
          {{ error }}
        </p>
      </div>
    </div>
  </main>
</template>
