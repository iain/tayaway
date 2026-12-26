<script setup lang="ts">
// Why an editor made with `useEditor` is still open after saving
defineProps<{ message: string | null }>()
</script>

<template>
  <p v-if="message" role="alert" class="text-state-danger-ink mt-1 text-sm">
    {{ message }}
  </p>
</template>
