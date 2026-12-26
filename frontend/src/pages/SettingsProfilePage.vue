<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { UserIcon, XCircleIcon } from '@heroicons/vue/24/outline'
import { formatBirthday, formatDateDisplay, localIsoDate } from '@/utils/date'
import { useEditor } from '@/composables/useEditor'
import { useLocale } from '@/composables/useLocale'
import BaseCard from '@/components/common/BaseCard.vue'
import SectionHeading from '@/components/common/SectionHeading.vue'
import DefinitionRow from '@/components/common/DefinitionRow.vue'
import AppButton from '@/components/common/AppButton.vue'
import IconButton from '@/components/common/IconButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import LocationInput from '@/components/form/LocationInput.vue'
import TimezoneSelect from '@/components/form/TimezoneSelect.vue'
import { deviceTimezone, formatZoneName } from '@/utils/timezone'
import { TEXT_LIMITS } from '@/constants/limits'

const authStore = useAuthStore()
const { user } = storeToRefs(authStore)
const { locale } = useLocale()

// How the display zone reads when no explicit preference is set.
const deviceZone = computed(() => deviceTimezone())
const timezoneDisplay = computed(() =>
  user.value?.timezone
    ? formatZoneName(user.value.timezone)
    : `Automatic (${formatZoneName(deviceZone.value)})`
)

// The native picker honours `max` and disables future dates; the backend
// enforces the same in update_profile so the keyboard-typed path is covered too.
const todayIso = computed(() => localIsoDate())

const nameInputRef = useTemplateRef<HTMLInputElement>('nameInputRef')
const phoneInputRef = useTemplateRef<HTMLInputElement>('phoneInputRef')
const birthdayInputRef = useTemplateRef<HTMLInputElement>('birthdayInputRef')
const locationRef =
  useTemplateRef<InstanceType<typeof LocationInput>>('locationRef')
const timezoneRef =
  useTemplateRef<InstanceType<typeof TimezoneSelect>>('timezoneRef')

// Each field is edited and saved on its own, and several can be open at once
const nameEditor = useEditor({
  values: () => ({ name: user.value?.name ?? '' }),
  tidy: ({ name }) => ({ name: name.trim() }),
  save: (changes) => authStore.updateProfile(changes),
  focus: () => nameInputRef.value?.focus(),
})
const phoneEditor = useEditor({
  values: () => ({ phoneNumber: user.value?.phoneNumber ?? '' }),
  tidy: ({ phoneNumber }) => ({ phoneNumber: phoneNumber.trim() }),
  save: (changes) => authStore.updateProfile(changes),
  focus: () => phoneInputRef.value?.focus(),
})
const birthdayEditor = useEditor({
  values: () => ({ birthday: user.value?.birthday ?? '' }),
  save: (changes) => authStore.updateProfile(changes),
  focus: () => birthdayInputRef.value?.focus(),
})
const NO_ADDRESS = { locationName: '', latitude: null, longitude: null }
const addressEditor = useEditor<{
  locationName: string
  latitude: number | null
  longitude: number | null
}>({
  values: () => ({
    locationName: user.value?.locationName ?? '',
    latitude: user.value?.latitude ?? null,
    longitude: user.value?.longitude ?? null,
  }),
  tidy: (address) => {
    const locationName = address.locationName.trim()
    if (locationName) {
      return { ...address, locationName }
    } else {
      return NO_ADDRESS
    }
  },
  groups: [['locationName', 'latitude', 'longitude']],
  save: (changes) => authStore.updateProfile(changes),
  focus: () => locationRef.value?.focus(),
})
const timezoneEditor = useEditor({
  // "" follows this device, and clears to NULL on the server
  values: () => ({ timezone: user.value?.timezone ?? '' }),
  save: (changes) => authStore.updateProfile(changes),
  focus: () => timezoneRef.value?.focus(),
})

async function saveName(): Promise<void> {
  if (nameEditor.draft.name.trim()) {
    await nameEditor.save()
  }
}
</script>

