<script setup lang="ts">
// Why a form made with `useEditor` or `useSubmit` is still open after saving
defineProps<{ message: string | null }>()
</script>

<template>
  <p v-if="message" role="alert" class="text-state-danger-ink mt-1 text-sm">
    {{ message }}
  </p>
</template>
