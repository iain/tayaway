<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { RectangleStackIcon } from '@heroicons/vue/24/outline'
import { useWorkspaceStore } from '@/stores/workspace'
import { useWebSocketStore } from '@/stores/websocket'
import AppButton from '@/components/common/AppButton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import {
  workspacePagePath,
  type WorkspacePage,
} from '@/router/workspaceAddress'

// The old address of a workspace page, such as /members, kept for bookmarks
// and older links. It goes on to the current workspace's page; on a first
// visit it waits for start-up to choose the workspace, so a link opened on a
// new device isn't lost.
const props = defineProps<{ page: WorkspacePage }>()

const route = useRoute()
const router = useRouter()
const workspaces = useWorkspaceStore()
const { hasSynced, hasCachedData } = storeToRefs(useWebSocketStore())

watchEffect(() => {
  const workspaceId = workspaces.currentWorkspaceId
  if (workspaceId) {
    void router.replace({
      path: workspacePagePath(workspaceId, props.page),
      query: route.query,
      hash: route.hash,
    })
  }
})

// Start-up has had its say, from the server or this device's copy
const noWorkspace = computed(
  () =>
    (hasSynced.value || hasCachedData.value) &&
    workspaces.currentWorkspaceId === null
)
</script>

<template>
  <EmptyState
    v-if="noWorkspace"
    :icon="RectangleStackIcon"
    :heading-level="2"
    heading="No workspace"
    description="Members and balances belong to a workspace, and you're not in one yet."
  >
    <AppButton to="/">Go to the dashboard</AppButton>
  </EmptyState>
</template>
