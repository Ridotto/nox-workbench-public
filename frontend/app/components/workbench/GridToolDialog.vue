<template>
  <div v-if="open" class="overlay" @click.self="emit('close')">
    <div class="card grid-tool">
      <div class="grid-tool-head">
        <span class="grid-tool-title">故事板图工具</span>
        <button class="btn btn-ghost btn-icon ml-auto" @click="emit('close')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>

      <div v-if="step === 0" class="grid-tool-body">
        <div class="grid-mode-tabs">
          <button
            v-for="gridMode in modes"
            :key="gridMode.id"
            :class="['grid-mode-tab', { active: mode === gridMode.id }]"
            @click="emit('mode-change', gridMode.id)"
          >
            <span class="grid-mode-name">{{ gridMode.label }}</span>
            <span class="dim grid-mode-desc">{{ gridMode.desc }}</span>
          </button>
        </div>

        <div class="grid-config">
          <label v-if="mode !== 'multi_ref'" class="field grid-layout-field">
            <span class="field-label">布局</span>
            <BaseSelect :model-value="layout" :options="layoutOptions" placeholder="布局" style="width:90px" @update:model-value="emit('layout-change', String($event || '3x3'))" />
          </label>
          <div class="field grid-pick-heading">
            <span class="field-label">
              {{ mode === 'multi_ref' ? '选择目标片段' : '选择片段' }}
              <span v-if="mode !== 'multi_ref'" class="dim">(已选 {{ selected.length }})</span>
            </span>
          </div>
          <div v-if="mode !== 'multi_ref'" class="grid-select-all-wrap">
            <button class="btn btn-sm" @click="emit('select-all')">{{ selected.length === shots.length ? '取消全选' : '全选' }}</button>
          </div>
        </div>

        <div class="grid-pick-list">
          <label
            v-for="(shot, index) in shots"
            :key="shot.id"
            :class="['grid-pick-item', { selected: mode === 'multi_ref' ? singleTarget === shot.id : selected.includes(shot.id) }]"
          >
            <input
              v-if="mode === 'multi_ref'"
              type="radio"
              :checked="singleTarget === shot.id"
              name="grid-target"
              @change="emit('single-target-change', shot.id)"
            />
            <input
              v-else
              type="checkbox"
              :checked="selected.includes(shot.id)"
              @change="emit('selected-change', toggleSelected(shot.id, selected, ($event.target as HTMLInputElement).checked))"
            />
            <span class="mono grid-pick-index">#{{ String(index + 1).padStart(2, '0') }}</span>
            <span class="truncate grid-pick-copy">{{ shot.description || shot.title || '—' }}</span>
          </label>
        </div>

        <div class="grid-tool-foot">
          <span v-if="canStart" class="tag mono">{{ autoLayout.rows }}x{{ autoLayout.cols }} = {{ autoLayout.rows * autoLayout.cols }}格</span>
          <span class="dim grid-foot-copy">{{ promptLoading ? promptStatus : summary }}</span>
          <button class="btn btn-primary ml-auto" :disabled="!canStart || promptLoading" @click="emit('generate-prompt')">
            <Loader2 v-if="promptLoading" :size="12" class="animate-spin" />
            <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
            {{ promptLoading ? '生成中' : '生成故事板提示词' }}
          </button>
        </div>
      </div>

      <div v-else-if="step === 1" class="grid-tool-body">
        <div class="grid-prompt-summary">
          <div class="grid-prompt-label">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
            故事板图提示词
            <span v-if="promptSource" class="tag ml-8">{{ promptSource === 'agent' ? 'AI生成' : '模板兜底' }}</span>
          </div>
          <div class="grid-prompt-text">{{ promptText || '（等待生成）' }}</div>
        </div>

        <div class="grid-blank-preview" :style="blankStyle">
          <div v-for="(cell, index) in cellPrompts" :key="index" class="grid-blank-cell">
            <div class="grid-blank-cell-index">#{{ cell.shot_number }} {{ frameTypeLabel(cell.frame_type) }}</div>
            <div class="grid-blank-cell-desc">{{ cell.prompt }}</div>
          </div>
          <div v-for="index in Math.max(0, (autoLayout.rows * autoLayout.cols) - cellPrompts.length)" :key="`empty-${index}`" class="grid-blank-cell empty">
            <div class="grid-blank-cell-index">空</div>
            <div class="grid-blank-cell-desc">—</div>
          </div>
        </div>

        <div class="grid-tool-foot">
          <button class="btn" @click="emit('step-back')">上一步</button>
          <button class="btn ml-auto" :disabled="promptLoading" @click="emit('generate-prompt')">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            重新生成
          </button>
          <button class="btn btn-primary" @click="emit('start-generate')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
            生成故事板图
          </button>
        </div>
      </div>

      <div v-else-if="step === 2" class="grid-tool-body grid-loading">
        <Loader2 :size="28" class="animate-spin grid-loading-spinner" />
        <div class="loading-text grid-loading-text">故事板图生成中...</div>
        <div class="dim grid-loading-copy">{{ statusText }}</div>
      </div>

      <div v-else-if="step === 3" class="grid-tool-body grid-tool-body-preview">
        <div class="grid-preview-layout">
          <div class="grid-preview-pane">
            <div class="grid-preview-wrap">
              <div class="grid-preview-stage">
                <img
                  :src="`/${imagePath}`"
                  class="grid-preview-img previewable-image"
                  @click.stop="emit('preview-image')"
                />
                <div class="grid-overlay" :style="overlayStyle">
                  <button
                    v-for="(assignment, index) in assignments"
                    :key="index"
                    type="button"
                    :class="['grid-overlay-cell', activeCell === index && 'active']"
                    @click="emit('focus-cell', index)"
                  >
                    <span class="grid-cell-label">{{ cellLabel(assignment) }}</span>
                  </button>
                </div>
              </div>
            </div>
            <div class="grid-adjust-summary">
              <span class="tag mono">{{ actualLayout.rows }}x{{ actualLayout.cols }} = {{ actualLayout.rows * actualLayout.cols }}格</span>
              <span class="dim grid-adjust-copy">{{ assignedCount }}/{{ assignments.length }} 格已分配</span>
              <span v-if="assignedCount < assignments.length" class="tag">未分配格子会被忽略，不会写回分镜</span>
            </div>
          </div>

          <div class="grid-assignment-pane">
            <div class="grid-assign-head">
              <div class="grid-assign-title">格子分配</div>
              <div class="grid-assign-subtitle">切分后由你自己决定每格对应哪个分镜</div>
            </div>
            <div class="grid-cell-edit-panel">
              <div class="grid-cell-edit-head">
                <span>重绘格 {{ activeCell + 1 }}</span>
                <span v-if="cellEditStatus" class="dim">{{ cellEditStatus }}</span>
              </div>
              <textarea
                :value="cellEditPrompt"
                class="textarea grid-cell-edit-textarea"
                rows="3"
                placeholder="例如：保留人物位置，把背景改成暴雨夜晚，光线更冷。"
                @input="emit('cell-edit-prompt-change', ($event.target as HTMLTextAreaElement).value)"
              />
              <button class="btn btn-sm" :disabled="cellEditLoading || !cellEditPrompt.trim()" @click="emit('edit-cell')">
                <Loader2 v-if="cellEditLoading" :size="11" class="animate-spin" />
                {{ cellEditLoading ? '重绘中' : '重绘当前格' }}
              </button>
              <div class="grid-cell-history">
                <div class="grid-cell-history-head">
                  <span>当前格历史</span>
                  <span v-if="cellHistoryLoading" class="dim">读取中...</span>
                  <span v-else class="dim">{{ cellHistory.length ? `${cellHistory.length} 个版本` : '暂无版本' }}</span>
                </div>
                <div v-if="cellHistory.length" class="grid-cell-history-list">
                  <button
                    v-for="item in cellHistory"
                    :key="item.id"
                    type="button"
                    :class="['grid-cell-history-item', item.selected && 'active']"
                    :disabled="cellApplyLoadingId === item.id"
                    @click="emit('apply-cell-history', item)"
                  >
                    <img :src="imageSrc(item.local_path || item.localPath || item.image_url || item.imageUrl || '')" alt="" />
                    <span>{{ item.label || `版本 #${item.id}` }}</span>
                    <Loader2 v-if="cellApplyLoadingId === item.id" :size="10" class="animate-spin" />
                  </button>
                </div>
              </div>
            </div>
            <div v-if="assignmentTotalPages > 1" class="grid-assign-pagination">
              <button class="btn btn-sm" :disabled="assignmentPage === 0" @click="emit('assignment-page-change', assignmentPage - 1)">上一页</button>
              <span class="dim">第 {{ assignmentPage + 1 }}/{{ assignmentTotalPages }} 页</span>
              <span class="dim">{{ assignmentPageStart + 1 }}-{{ assignmentPageEnd }} / {{ assignments.length }}</span>
              <button class="btn btn-sm ml-auto" :disabled="assignmentPage >= assignmentTotalPages - 1" @click="emit('assignment-page-change', assignmentPage + 1)">下一页</button>
            </div>
            <div class="grid-assign-columns">
              <span>格</span>
              <span>镜头</span>
              <span>类型</span>
              <span>当前绑定</span>
            </div>
            <div class="grid-assign-info">
              <div v-for="item in pagedAssignments" :key="item.index" :class="['grid-assign-row', activeCell === item.index && 'active']">
                <span class="grid-assign-index">格{{ item.index + 1 }}</span>
                <BaseSelect
                  :model-value="item.assignment.storyboard_id ?? undefined"
                  :options="assignmentShotOptions"
                  placeholder="选择镜头"
                  @update:model-value="emit('assignment-change', { index: item.index, field: 'storyboard_id', value: $event })"
                />
                <BaseSelect
                  :model-value="item.assignment.frame_type"
                  :options="frameTypeOptions"
                  placeholder="帧类型"
                  style="width:100%"
                  @update:model-value="emit('assignment-change', { index: item.index, field: 'frame_type', value: String($event || 'first_frame') })"
                />
                <span class="grid-assign-bind">{{ cellTitle(item.assignment.storyboard_id) }}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="grid-tool-foot">
          <button class="btn" @click="emit('step-back')">返回</button>
          <button class="btn btn-primary ml-auto" @click="emit('split')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
            切分并分配
          </button>
        </div>
      </div>

      <div v-else-if="step === 4" class="grid-tool-body grid-done">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--success)" stroke-width="2" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>
        <div class="grid-done-title">分配完成</div>
        <div class="dim grid-done-copy">{{ assignedCount }} 格已分配</div>
        <button class="btn btn-primary grid-done-btn" @click="emit('done-close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Loader2 } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import type { GridAssignment, GridFrameType, GridLayout, GridMode, GridPromptCell, WorkbenchEntity } from '~/composables/workbench/types'

