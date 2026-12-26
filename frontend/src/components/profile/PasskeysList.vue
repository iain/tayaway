<script setup lang="ts">
import { ref, nextTick, watch } from 'vue'
import { PencilIcon, TrashIcon, ArrowPathIcon } from '@heroicons/vue/24/outline'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores'
import { useLocale } from '@/composables/useLocale'
import { formatDateShort } from '@/utils/date'
import type { Passkey } from '@/types'
import AppButton from '@/components/common/AppButton.vue'
import IconButton from '@/components/common/IconButton.vue'
import BaseModal from '@/components/common/BaseModal.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormActions from '@/components/form/FormActions.vue'
import ConfirmRemoval from '@/components/profile/ConfirmRemoval.vue'
import { useOnlineOnly } from '@/composables/useOnlineOnly'

const authStore = useAuthStore()
const { available: online, reason: offlineReason } =
  useOnlineOnly('managePasskeys')
const notifications = useNotificationsStore()
const { locale } = useLocale()

const passkeys = ref<Passkey[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

// --- Registration modal state ---
const registerOpen = ref(false)
const registerStep = ref<'ready' | 'ceremony' | 'name' | 'error'>('ready')
const registerError = ref<string | null>(null)
const registerSaving = ref(false)
const pendingPasskey = ref<Passkey | null>(null)
const passkeyName = ref('')

// --- Inline rename state ---
const editingId = ref<string | null>(null)
const editName = ref('')

async function fetchPasskeys() {
  loading.value = true
  error.value = null
  try {
    passkeys.value = await authStore.listPasskeys()
  } catch {
    error.value = 'Could not load passkeys. Please try again.'
  } finally {
    loading.value = false
  }
}

function openRegisterModal() {
  registerOpen.value = true
  registerStep.value = 'ready'
  registerError.value = null
  pendingPasskey.value = null
  passkeyName.value = ''
}

async function startCeremony() {
  registerStep.value = 'ceremony'
  registerError.value = null

  try {
    const passkey = await authStore.registerPasskey()
    pendingPasskey.value = passkey
    passkeyName.value = passkey.name || ''
    registerStep.value = 'name'
    void nextTick(() => document.getElementById('passkey-name')?.focus())
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    if (name === 'NotAllowedError') {
      registerOpen.value = false
      return
    }
    if (name === 'InvalidStateError') {
      registerError.value =
        'This authenticator is already registered. Use a different device or security key.'
      registerStep.value = 'error'
      return
    }
    registerError.value = 'Failed to register passkey. Please try again.'
    registerStep.value = 'error'
  }
}

async function savePasskeyName() {
  if (!pendingPasskey.value) return
  const name = passkeyName.value.trim()
  if (!name) return

  registerSaving.value = true
  try {
    const updated = await authStore.renamePasskey(pendingPasskey.value.id, name)
    passkeys.value.unshift(updated)
    pendingPasskey.value = null // Clear before closing to prevent double-add in closeRegisterModal
    registerOpen.value = false
    notifications.showInfo('Passkey added')
  } catch {
    registerError.value = 'Failed to save name. Please try again.'
  } finally {
    registerSaving.value = false
  }
}

async function closeRegisterModal() {
  // Canceling deletes the passkey — name is mandatory
  if (pendingPasskey.value) {
    try {
      await authStore.deletePasskey(pendingPasskey.value.id)
    } catch {
      // It still signs you in, so it can't go unseen
      passkeys.value.unshift(pendingPasskey.value)
      notifications.showError(
        "The new passkey couldn't be deleted, so it's in your list."
      )
    }
    pendingPasskey.value = null
  }
  registerOpen.value = false
}

// --- Inline rename ---
function startEditing(passkey: Passkey) {
  editingId.value = passkey.id
  editName.value = passkey.name || ''
  void nextTick(() => {
    const input = document.getElementById(`rename-${passkey.id}`)
    input?.focus()
  })
}

async function saveEdit(id: string) {
  const name = editName.value.trim()
  if (!name) {
    editingId.value = null
    return
  }

  const original = passkeys.value.find((p) => p.id === id)
  if (original && original.name === name) {
    editingId.value = null
    return
  }

  passkeys.value = passkeys.value.map((p) => (p.id === id ? { ...p, name } : p))
  editingId.value = null

  try {
    await authStore.renamePasskey(id, name)
  } catch {
    if (original) {
      passkeys.value = passkeys.value.map((p) => (p.id === id ? original : p))
    }
  }
}

function cancelEdit() {
  editingId.value = null
}

// --- Delete ---
// The one the user is asked about, or was last
const deleting = ref<Passkey | null>(null)
const askingToDelete = ref(false)

function askToDelete(passkey: Passkey) {
  editingId.value = null
  deleting.value = passkey
  askingToDelete.value = true
}

function deletePasskey(): Promise<void> {
  return authStore.deletePasskey(deleting.value!.id)
}

function onDeleted() {
  passkeys.value = passkeys.value.filter((p) => p.id !== deleting.value?.id)
  askingToDelete.value = false
  notifications.showInfo('Passkey deleted')
}

function formatDate(iso: string): string {
  return formatDateShort(iso, locale.value)
}

// Offline the list can't be read: it says so, and loads once back online
watch(
  online,
  (isOnline) => {
    if (isOnline && loading.value) {
      void fetchPasskeys()
    }
  },
  { immediate: true }
)
</script>

<template>
  <div>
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
      Loading passkeys...
    </div>

    <div
      v-else-if="error"
      role="alert"
      class="text-state-danger-ink py-4 text-sm"
    >
      {{ error }}
    </div>

    <template v-else>
      <ul v-if="passkeys.length > 0" class="divide-line divide-y">
        <li
          v-for="passkey in passkeys"
          :key="passkey.id"
          class="flex items-center justify-between py-4"
        >
          <div class="min-w-0 flex-1">
            <form
              v-if="editingId === passkey.id"
              class="flex items-center gap-2"
              @submit.prevent="saveEdit(passkey.id)"
            >
              <label :for="`rename-${passkey.id}`" class="sr-only">
                Rename passkey
              </label>
              <input
                :id="`rename-${passkey.id}`"
                v-model="editName"
                type="text"
                maxlength="100"
                placeholder="Enter a name"
                class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus block min-w-0 flex-1 rounded-md px-2 py-1 text-sm outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2"
                @keydown.escape="cancelEdit"
              />
              <AppButton type="submit" size="sm"> Save </AppButton>
              <AppButton size="sm" variant="secondary" @click="cancelEdit">
                Cancel
              </AppButton>
            </form>

            <template v-else>
              <p class="text-ink truncate text-sm font-medium">
                {{ passkey.name || 'Unnamed passkey' }}
              </p>
              <p class="text-ink-muted mt-0.5 text-xs">
                Added {{ formatDate(passkey.createdAt) }}
              </p>
            </template>
          </div>
          <div
            v-if="editingId !== passkey.id"
            class="ml-4 flex shrink-0 items-center gap-1"
          >
            <IconButton
              label="Rename passkey"
              :disabled="!online"
              @click="startEditing(passkey)"
            >
              <PencilIcon class="size-4" />
            </IconButton>
            <IconButton
              variant="danger"
              label="Delete passkey"
              :disabled="!online"
              @click="askToDelete(passkey)"
            >
              <TrashIcon class="size-4" />
            </IconButton>
          </div>
        </li>
      </ul>

      <p v-else class="text-ink-muted py-4 text-sm">
        No passkeys registered. Add a passkey for faster, more secure sign-in.
      </p>

      <div class="mt-4">
        <AppButton
          variant="secondary"
          :disabled="!online"
          @click="openRegisterModal"
        >
          Add passkey
        </AppButton>
        <p
          v-if="offlineReason"
          data-testid="online-only-reason"
          class="text-ink-muted mt-2 text-xs"
        >
          {{ offlineReason }}
        </p>
      </div>
    </template>

    <ConfirmRemoval
      :open="askingToDelete"
      title="Delete passkey"
      confirm-label="Delete passkey"
      :offline-reason="offlineReason"
      :remove="deletePasskey"
      @close="askingToDelete = false"
      @removed="onDeleted"
    >
      <template v-if="deleting">
        Delete
        <strong class="text-ink">{{
          deleting.name || 'this unnamed passkey'
        }}</strong>? You can't sign in with it any more, and this can't be
        undone.
      </template>
    </ConfirmRemoval>

    <!-- Registration modal -->
    <BaseModal
      :open="registerOpen"
      title="Add Passkey"
      :prevent-close="registerStep === 'ceremony'"
      @close="closeRegisterModal"
    >
      <!-- Step 1: Ready to start -->
      <div v-if="registerStep === 'ready'" class="space-y-4">
        <p class="text-ink-muted text-sm">
          Your browser will ask you to verify your identity. This usually means
          using Touch ID, Face ID, Windows Hello, or a security key.
        </p>
        <div class="flex justify-end gap-x-6">
          <AppButton variant="secondary" @click="registerOpen = false">
            Cancel
          </AppButton>
          <AppButton autofocus @click="startCeremony"> Continue </AppButton>
        </div>
      </div>

      <!-- Step 2: Ceremony in progress -->
      <div
        v-else-if="registerStep === 'ceremony'"
        class="flex flex-col items-center gap-4 py-6"
      >
        <ArrowPathIcon class="text-ink-muted size-8 animate-spin" />
        <p class="text-ink-muted text-sm">
          Follow your browser's prompt to create a passkey...
        </p>
      </div>

      <!-- Step 3: Name the passkey -->
      <form
        v-else-if="registerStep === 'name'"
        class="space-y-4"
        @submit.prevent="savePasskeyName"
      >
        <p class="text-ink-muted text-sm">
          Give this passkey a name so you can identify it later.
        </p>

        <FormInput
          id="passkey-name"
          v-model="passkeyName"
          label="Passkey name"
          placeholder='e.g. "MacBook", "iPhone"'
          :maxlength="100"
          required
          :disabled="registerSaving"
        />

        <p v-if="registerError" class="text-state-danger-ink text-sm">
          {{ registerError }}
        </p>

        <FormActions
          submit-label="Save"
          :loading="registerSaving"
          :disabled="!passkeyName.trim()"
          @cancel="closeRegisterModal"
        />
      </form>

      <!-- Error during ceremony -->
      <div v-else-if="registerStep === 'error'" class="space-y-4">
        <p class="text-state-danger-ink text-sm">
          {{ registerError }}
        </p>
        <div class="flex justify-end">
          <AppButton variant="secondary" @click="registerOpen = false">
            Close
          </AppButton>
        </div>
      </div>
    </BaseModal>
  </div>
</template>
