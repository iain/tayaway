<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useRoute } from 'vue-router'
import { Cog6ToothIcon, Squares2X2Icon } from '@heroicons/vue/24/outline'
import BaseCard from '@/components/common/BaseCard.vue'
import SectionHeading from '@/components/common/SectionHeading.vue'
import DefinitionRow from '@/components/common/DefinitionRow.vue'
import AppButton from '@/components/common/AppButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import TimezoneSelect from '@/components/form/TimezoneSelect.vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useEditor } from '@/composables/useEditor'
import { formatZoneName } from '@/utils/timezone'
import { TEXT_LIMITS } from '@/constants/limits'
import FormCheckbox from '@/components/form/FormCheckbox.vue'
import {
  WORKSPACE_AREAS,
  areasOf,
  hasArea,
  type WorkspaceArea,
} from '@/utils/workspaceAreas'

const route = useRoute()
const workspaceStore = useWorkspaceStore()
const pool = useObjectPoolStore()

const workspaceId = computed(() => String(route.params.id ?? ''))
const workspace = computed(() => pool.get('workspace', workspaceId.value))

const nameInputRef = useTemplateRef<HTMLInputElement>('nameInputRef')
const timezoneRef =
  useTemplateRef<InstanceType<typeof TimezoneSelect>>('timezoneRef')

type WorkspaceChanges = Parameters<typeof workspaceStore.updateWorkspace>[1]

function update(changes: WorkspaceChanges, seen: WorkspaceChanges) {
  return workspaceStore.updateWorkspace(workspaceId.value, changes, seen)
}

// Each field is edited and saved on its own, as on the profile page
const nameEditor = useEditor({
  values: () => ({ name: workspace.value?.name ?? '' }),
  tidy: ({ name }) => ({ name: name.trim() }),
  save: update,
  focus: () => nameInputRef.value?.focus(),
})
const timezoneEditor = useEditor({
  values: () => ({ timezone: workspace.value?.timezone ?? '' }),
  isSearch: true,
  save: update,
  focus: () => timezoneRef.value?.focus(),
})

const canSaveName = computed(() => nameEditor.draft.name.trim().length > 0)

async function saveName(): Promise<void> {
  if (canSaveName.value) {
    await nameEditor.save()
  }
}

const areaOptions: {
  area: WorkspaceArea
  label: string
  description: string
}[] = [
  {
    area: 'events',
    label: 'Events',
    description: 'Planning, polls, RSVPs, expenses and chores',
  },
  { area: 'tasks', label: 'Tasks', description: 'Shared lists' },
]

const savingAreas = ref(false)
const areasError = ref<string | null>(null)

function areaChecked(area: WorkspaceArea): boolean {
  return hasArea(workspace.value, area)
}

// The last area on can't go: a workspace with nothing in it has no page
function areaLocked(area: WorkspaceArea): boolean {
  const features = areasOf(workspace.value)
  return features.length === 1 && features[0] === area
}

async function toggleArea(area: WorkspaceArea, on: boolean): Promise<void> {
  const current = areasOf(workspace.value)
  let next: WorkspaceArea[]
  if (on) {
    next = WORKSPACE_AREAS.filter((a) => a === area || current.includes(a))
  } else {
    next = current.filter((a) => a !== area)
  }
  savingAreas.value = true
  areasError.value = null
  try {
    await workspaceStore.updateWorkspace(workspaceId.value, { features: next })
  } catch {
    areasError.value = "Couldn't save. Try again."
  } finally {
    savingAreas.value = false
  }
}
</script>

<template>
  <div>
    <SectionHeading :icon="Cog6ToothIcon" title="General" />
    <BaseCard padded>
      <EmptyState
        v-if="!workspace"
        :icon="Cog6ToothIcon"
        heading="Workspace not found"
        description="You may no longer be a member of it."
      />
      <dl v-else class="divide-line divide-y" data-testid="workspace-general">
        <DefinitionRow
          label="Name"
          value-class="truncate"
          edit-label="Edit workspace name"
          edit-testid="edit-workspace-name-button"
          :editing="nameEditor.isOpen"
          @edit="nameEditor.open()"
        >
          {{ workspace.name }}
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
                  aria-label="Workspace name"
                  :maxlength="TEXT_LIMITS.name"
                  :disabled="nameEditor.saving"
                  class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-1.5 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 sm:text-sm/6"
                  @keyup.escape="nameEditor.cancel()"
                />
                <AppButton
                  type="submit"
                  size="sm"
                  data-testid="save-workspace-name"
                  :disabled="!canSaveName"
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
          label="Time zone"
          value-class="truncate"
          edit-label="Edit time zone"
          edit-testid="edit-workspace-timezone-button"
          :editing="timezoneEditor.isOpen"
          @edit="timezoneEditor.open()"
        >
          {{ formatZoneName(workspace.timezone) }}
          <template #editor>
            <!-- A form so Enter saves, as it does in the name editor. The
                 first Enter belongs to the combobox (it picks the highlighted
                 zone); once the list is closed the next one submits. -->
            <form
              :aria-busy="timezoneEditor.saving"
              @submit.prevent="timezoneEditor.save()"
            >
              <TimezoneSelect
                id="workspace-timezone"
                ref="timezoneRef"
                v-model="timezoneEditor.draft.timezone"
                label="Time zone"
                :auto-label="null"
                hide-label
                :disabled="timezoneEditor.saving"
              />
              <p class="text-ink-muted text-meta mt-1">
                The group's home zone. Events fall back to it when they have no
                location of their own.
              </p>
              <div class="mt-2 flex flex-wrap items-center gap-2">
                <AppButton
                  type="submit"
                  size="sm"
                  data-testid="save-workspace-timezone"
                  :loading="timezoneEditor.saving"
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
            </form>
          </template>
        </DefinitionRow>
      </dl>
    </BaseCard>

    <template v-if="workspace">
      <SectionHeading :icon="Squares2X2Icon" title="Areas" class="mt-8" />
      <BaseCard padded>
        <fieldset :aria-busy="savingAreas">
          <legend class="text-ink-muted text-meta">
            What this workspace is for. Switching an area off hides it and
            deletes nothing.
          </legend>
          <div class="mt-4 space-y-4">
            <FormCheckbox
              v-for="option in areaOptions"
              :id="`workspace-area-${option.area}`"
              :key="option.area"
              :label="option.label"
              :description="option.description"
              :model-value="areaChecked(option.area)"
              :disabled="savingAreas || areaLocked(option.area)"
              @update:model-value="toggleArea(option.area, $event)"
            />
          </div>
          <p
            v-if="areasError"
            role="alert"
            class="text-state-danger-ink mt-2 text-sm"
          >
            {{ areasError }}
          </p>
        </fieldset>
      </BaseCard>
    </template>
  </div>
</template>