interface GridModeOption {
  id: GridMode
  label: string
  desc: string
}

interface SelectOption {
  label: string
  value: number | string | null
}

interface PagedAssignment {
  assignment: GridAssignment
  index: number
}

defineProps<{
  open: boolean
  step: number
  mode: GridMode
  modes: GridModeOption[]
  layout: string
  layoutOptions: SelectOption[]
  selected: number[]
  singleTarget: number | null
  shots: Array<WorkbenchEntity & { title?: string; description?: string }>
  canStart: boolean
  promptLoading: boolean
  promptStatus: string
  summary: string
  autoLayout: GridLayout
  promptText: string
  promptSource: string
  cellPrompts: GridPromptCell[]
  statusText: string
  imagePath: string
  blankStyle: Record<string, string>
  overlayStyle: Record<string, string>
  assignments: GridAssignment[]
  activeCell: number
  assignedCount: number
  actualLayout: GridLayout
  assignmentTotalPages: number
  assignmentPage: number
  assignmentPageStart: number
  assignmentPageEnd: number
  pagedAssignments: PagedAssignment[]
  assignmentShotOptions: SelectOption[]
  frameTypeOptions: SelectOption[]
  cellLabel: (assignment: GridAssignment) => string
  cellTitle: (storyboardId: number | null) => string
  cellEditPrompt: string
  cellEditLoading: boolean
  cellEditStatus: string
  cellHistory: Array<Record<string, any> & { id: number; selected?: boolean }>
  cellHistoryLoading: boolean
  cellApplyLoadingId: number | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'mode-change', mode: GridMode): void
  (event: 'layout-change', layout: string): void
  (event: 'selected-change', value: number[]): void
  (event: 'single-target-change', value: number | null): void
  (event: 'select-all'): void
  (event: 'generate-prompt'): void
  (event: 'start-generate'): void
  (event: 'step-back'): void
  (event: 'preview-image'): void
  (event: 'focus-cell', index: number): void
  (event: 'assignment-page-change', value: number): void
  (event: 'assignment-change', payload: { index: number; field: 'storyboard_id' | 'frame_type'; value: number | string | null }): void
  (event: 'cell-edit-prompt-change', value: string): void
  (event: 'edit-cell'): void
  (event: 'apply-cell-history', item: Record<string, any> & { id: number }): void
  (event: 'split'): void
  (event: 'done-close'): void
}>()

