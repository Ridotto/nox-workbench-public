<template>
  <aside class="sidebar">
    <nav class="pipeline">
      <div
        v-for="section in props.sections"
        :key="section.id"
        class="pipe-section"
      >
        <div class="pipe-section-label">{{ section.label }}</div>
        <button
          v-for="item in section.items"
          :key="item.key"
          :class="['pipe-item pipe-item-sub', { active: props.activeSubStepKey === item.key, done: item.done }]"
          @click="emit('go-sub-step', item.key)"
        >
          <span class="pipe-icon" :class="item.done ? 'icon-done' : props.activeSubStepKey === item.key ? 'icon-active' : ''">
            <svg v-if="item.done" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>
            <component v-else :is="item.icon" :size="11" />
          </span>
          <span class="pipe-copy">
            <span class="pipe-label">{{ item.label }}</span>
            <span v-if="item.desc" class="pipe-sub">{{ item.desc }}</span>
          </span>
        </button>
      </div>
    </nav>

    <div class="sidebar-bottom">
      <div class="progress-wrap">
        <div class="progress-head">
          <span class="progress-label">制作进度</span>
          <span class="progress-val">{{ normalizedProgress }}/{{ progressTotal }}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" :style="{ width: progressWidth }"></div>
        </div>
      </div>
      <div v-if="props.sidebarJumpSteps.length" class="sidebar-jumper">
        <button
          v-for="step in props.sidebarJumpSteps"
          :key="step.key"
          :class="['sidebar-jump-dot', { active: props.activeSubStepKey === step.key, done: step.done }]"
          :title="step.label"
          @click="emit('go-sub-step', step.key)"
        ></button>
      </div>
      <button class="refresh-btn" @click="emit('refresh')">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        刷新数据
      </button>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Component } from 'vue'

interface SidebarItem {
  key: string
  label: string
  desc?: string
  icon: Component
  done: boolean
}

interface SidebarSection {
  id: string
  label: string
  items: SidebarItem[]
}

interface SidebarJumpStep {
  key: string
  label: string
  done: boolean
}

interface WorkbenchSidebarProps {
  sections: SidebarSection[]
  activeSubStepKey: string
  pipelineProgress: number
  pipelineTotalStages: number
  sidebarJumpSteps: SidebarJumpStep[]
}

const props = withDefaults(defineProps<WorkbenchSidebarProps>(), {
  sections: () => [],
  activeSubStepKey: '',
  pipelineProgress: 0,
  pipelineTotalStages: 10,
  sidebarJumpSteps: () => [],
})

const progressTotal = computed(() => Math.max(1, Number(props.pipelineTotalStages || 10)))
const normalizedProgress = computed(() => Math.max(0, Math.min(Number(props.pipelineProgress || 0), progressTotal.value)))
const progressWidth = computed(() => `${(normalizedProgress.value / progressTotal.value) * 100}%`)

const emit = defineEmits<{
  (event: 'go-sub-step', key: string): void
  (event: 'refresh'): void
}>()
</script>

<style scoped>
.sidebar {
  width: auto;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 0;
  border-radius: 28px;
}

.pipeline {
  flex: 1;
  overflow-y: auto;
  padding: 16px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pipe-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pipe-section-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-2);
  text-transform: uppercase;
  letter-spacing: 0.1em;
  padding: 2px 8px 3px;
}

.pipe-item {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 17px;
  font-size: 13px;
  font-weight: 600;
  background: none;
  border: 1px solid transparent;
  color: var(--text-1);
  cursor: pointer;
  transition: all 0.14s;
  width: 100%;
  text-align: left;
}

.pipe-item:hover {
  background: rgba(255,255,255,0.3);
  color: var(--text-0);
}

.pipe-item.active {
  background: rgba(255,255,255,0.94);
  color: var(--text-0);
  border-color: rgba(27, 41, 64, 0.05);
  box-shadow: 0 8px 18px rgba(19, 33, 56, 0.045);
}

.pipe-item.done {
  color: var(--success);
}

.pipe-item-sub {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  padding: 7px 10px;
  position: relative;
  min-height: 42px;
}

.pipe-item-sub:not(:last-child)::after {
  content: '';
  position: absolute;
  left: 18px;
  top: 25px;
  bottom: -7px;
  width: 1px;
  background: rgba(27, 41, 64, 0.07);
}

.pipe-icon {
  width: 17px;
  height: 17px;
  border-radius: 999px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(246,248,252,0.98);
  border: 1px solid rgba(18,25,42,0.08);
  color: #aab4c6;
  flex-shrink: 0;
  transition: all 0.15s;
  position: relative;
  z-index: 1;
}

.pipe-item.active .pipe-icon {
  background: rgba(19, 51, 121, 0.07);
  border-color: rgba(19, 51, 121, 0.1);
  color: var(--accent-text);
}