<template>
  <div>
    <SectionHeading :icon="UserIcon" title="About you" />
    <BaseCard padded>
      <dl class="divide-line divide-y">
        <DefinitionRow
          label="Name"
          edit-label="Edit name"
          edit-testid="edit-name-button"
          :editing="nameEditor.isOpen"
          @edit="nameEditor.open()"
        >
          {{ user?.name ?? 'Not set' }}
          <template #editor>
            <div>
              <form
                class="flex flex-wrap items-center gap-2"
                :aria-busy="nameEditor.saving"
                @submit.prevent="saveName"
              >
                <input
                  ref="nameInputRef"
                  v-model="nameEditor.draft.name"
                  type="text"
                  aria-label="Name"
                  autocomplete="name"
                  placeholder="Your name"
                  :maxlength="TEXT_LIMITS.name"
                  :disabled="nameEditor.saving"
                  class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-1.5 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 sm:text-sm/6"
                  @keyup.escape="nameEditor.cancel()"
                />
                <AppButton
                  type="submit"
                  size="sm"
                  :disabled="!nameEditor.draft.name.trim()"
                  :loading="nameEditor.saving"
                >
                  Save
                </AppButton>
                <TextButton
                  variant="secondary"
                  :disabled="nameEditor.saving"
                  @click="nameEditor.cancel()"
                >
                  Cancel
                </TextButton>
              </form>
              <p
                v-if="nameEditor.error"
                role="alert"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ nameEditor.error }}
              </p>
            </div>
          </template>
        </DefinitionRow>
        <DefinitionRow
          label="Phone"
          value-class="truncate"
          edit-label="Edit phone"
          edit-testid="edit-contact-button"
          :editing="phoneEditor.isOpen"
          @edit="phoneEditor.open()"
        >
          {{ user?.phoneNumber || 'Not set' }}
          <template #editor>
            <div>
              <form
                class="flex flex-wrap items-center gap-2"
                :aria-busy="phoneEditor.saving"
                @submit.prevent="phoneEditor.save()"
              >
                <input
                  ref="phoneInputRef"
                  v-model="phoneEditor.draft.phoneNumber"
                  type="tel"
                  aria-label="Phone"
                  autocomplete="tel"
                  placeholder="Phone number"
                  :maxlength="TEXT_LIMITS.phone"
                  :disabled="phoneEditor.saving"
                  class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-1.5 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 sm:text-sm/6"
                  @keyup.escape="phoneEditor.cancel()"
                />
                <AppButton
                  type="submit"
                  size="sm"
                  :loading="phoneEditor.saving"
                >
                  Save
                </AppButton>
                <TextButton
                  variant="secondary"
                  :disabled="phoneEditor.saving"
                  @click="phoneEditor.cancel()"
                >
                  Cancel
                </TextButton>
                <IconButton
                  v-if="user?.phoneNumber"
                  size="compact"
                  variant="danger"
                  label="Remove phone"
                  :disabled="phoneEditor.saving"
                  @click="phoneEditor.send({ phoneNumber: '' })"
                >
                  <XCircleIcon class="size-5" />
                </IconButton>
              </form>
              <p
                v-if="phoneEditor.error"
                role="alert"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ phoneEditor.error }}
              </p>
            </div>
          </template>
        </DefinitionRow>

        <DefinitionRow
          label="Birthday"
          edit-label="Edit birthday"
          edit-testid="edit-birthday-button"
          :editing="birthdayEditor.isOpen"
          @edit="birthdayEditor.open()"
        >
          {{
            user?.birthday ? formatBirthday(user.birthday, locale) : 'Not set'
          }}
          <template #editor>
            <div>
              <form
                class="flex flex-wrap items-center gap-2"
                :aria-busy="birthdayEditor.saving"
                @submit.prevent="birthdayEditor.save()"
              >
                <input
                  ref="birthdayInputRef"
                  v-model="birthdayEditor.draft.birthday"
                  aria-label="Birthday"
                  type="date"
                  :max="todayIso"
                  :disabled="birthdayEditor.saving"
                  class="bg-surface-sunken text-ink outline-line focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-1.5 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 sm:text-sm/6 dark:[color-scheme:dark]"
                  @keyup.escape="birthdayEditor.cancel()"
                />
                <AppButton
                  type="submit"
                  size="sm"
                  :loading="birthdayEditor.saving"
                >
                  Save
                </AppButton>
                <TextButton
                  variant="secondary"
                  :disabled="birthdayEditor.saving"
                  @click="birthdayEditor.cancel()"
                >
                  Cancel
                </TextButton>
                <IconButton
                  v-if="user?.birthday"
                  size="compact"
                  variant="danger"
                  label="Remove birthday"
                  :disabled="birthdayEditor.saving"
                  @click="birthdayEditor.send({ birthday: '' })"
                >
                  <XCircleIcon class="size-5" />
                </IconButton>
              </form>
              <p
                v-if="birthdayEditor.draft.birthday"
                data-testid="birthday-preview"
                class="text-ink-muted mt-1 text-sm"
              >
                {{ formatDateDisplay(birthdayEditor.draft.birthday, locale) }}
              </p>
              <p
                v-if="birthdayEditor.error"
                role="alert"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ birthdayEditor.error }}
              </p>
            </div>
          </template>
        </DefinitionRow>

        <DefinitionRow
          label="Address"
          value-class="truncate"
          edit-label="Edit address"
          edit-testid="edit-address-button"
          :editing="addressEditor.isOpen"
          @edit="addressEditor.open()"
        >
          {{ user?.locationName || 'Not set' }}
          <template #editor>
            <div :aria-busy="addressEditor.saving">
              <LocationInput
                ref="locationRef"
                v-model="addressEditor.draft.locationName"
                aria-label="Address"
                :latitude="addressEditor.draft.latitude"
                :longitude="addressEditor.draft.longitude"
                :maxlength="TEXT_LIMITS.name"
                :disabled="addressEditor.saving"
                @update:latitude="addressEditor.draft.latitude = $event"
                @update:longitude="addressEditor.draft.longitude = $event"
              />
              <div class="mt-2 flex flex-wrap items-center gap-2">
                <AppButton
                  size="sm"
                  :loading="addressEditor.saving"
                  @click="addressEditor.save()"
                >
                  Save
                </AppButton>
                <TextButton
                  variant="secondary"
                  :disabled="addressEditor.saving"
                  @click="addressEditor.cancel()"
                >
                  Cancel
                </TextButton>
                <IconButton
                  v-if="user?.locationName"
                  size="compact"
                  variant="danger"
                  label="Remove address"
                  :disabled="addressEditor.saving"
                  @click="addressEditor.send(NO_ADDRESS)"
                >
                  <XCircleIcon class="size-5" />
                </IconButton>
              </div>
              <p
                v-if="addressEditor.error"
                role="alert"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ addressEditor.error }}
              </p>
            </div>
          </template>
        </DefinitionRow>

        <DefinitionRow
          label="Time zone"
          value-class="truncate"
          edit-label="Edit time zone"
          edit-testid="edit-timezone-button"
          :editing="timezoneEditor.isOpen"
          @edit="timezoneEditor.open()"
        >
          {{ timezoneDisplay }}
          <template #editor>
            <div :aria-busy="timezoneEditor.saving">
              <TimezoneSelect
                id="profile-timezone"
                ref="timezoneRef"
                v-model="timezoneEditor.draft.timezone"
                label="Time zone"
                auto-label="Automatic (follow this device)"
                hide-label
                :effective-zone="deviceZone"
                :disabled="timezoneEditor.saving"
              />
              <div class="mt-2 flex flex-wrap items-center gap-2">
                <AppButton
                  size="sm"
                  :loading="timezoneEditor.saving"
                  @click="timezoneEditor.save()"
                >
                  Save
                </AppButton>
                <TextButton
                  variant="secondary"
                  :disabled="timezoneEditor.saving"
                  @click="timezoneEditor.cancel()"
                >
                  Cancel
                </TextButton>
              </div>
              <p
                v-if="timezoneEditor.error"
                role="alert"
                class="text-state-danger-ink mt-1 text-sm"
              >
                {{ timezoneEditor.error }}
              </p>
            </div>
          </template>
        </DefinitionRow>
      </dl>
    </BaseCard>
  </div>
</template>
