<script setup lang="ts">
import { ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useWorkspaceStore } from '@/stores'
import AlertBox from '@/components/common/AlertBox.vue'

defineProps<{ saving: boolean }>()

// What was filled in for a new event goes along to the workspace you switch
// to, so say where it will be created
const { currentWorkspace, currentWorkspaceId } =
  storeToRefs(useWorkspaceStore())
const switched = ref(false)
watch(currentWorkspaceId, (_now, before) => {
  // The first one is chosen for you at start-up
  if (before !== null) {
    switched.value = true
  }
})
</script>

<template>
  <AlertBox v-if="switched && !saving && currentWorkspace" variant="warning">
    This event will be created in {{ currentWorkspace.name }}.
  </AlertBox>
</template>