function toggleSelected(id: number, selected: number[], checked: boolean) {
  if (checked) return [...selected, id]
  return selected.filter(item => item !== id)
}

function frameTypeLabel(value: string) {
  return {
    first_frame: '片段',
    last_frame: '推进',
    reference: '参考',
  }[value as GridFrameType] || ''
}

function imageSrc(value: string) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) return raw
  return `/${raw.replace(/^\/+/, '')}`
}
</script>

<style scoped>
.grid-tool {
  width: min(1320px, calc(100vw - 40px));
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: scaleIn 0.2s var(--ease-out);
}

.grid-tool-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.grid-tool-title {
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-display);
}

.grid-tool-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.grid-tool-body-preview {
  overflow: hidden;
  min-height: 0;
  padding-bottom: 10px;
}

.grid-tool-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  margin-top: 4px;
}

.grid-loading,
.grid-done {
  align-items: center;
  justify-content: center;
  min-height: 300px;
}

.grid-done {
  min-height: 200px;
}

.grid-loading-spinner {
  color: var(--accent);
}

.grid-loading-text {
  margin-top: 12px;
}

.grid-loading-copy {
  font-size: 11px;
  margin-top: 6px;
}

.grid-done-title {
  font-size: 17px;
  font-weight: 700;
  font-family: var(--font-display);
  margin-top: 8px;
}

