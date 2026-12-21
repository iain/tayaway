<script setup lang="ts">
import { ref } from 'vue'
import { RectangleStackIcon } from '@heroicons/vue/24/outline'
import AppButton from '@/components/common/AppButton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import NewWorkspaceModal from '@/components/workspace/NewWorkspaceModal.vue'

// Stands in for a workspace page's content when the user is in no workspace
const creating = ref(false)
</script>

<template>
  <EmptyState
    :icon="RectangleStackIcon"
    :heading-level="2"
    heading="No workspace"
    description="Members and balances belong to a workspace. Create one, or ask a friend to invite you to theirs."
  >
    <AppButton @click="creating = true">Create a workspace</AppButton>
  </EmptyState>

  <NewWorkspaceModal v-if="creating" open @close="creating = false" />
</template>
