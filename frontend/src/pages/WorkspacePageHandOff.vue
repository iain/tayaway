<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ScaleIcon, UsersIcon } from '@heroicons/vue/24/outline'
import { useNoWorkspace } from '@/composables/useNoWorkspace'
import { useWorkspaceStore } from '@/stores/workspace'
import PageHeader from '@/components/common/PageHeader.vue'
import NoWorkspace from '@/components/workspace/NoWorkspace.vue'
import {
  workspacePagePath,
  type WorkspacePage,
} from '@/router/workspaceAddress'

// The old address of a workspace page, such as /members, kept for bookmarks
// and older links. It goes on to the current workspace's page; on a first
// visit it waits for start-up to choose the workspace, so a link opened on a
// new device isn't lost.
const props = defineProps<{ page: WorkspacePage }>()

const HEADERS = {
  members: { title: 'Members', icon: UsersIcon },
  'settle-up': { title: 'Settle up', icon: ScaleIcon },
}
const header = computed(() => HEADERS[props.page])

const route = useRoute()
const router = useRouter()
const workspaces = useWorkspaceStore()
const noWorkspace = useNoWorkspace()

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
  <div>
    <PageHeader
      :title="header.title"
      :icon="header.icon"
      data-testid="page-title"
    />
    <NoWorkspace v-if="noWorkspace" />
    <p
      v-else-if="workspaces.currentWorkspaceId === null"
      role="status"
      class="text-ink-muted text-sm"
    >
      Waiting for a connection to find your workspace…
    </p>
  </div>
</template>