.grid-done-copy {
  font-size: 13px;
  margin-top: 4px;
}

.grid-done-btn {
  margin-top: 16px;
}

.grid-preview-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.72fr) minmax(340px, 400px);
  gap: 14px;
  min-height: 0;
  flex: 1;
  align-items: start;
}

.grid-preview-pane {
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.grid-assignment-pane {
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(27, 41, 64, 0.08);
  border-radius: 18px;
  background: rgba(255,255,255,0.66);
  overflow: hidden;
  max-height: min(70vh, 840px);
}

.grid-assign-head {
  padding: 10px 12px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
  background: linear-gradient(180deg, rgba(255,255,255,0.9), rgba(255,255,255,0.72));
}

.grid-assign-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-0);
  font-family: var(--font-display);
}

.grid-assign-subtitle {
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-3);
}

.grid-cell-edit-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
  background: rgba(255,255,255,0.72);
}

.grid-cell-edit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  color: var(--text-1);
}

.grid-cell-edit-textarea {
  min-height: 72px;
  font-size: 12px;
  line-height: 1.55;
}

.grid-cell-history {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.grid-cell-history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  color: var(--text-1);
}

.grid-cell-history-list {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
}

.grid-cell-history-item {
  width: 72px;
  flex: 0 0 72px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1.5px solid var(--border);
  border-radius: 8px;
  background: var(--bg-0);
  padding: 4px;
  cursor: pointer;
  color: var(--text-2);
  transition: border-color 0.15s ease, background 0.15s ease;
}

.grid-cell-history-item:hover {
  border-color: var(--border-strong);
}

.grid-cell-history-item.active {
  border-color: var(--accent);
  background: var(--accent-bg);
}

.grid-cell-history-item img {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: 5px;
  background: var(--bg-2);
}

.grid-cell-history-item span {
  font-size: 10px;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.grid-assign-pagination {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
  background: rgba(255,255,255,0.86);
}

.grid-assign-columns {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) 96px minmax(0, 1fr);
  gap: 8px;
  padding: 7px 12px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
  background: rgba(246, 248, 252, 0.92);
  font-size: 10px;
  font-weight: 700;
  color: var(--text-3);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.grid-prompt-summary {
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 14px;
}

.grid-prompt-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
  margin-bottom: 6px;
}

.grid-prompt-text {
  font-size: 12px;
  color: var(--text-1);
  line-height: 1.7;
}

