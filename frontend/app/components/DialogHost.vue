<template>
  <div v-if="dialogState.open" class="overlay dialog-host-overlay" @click.self="cancelDialog">
    <section class="card dialog-host-card" role="dialog" aria-modal="true" :aria-labelledby="titleId">
      <div class="dialog-host-head">
        <div>
          <div :id="titleId" class="dialog-host-title">{{ dialogState.title }}</div>
          <p class="dialog-host-message">{{ dialogState.message }}</p>
        </div>
      </div>

      <p v-if="dialogState.detail" class="dialog-host-detail">{{ dialogState.detail }}</p>

      <textarea
        v-if="dialogState.mode === 'prompt'"
        ref="inputRef"
        class="textarea dialog-host-input"
        rows="4"
        :placeholder="dialogState.placeholder"
        :value="dialogState.value"
        @input="updateDialogValue(($event.target as HTMLTextAreaElement).value)"
        @keydown.meta.enter.prevent="confirmDialog"
        @keydown.ctrl.enter.prevent="confirmDialog"
      />

      <div class="dialog-host-foot">
        <button class="btn" @click="cancelDialog">{{ dialogState.cancelLabel }}</button>
        <button :class="['btn', dialogState.destructive ? 'btn-danger' : 'btn-primary']" @click="confirmDialog">
          {{ dialogState.confirmLabel }}
        </button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

const { dialogState, resolveDialog, updateDialogValue } = useDialog()
const inputRef = ref<HTMLTextAreaElement | null>(null)
const titleId = computed(() => `dialog-${dialogState.mode}-title`)

watch(
  () => dialogState.open,
  async (open) => {
    if (!open || dialogState.mode !== 'prompt') return
    await nextTick()
    inputRef.value?.focus()
  },
)

function cancelDialog() {
  resolveDialog(dialogState.mode === 'prompt' ? null : false)
}

function confirmDialog() {
  resolveDialog(dialogState.mode === 'prompt' ? dialogState.value : true)
}
</script>

<style scoped>
.dialog-host-overlay {
  z-index: 300;
  padding: 24px;
  background: rgba(0, 0, 0, 0.66);
  backdrop-filter: blur(10px);
}

.dialog-host-card {
  width: min(460px, calc(100vw - 32px));
  padding: 20px;
  border-radius: 12px;
  background: var(--bg-0);
  box-shadow: var(--shadow-elevated);
}

.dialog-host-head {
  display: flex;
  gap: 12px;
}

.dialog-host-title {
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 750;
  color: var(--text-0);
}

.dialog-host-message {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2);
}

.dialog-host-detail {
  margin: 14px 0 0;
  padding: 12px 13px;
  border-radius: 8px;
  background: var(--warning-bg);
  color: var(--warning);
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-line;
}

.dialog-host-input {
  margin-top: 14px;
  min-height: 110px;
}

.dialog-host-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}

.btn-danger {
  background: #b4233a;
  border-color: #b4233a;
  color: #fff;
}

.btn-danger:hover {
  background: #912033;
  border-color: #912033;
}
</style>
