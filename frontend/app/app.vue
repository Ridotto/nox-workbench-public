<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <BugReportWidget />
  <DialogHost />
  <Toaster position="top-right" :duration="3000" />
</template>

<script setup>
import BugReportWidget from './components/BugReportWidget.vue'
import DialogHost from './components/DialogHost.vue'
import { Toaster } from 'vue-sonner'
</script>

<style>
@import url('./assets/studio.css');
</style>
