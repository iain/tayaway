<script setup lang="ts">
interface Props {
  count: number
  /** On the amber nav, where red barely shows */
  onNav?: boolean
}
const props = defineProps<Props>()
</script>

<template>
  <span v-if="props.count > 0" class="ml-2 inline-flex items-center">
    <span
      aria-hidden="true"
      class="inline-flex h-2 w-2 rounded-full"
      :class="props.onNav ? 'bg-nav-text' : 'bg-rose-500'"
    />
    <span class="sr-only">{{ props.count }} unread</span>
  </span>
</template>
