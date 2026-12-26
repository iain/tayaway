<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { BanknotesIcon, XCircleIcon } from '@heroicons/vue/24/outline'
import BaseCard from '@/components/common/BaseCard.vue'
import SectionHeading from '@/components/common/SectionHeading.vue'
import DefinitionRow from '@/components/common/DefinitionRow.vue'
import AppButton from '@/components/common/AppButton.vue'
import IconButton from '@/components/common/IconButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import { useEditor } from '@/composables/useEditor'
import { formatIban, normalizeIban, validateIban } from '@/utils/iban'

const authStore = useAuthStore()
const { user } = storeToRefs(authStore)

const ibanInputRef = useTemplateRef<HTMLInputElement>('ibanInputRef')
const holderNameInputRef =
  useTemplateRef<HTMLInputElement>('holderNameInputRef')

const ibanEditor = useEditor({
  // The stored one is only shown in part, so it's always typed anew
  values: () => ({ iban: '' }),
  tidy: ({ iban }) => ({ iban: normalizeIban(iban) }),
  save: (changes) => authStore.updateProfile(changes),
  focus: () => ibanInputRef.value?.focus(),
})
const holderNameEditor = useEditor({
  values: () => ({ ibanHolderName: user.value?.ibanHolderName ?? '' }),
  tidy: ({ ibanHolderName }) => ({ ibanHolderName: ibanHolderName.trim() }),
  save: (changes) => authStore.updateProfile(changes),
  focus: () => holderNameInputRef.value?.focus(),
})

const ibanError = computed(() => validateIban(ibanEditor.draft.iban))
const canSaveIban = computed(
  () =>
    normalizeIban(ibanEditor.draft.iban).length > 0 && ibanError.value === null
)
const canSaveHolderName = computed(
  () => holderNameEditor.draft.ibanHolderName.trim().length > 0
)

// Reformat in-place as the user types — uppercases, groups into fours — and
// keeps the cursor where they expect it by counting non-space chars before
// the old cursor and re-anchoring there in the new formatted string.
function onIbanInput(event: Event): void {
  const input = event.target as HTMLInputElement
  const oldCursor = input.selectionStart ?? input.value.length
  const oldValue = input.value
  const charsBeforeCursor = oldValue
    .slice(0, oldCursor)
    .replace(/\s/g, '').length

  const formatted = formatIban(oldValue)
  ibanEditor.draft.iban = formatted

  let newCursor = 0
  let counted = 0
  while (newCursor < formatted.length && counted < charsBeforeCursor) {
    if (formatted[newCursor] !== ' ') counted++
    newCursor++
  }

  void nextTick(() => input.setSelectionRange(newCursor, newCursor))
}

async function saveIban(): Promise<void> {
  if (canSaveIban.value) {
    await ibanEditor.save()
  }
}

async function saveHolderName(): Promise<void> {
  if (canSaveHolderName.value) {
    await holderNameEditor.save()
  }
}
</script>

<template>
  <div>
    <SectionHeading :icon="BanknotesIcon" title="Payment" />
    <BaseCard padded>
      <p class="text-ink-muted mb-2 text-sm">
        Adding your IBAN lets others pay you with a single QR code scan when
        settling shared expenses. Your IBAN is stored securely and never shared
        with other members, and is only used server-side to generate payment QR
        codes.
      </p>

      <dl class="divide-line divide-y">
        <DefinitionRow
          label="IBAN"
          value-class="truncate font-mono"
          edit-label="Edit IBAN"
          edit-testid="edit-iban-button"
          :editing="ibanEditor.isOpen"
          @edit="ibanEditor.open()"
        >
          {{ user?.iban ?? 'Not set' }}
          <template #editor>
            <div>
              <form
                class="flex flex-wrap items-center gap-2"
                :aria-busy="ibanEditor.saving"
                @submit.prevent="saveIban"
              >
                <input
                  ref="ibanInputRef"
                  :value="ibanEditor.draft.iban"
                  type="text"
                  aria-label="IBAN"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="NL00 BANK 0000 0000 00"
                  :maxlength="42"
                  :disabled="ibanEditor.saving"
                  :aria-invalid="ibanError !== null"
                  class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-1.5 font-mono text-base outline-1 -outline-offset-1 placeholder:font-mono focus:outline-2 focus:outline-offset-2 sm:text-sm/6"
                  @input="onIbanInput"
                  @keyup.escape="ibanEditor.cancel()"
                />
                <AppButton
                  type="submit"
                  size="sm"
                  :disabled="!canSaveIban"
                  :loading="ibanEditor.saving"
                >
                  Save
                </AppButton>
                <TextButton
                  variant="secondary"
                  :disabled="ibanEditor.saving"
                  @click="ibanEditor.cancel()"
                >
                  Cancel
                </TextButton>
                <IconButton
                  v-if="user?.iban"
                  size="compact"
                  variant="danger"
                  label="Remove IBAN"
                  :disabled="ibanEditor.saving"
                  @click="ibanEditor.send({ iban: '' })"
                >
                  <XCircleIcon class="size-5" />
                </IconButton>
              </form>
              <p
                v-if="ibanError"
                aria-live="polite"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ ibanError }}
              </p>
              <p
                v-if="ibanEditor.error"
                role="alert"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ ibanEditor.error }}
              </p>
            </div>
          </template>
        </DefinitionRow>

        <DefinitionRow
          label="Name on bank account"
          value-class="truncate"
          edit-label="Edit name on bank account"
          edit-testid="edit-iban-holder-name-button"
          :editing="holderNameEditor.isOpen"
          @edit="holderNameEditor.open()"
        >
          <template v-if="user?.ibanHolderName">
            {{ user.ibanHolderName }}
          </template>
          <template v-else>
            <span class="text-ink-muted">
              {{ user?.name ? `${user.name} (your display name)` : 'Not set' }}
            </span>
          </template>
          <template #editor>
            <div>
              <form
                class="flex flex-wrap items-center gap-2"
                :aria-busy="holderNameEditor.saving"
                @submit.prevent="saveHolderName"
              >
                <input
                  ref="holderNameInputRef"
                  v-model="holderNameEditor.draft.ibanHolderName"
                  type="text"
                  aria-label="Name on bank account"
                  autocomplete="cc-name"
                  placeholder="Exactly as on your bank account"
                  :maxlength="70"
                  :disabled="holderNameEditor.saving"
                  class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-1.5 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 sm:text-sm/6"
                  @keyup.escape="holderNameEditor.cancel()"
                />
                <AppButton
                  type="submit"
                  size="sm"
                  :disabled="!canSaveHolderName"
                  :loading="holderNameEditor.saving"
                >
                  Save
                </AppButton>
                <TextButton
                  variant="secondary"
                  :disabled="holderNameEditor.saving"
                  @click="holderNameEditor.cancel()"
                >
                  Cancel
                </TextButton>
                <IconButton
                  v-if="user?.ibanHolderName"
                  size="compact"
                  variant="danger"
                  label="Remove name on bank account"
                  :disabled="holderNameEditor.saving"
                  @click="holderNameEditor.send({ ibanHolderName: '' })"
                >
                  <XCircleIcon class="size-5" />
                </IconButton>
              </form>
              <p
                v-if="holderNameEditor.error"
                role="alert"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ holderNameEditor.error }}
              </p>
            </div>
          </template>
        </DefinitionRow>
      </dl>
    </BaseCard>
  </div>
</template>