.pipe-item.done .pipe-icon {
  background: rgba(45, 122, 69, 0.96);
  border-color: rgba(45,122,69,0.18);
  color: #fff;
}

.icon-active {
  background: var(--accent-dark) !important;
  border-color: var(--accent-dark) !important;
  color: #fff !important;
}

.icon-done {
  background: var(--success) !important;
  border-color: var(--success) !important;
  color: #fff !important;
}

.pipe-label {
  flex: 1;
  font-size: 13px;
}

.pipe-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.pipe-sub {
  font-size: 11px;
  line-height: 1.42;
  color: var(--text-2);
  font-weight: 500;
}

.sidebar-bottom {
  padding: 12px 14px 14px;
  border-top: 1px solid rgba(27, 41, 64, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
  background: linear-gradient(180deg, rgba(255,255,255,0.12), rgba(255,255,255,0.72));
}

.sidebar-jumper {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 3px 0 2px;
}

.sidebar-jump-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  border: none;
  background: rgba(45, 122, 69, 0.22);
  cursor: pointer;
  transition: transform 0.14s, background 0.14s, box-shadow 0.14s;
}

.sidebar-jump-dot:hover {
  transform: scale(1.08);
}

.sidebar-jump-dot.active {
  background: var(--accent-dark);
  box-shadow: 0 0 0 2px rgba(143, 183, 255, 0.16);
}

.sidebar-jump-dot.done {
  background: var(--success);
}

.sidebar-jump-dot.active.done {
  background: #1e3f8a;
}

.progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.progress-head {
  display: flex;
  justify-content: space-between;
}

.progress-label {
  font-size: 11.5px;
  color: var(--text-2);
  font-weight: 500;
}

.progress-val {
  font-size: 11.5px;
  color: var(--text-1);
  font-family: var(--font-mono);
  font-weight: 600;
}

.progress-track {
  height: 6px;
  background: rgba(194, 207, 227, 0.92);
  border-radius: 99px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: var(--accent-gradient);
  border-radius: 99px;
  transition: width 0.5s var(--ease-out);
}

.refresh-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px;
  font-size: 12.5px;
  color: var(--text-1);
  background: rgba(255,255,255,0.86);
  border: 1px solid rgba(27, 41, 64, 0.08);
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.15s;
}

.refresh-btn:hover {
  background: #fff;
  color: var(--text-0);
}

/* Dark redesign pass */
.sidebar {
  background: rgba(9, 13, 20, 0.9);
  border: 1px solid var(--border);
}
.pipe-section-label {
  color: var(--text-2);
  letter-spacing: 0.08em;
}
.pipe-item:hover {
  background: rgba(143, 183, 255, 0.08);
}
.pipe-item.active {
  background: rgba(18, 24, 36, 0.96);
  border-color: var(--border-strong);
  box-shadow: none;
}
.pipe-item-sub:not(:last-child)::after {
  background: var(--border);
}
.pipe-icon {
  background: rgba(8, 12, 18, 0.92);
  border-color: var(--border);
  color: var(--text-2);
}
.pipe-item.active .pipe-icon {
  background: var(--accent-bg);
  border-color: rgba(143, 183, 255, 0.28);
}
.sidebar-bottom {
  border-color: var(--border);
  background: rgba(8, 12, 18, 0.78);
}
.progress-track {
  background: rgba(148, 163, 184, 0.16);
}
.refresh-btn {
  background: rgba(18, 24, 36, 0.92);
  border-color: var(--border);
}
.refresh-btn:hover {
  background: var(--bg-hover);
}

@media (max-width: 960px) {
  .sidebar {
    min-height: 0;
    max-height: none;
    border-radius: 18px;
    background: rgba(9, 13, 20, 0.94);
    border: 1px solid var(--border);
  }

  .pipeline {
    flex: 0 0 auto;
    flex-direction: row;
    gap: 8px;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 8px;
  }

  .pipe-section {
    flex: 0 0 auto;
    flex-direction: row;
    align-items: center;
    gap: 5px;
  }

  .pipe-section-label {
    padding: 0 3px;
    font-size: 10.5px;
    white-space: nowrap;
  }

  .pipe-item-sub {
    width: auto;
    min-height: 32px;
    padding: 6px 9px;
    border-radius: 999px;
  }

  .pipe-item-sub:not(:last-child)::after {
    display: none;
  }

  .pipe-label {
    font-size: 11px;
    white-space: nowrap;
  }

  .pipe-sub {
    display: none;
  }

  .sidebar-bottom {
    display: none;
  }
}

@media (max-width: 560px) {
  .pipeline {
    gap: 6px;
    padding: 7px;
  }

  .pipe-section-label {
    display: none;
  }

  .pipe-item-sub {
    padding: 6px 8px;
  }
}
</style>