.grid-blank-preview {
  display: grid;
  gap: 4px;
  border: 1.5px dashed var(--border-strong);
  border-radius: var(--radius);
  padding: 8px;
  min-height: 200px;
}

.grid-blank-cell {
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 70px;
}

.grid-blank-cell.empty {
  opacity: 0.4;
}

.grid-blank-cell-index {
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  font-family: var(--font-mono);
}

.grid-blank-cell-desc {
  font-size: 11px;
  color: var(--text-2);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.grid-mode-tabs {
  display: flex;
  gap: 6px;
}

.grid-mode-tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border: 1.5px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-0);
  cursor: pointer;
  transition: all 0.15s;
  text-align: left;
}

.grid-mode-tab:hover {
  border-color: var(--border-strong);
}

.grid-mode-tab.active {
  border-color: var(--accent);
  background: var(--accent-bg);
}

.grid-mode-name {
  font-weight: 600;
}

.grid-mode-desc {
  font-size: 11px;
}

.grid-config {
  display: flex;
  gap: 12px;
  align-items: flex-end;
}

.grid-layout-field {
  flex: 0 0 auto;
}

.grid-pick-heading {
  flex: 1;
}

.grid-select-all-wrap {
  align-self: flex-end;
}

.grid-pick-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 260px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 4px;
}

.grid-pick-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.1s;
}

.grid-pick-item:hover {
  background: var(--bg-hover);
}

.grid-pick-item.selected {
  background: var(--accent-bg);
}

.grid-pick-item input {
  accent-color: var(--accent);
}

.grid-pick-index {
  font-size: 11px;
  width: 28px;
}

.grid-pick-copy {
  flex: 1;
  font-size: 12px;
}

.grid-preview-wrap {
  border-radius: var(--radius);
  overflow: auto;
  border: 1px solid var(--border);
  background: rgba(14, 19, 28, 0.06);
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 300px;
  max-height: min(70vh, 860px);
  padding: 10px;
}

.grid-preview-stage {
  position: relative;
  width: fit-content;
  max-width: 100%;
  margin: auto;
  line-height: 0;
}

.grid-preview-img {
  display: block;
  width: auto;
  max-width: 100%;
  max-height: min(66vh, 820px);
  object-fit: contain;
}

.grid-overlay {
  position: absolute;
  inset: 0;
  display: grid;
}

.grid-overlay-cell {
  border: 1px dashed rgba(255,255,255,0.42);
  display: flex;
  align-items: flex-end;
  justify-content: flex-start;
  padding: 4px 6px;
  background: transparent;
  cursor: pointer;
  transition: background 0.15s ease, box-shadow 0.15s ease;
}

.grid-overlay-cell.active {
  background: rgba(255,255,255,0.08);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,0.28);
}

.grid-cell-label {
  font-size: 10px;
  font-weight: 700;
  color: #fff;
  background: rgba(0,0,0,0.5);
  padding: 1px 5px;
  border-radius: 3px;
}

.grid-adjust-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 0 2px;
}

.grid-adjust-copy,
.grid-foot-copy {
  font-size: 12px;
}

.grid-assign-info {
  display: flex;
  flex-direction: column;
  gap: 0;
  flex: 1;
  overflow-y: auto;
  min-height: 0;
  padding: 4px 12px 10px;
}

.grid-assign-row {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) 112px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px dashed rgba(27, 41, 64, 0.08);
}

.grid-assign-row.active {
  background: rgba(32, 86, 190, 0.05);
  border-radius: 12px;
  padding-left: 6px;
  padding-right: 6px;
}

.grid-assign-row:last-child {
  border-bottom: 0;
}

.grid-assign-index {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-3);
}

.grid-assign-bind {
  font-size: 11px;
  color: var(--text-2);
  line-height: 1.45;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-1);
}

.loading-text {
  font-size: 13px;
  color: var(--text-2);
}

@media (max-width: 960px) {
  .grid-tool {
    width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
  }

  .grid-preview-layout {
    grid-template-columns: 1fr;
  }

  .grid-preview-wrap,
  .grid-preview-img {
    max-height: 42vh;
  }

  .grid-assignment-pane {
    max-height: 42vh;
  }

  .grid-assign-columns {
    display: none;
  }

  .grid-assign-row {
    grid-template-columns: 1fr;
    align-items: stretch;
  }
}
</style>
