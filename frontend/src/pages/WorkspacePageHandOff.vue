<script setup lang="ts">
import { watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkspaceStore } from '@/stores/workspace'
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
</script>

<template>
  <div />
</template>
