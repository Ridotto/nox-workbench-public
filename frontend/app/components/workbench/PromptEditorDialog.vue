<template>
  <Teleport to="body">
    <div v-if="open" class="overlay image-viewer-overlay" @click.self="onClose">
      <div class="card prompt-editor-dialog">
        <div class="image-viewer-head">
          <div class="image-viewer-title">{{ title }}</div>
          <button class="btn btn-ghost btn-icon" @click="onClose">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="prompt-editor-body">
          <div class="prompt-editor-copy" v-html="copyHtml"></div>
          <div v-if="showReferenceTools" class="prompt-reference-strip">
            <button class="prompt-reference-add" type="button" :disabled="addReferenceLoading" @click="onAddReference">
              <span>+</span>
              <strong>{{ addReferenceLoading ? '上传中' : '参考' }}</strong>
            </button>
            <button
              v-for="asset in visibleReferenceAssets"
              :key="`${asset.kind}:${asset.entityId}:${asset.refName}`"
              type="button"
              :class="['prompt-reference-card', `is-${asset.status || 'unreferenced'}`]"
              :title="asset.refName"
              :disabled="!asset.imageUrl"
              @click="previewReference(asset)"
            >
              <img v-if="asset.imageUrl" :src="resolveImageSrc(asset.imageUrl)" alt="" />
              <div v-else class="prompt-reference-empty" aria-hidden="true"></div>
              <div class="prompt-reference-card-name">{{ asset.refName }}</div>
            </button>
            <div v-if="promotableReferenceAssets.length && onSaveReferenceAsAsset" class="prompt-reference-promote-strip">
              <div
                v-for="asset in promotableReferenceAssets"
                :key="`promote:${asset.kind}:${asset.entityId}:${asset.refName}`"
                class="prompt-reference-promote-row"
              >
                <span>保存「{{ asset.refName }}」为正式资产：</span>
                <button type="button" @click="onSaveReferenceAsAsset(asset, 'character')">角色</button>
                <button type="button" @click="onSaveReferenceAsAsset(asset, 'scene')">场景</button>
                <button type="button" @click="onSaveReferenceAsAsset(asset, 'prop')">道具</button>
              </div>
            </div>
            <div v-if="referenceLimit" class="prompt-reference-limit">最多 {{ referenceLimit }} 张</div>
          </div>
          <div v-if="showCompileTools" class="prompt-compile-toolbar">
            <button
              type="button"
              class="btn btn-sm prompt-compile-action"
              :disabled="submitting || saving || compilePending"
              @click="onGeneratePrompt?.()"
            >
              <Wand2 :size="14" />
              <span>{{ compileActionLabel }}</span>
            </button>
            <button
              v-if="showOptimizeAction"
              type="button"
              class="btn btn-sm prompt-compile-action"
              :disabled="submitting || saving || compilePending || !prompt.trim()"
              @click="onOptimizePrompt?.()"
            >
              <Sparkles :size="14" />
              <span>{{ optimizeActionLabel }}</span>
            </button>
            <span v-if="compilePending" class="prompt-compile-copy">{{ compilePendingCopy }}</span>
            <span v-else-if="compileCompletedCopy" class="prompt-compile-copy">{{ compileCompletedCopy }}</span>
          </div>
          <div v-if="showCompileTools && compileFailed" class="prompt-compile-error">
            <span>{{ compileErrorLabel }}</span>
            <button type="button" class="btn btn-sm" :disabled="submitting || saving" @click="onGeneratePrompt?.()">重试</button>
          </div>
          <div v-if="showReferenceTools" class="prompt-editor-highlight-wrap">
            <div ref="highlightLayer" class="textarea mono prompt-editor-highlight" v-html="highlightedPrompt"></div>
            <textarea
              ref="promptTextarea"
              class="textarea mono prompt-editor-textarea prompt-editor-textarea-highlighted"
              rows="8"
              :disabled="compilePending"
              :value="prompt"
              @input="emit('update:prompt', ($event.target as HTMLTextAreaElement).value)"
              @scroll="syncHighlightScroll"
            />
            <div v-if="compilePending" class="prompt-compile-overlay">
              <div class="prompt-compile-spinner" />
              <div>{{ compilePendingCopy }}</div>
              <button type="button" class="btn btn-sm" @click="onCancelGeneratePrompt?.()">取消生成</button>
            </div>
          </div>
          <textarea
            v-else
            class="textarea mono prompt-editor-textarea"
            rows="8"
            :value="prompt"
            @input="emit('update:prompt', ($event.target as HTMLTextAreaElement).value)"
          />
        </div>
        <div class="dialog-foot">
          <div class="dialog-foot-copy">
            <div v-if="referenceIssue" class="prompt-reference-issue">{{ referenceIssue }}</div>
            <span v-else>{{ footCopy }}</span>
          </div>
          <button class="btn" :disabled="!canUndo || submitting || saving || compilePending" @click="onUndo">撤销</button>
          <button class="btn" :disabled="submitting || saving || compilePending" @click="onReset">{{ resetButtonLabel }}</button>
          <button
            v-if="showSaveAction"
            class="btn"
            :disabled="submitting || saving || compilePending || !prompt.trim() || !canSave"
            @click="onSavePrompt?.()"
          >
            {{ saving ? savingLabelText : saveLabelText }}
          </button>
          <button class="btn btn-primary" :disabled="submitting || saving || compilePending || submitDisabled || !prompt.trim()" @click="onSubmit">
            {{ submitting ? '生成中...' : confirmLabel }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Sparkles, Wand2 } from 'lucide-vue-next'
import type { PromptEditorKind, PromptReferenceAsset } from '~/composables/workbench/types'
import { visiblePromptReferenceCards } from '~/composables/workbench/promptReferences'

const props = withDefaults(defineProps<{
  open: boolean
  kind: PromptEditorKind
  title: string
  prompt: string
  confirmLabel: string
  submitting: boolean
  referencePreview: string
  referenceAssets: PromptReferenceAsset[]
  referenceLimit?: number
  referenceIssue?: string
  submitDisabled?: boolean
  canUndo: boolean
  canSave?: boolean
  saving?: boolean
  saveLabel?: string
  savingLabel?: string
  addReferenceLoading?: boolean
  contextLabel?: string
  referenceMode?: boolean
  copy?: string
  footCopy?: string
  resetLabel?: string
  onGeneratePrompt?: () => void | Promise<void>
  onOptimizePrompt?: () => void | Promise<void>
  onCancelGeneratePrompt?: () => void | Promise<void>
  compileStatus?: 'idle' | 'pending' | 'completed' | 'failed'
  compileError?: string
  compilePendingLabel?: string
  compileCompletedLabel?: string
  lastCompiledPrompt?: string
  onClose: () => void | Promise<boolean | void>
  onReset: () => void
  onUndo: () => void
  onSavePrompt?: () => void | Promise<void>
  onSubmit: () => void | Promise<void>
  onAddReference: () => void | Promise<void>
  imageSrc?: (value: string) => string
  onPreviewReference?: (asset: PromptReferenceAsset) => void
  onSaveReferenceAsAsset?: (asset: PromptReferenceAsset, kind: 'character' | 'scene' | 'prop') => void | Promise<void>
}>(), {
  canSave: true,
})

const emit = defineEmits<{
  (event: 'update:prompt', value: string): void
}>()

const highlightLayer = ref<HTMLElement | null>(null)
const promptTextarea = ref<HTMLTextAreaElement | null>(null)

function handleKeydown(event: KeyboardEvent) {
  if (!props.open || event.key !== 'Escape') return
  event.stopPropagation()
  void props.onClose?.()
}

watch(() => props.open, (open) => {
  if (typeof window === 'undefined') return
  if (open) window.addEventListener('keydown', handleKeydown)
  else window.removeEventListener('keydown', handleKeydown)
}, { immediate: true })

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', handleKeydown)
})

const showReferenceTools = computed(() => props.referenceMode ?? props.kind === 'video')
const showCompileTools = computed(() => props.kind === 'video' && !!props.onGeneratePrompt)
const showOptimizeAction = computed(() => props.kind === 'video' && !!props.onOptimizePrompt)
const showSaveAction = computed(() => props.kind === 'video' && !!props.onSavePrompt)
const compilePending = computed(() => props.compileStatus === 'pending')
const compileFailed = computed(() => props.compileStatus === 'failed' && !!props.compileError)
const visibleReferenceAssets = computed(() => visiblePromptReferenceCards(props.referenceAssets))
const promotableReferenceAssets = computed(() => visibleReferenceAssets.value.filter(asset => ['custom_reference', 'prompt_reference'].includes(asset.kind)))
const canSave = computed(() => props.canSave ?? true)
const saveLabelText = computed(() => props.saveLabel || '保存 Prompt')
const savingLabelText = computed(() => props.savingLabel || '保存中...')

const compileErrorLabels: Record<string, string> = {
  unknown_references: '存在未识别引用，请先创建或修改引用',
  ambiguous_references: '引用不明确，请使用完整引用名',
  placeholder_locked: '该镜头存在未完成的占位引用，请先完成',
  compile_cancelled: '已取消生成',
  compile_timeout: '视频 Prompt 生成超时，请重试',
  llm_call_failed: '文本模型调用失败，请重试',
  llm_empty_output: '文本模型返回为空，请重试',
  llm_dirty_output: '文本模型输出格式异常，请重试',
  llm_output_too_long: '生成的 Prompt 太长，请压缩后重试',
  current_prompt_required: '当前 Prompt 为空，无法执行优化',
  segment_story_context_missing: '片段剧情说明生成失败，请重试',
  dialogue_not_preserved: '生成结果未保留原文台词，请重试',
  subtitle_guard_missing: '生成结果缺少无字幕约束，请重试',
  watermark_guard_missing: '生成结果缺少无水印约束，请重试',
  logo_guard_missing: '生成结果缺少无 logo 约束，请重试',
  ui_text_guard_missing: '生成结果缺少无 UI 文字约束，请重试',
}

const compileActionLabel = computed(() => {
  if (compilePending.value) return '生成中'
  if (props.compileStatus === 'completed') return '重新生成 Prompt'
  if (props.compileStatus === 'failed') return '重试生成 Prompt'
  return '生成 Prompt'
})

const optimizeActionLabel = computed(() => '优化当前 Prompt')

const compileErrorLabel = computed(() => {
  const raw = String(props.compileError || '').trim()
  return compileErrorLabels[raw] || raw || '视频 Prompt 生成失败'
})

const compileCompletedCopy = computed(() => {
  if (props.compileStatus !== 'completed') return ''
  return props.compileCompletedLabel || '已生成，可编辑后提交。'
})

const compilePendingCopy = computed(() => (
  props.compilePendingLabel || '生成中，关闭窗口不会自动取消后台任务。'
))

const copyHtml = computed(() => {
  if (props.copy) return props.copy
  if (!showReferenceTools.value) {
    return '直接编辑本次发给图片模型的最终 Prompt。'
  }
  const target = props.kind === 'image' ? '图片模型' : '视频模型'
  return `编辑本次发给${target}的最终 Prompt。使用 <span class="mono">@参考名</span> 引用角色、场景、道具或参考图；上方卡片显示当前链接和版本。`
})

const highlightedPrompt = computed(() => props.referencePreview || escapePromptHtml(props.prompt) || '&nbsp;')

const footCopy = computed(() => {
  if (compilePending.value) return '生成中，点取消会停止本次生成；关闭窗口不会自动取消后台任务。'
  if (props.footCopy) return props.footCopy
  if (!showReferenceTools.value) return '恢复默认会重新按当前数据与模板计算默认 prompt。'
  const context = props.contextLabel || '镜头'
  const versionLabel = props.kind === 'image' ? '图片版本' : '视频版本'
  if (showCompileTools.value) return `先生成 Prompt，确认编辑框内容后再创建新${versionLabel}。生成后会自动保存；手动修改后可点保存，关闭也会自动保存。`
  if (showSaveAction.value) return `编辑后点保存或关闭会写入当前${context} Prompt；只有点击生成才会创建新${versionLabel}。`
  return `刷新资产链接会重新搜索当前${context}资产；只有点击生成才会创建新${versionLabel}。`
})

const resetButtonLabel = computed(() => props.resetLabel || (showCompileTools.value ? '恢复已保存' : (showReferenceTools.value ? '刷新资产链接' : '恢复默认')))

function syncHighlightScroll() {
  if (!highlightLayer.value || !promptTextarea.value) return
  highlightLayer.value.scrollTop = promptTextarea.value.scrollTop
  highlightLayer.value.scrollLeft = promptTextarea.value.scrollLeft
}

function resolveImageSrc(value: string) {
  if (props.imageSrc) return props.imageSrc(value)
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) return raw
  return `/${raw.replace(/^\/+/, '')}`
}

function previewReference(asset: PromptReferenceAsset) {
  if (!asset.imageUrl) return
  props.onPreviewReference?.(asset)
}

function escapePromptHtml(value: string) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

</script>

<style scoped>
.image-viewer-overlay {
  z-index: 220;
  padding: 28px;
  background: rgba(3, 7, 18, 0.72);
  backdrop-filter: blur(12px);
}

.prompt-editor-dialog {
  width: min(1120px, calc(100vw - 56px));
  max-height: calc(100vh - 56px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 18px;
  border: 1px solid rgba(143, 183, 255, 0.18);
  background:
    linear-gradient(180deg, rgba(18, 26, 39, 0.98), rgba(10, 15, 24, 0.98)),
    rgba(10, 15, 24, 0.98);
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.42);
}

.image-viewer-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 18px 22px;
  border-bottom: 1px solid rgba(143, 183, 255, 0.14);
}

.image-viewer-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-0);
  font-family: var(--font-display);
}

.prompt-editor-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 24px 18px;
  min-height: 0;
}

.prompt-editor-copy {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-2);
}

.prompt-reference-strip {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding: 2px 0 6px;
}

.prompt-reference-add,
.prompt-reference-card {
  position: relative;
  flex: 0 0 112px;
  height: 128px;
  border-radius: 12px;
  border: 1px solid rgba(143, 183, 255, 0.18);
  overflow: hidden;
  background: rgba(8, 12, 18, 0.76);
}

.prompt-reference-card {
  padding: 0;
  text-align: left;
  cursor: zoom-in;
}

.prompt-reference-card:disabled {
  cursor: default;
}

.prompt-reference-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-2);
  cursor: pointer;
}

.prompt-reference-add span {
  font-size: 28px;
  line-height: 1;
  font-weight: 300;
}

.prompt-reference-add strong {
  font-size: 13px;
}

.prompt-reference-card img,
.prompt-reference-empty {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.prompt-reference-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-3);
  background: rgba(15, 23, 42, 0.94);
  font-size: 12px;
  font-weight: 700;
}

.prompt-reference-card::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 66%;
  background: linear-gradient(180deg, transparent, rgba(10,16,28,0.78));
  pointer-events: none;
}

.prompt-reference-card-name {
  position: absolute;
  z-index: 1;
  left: 7px;
  right: 7px;
  color: white;
  text-shadow: 0 1px 4px rgba(0,0,0,0.5);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prompt-reference-card-name {
  bottom: 8px;
  font-size: 13px;
  font-weight: 800;
}

.prompt-reference-card.is-ready {
  border-color: rgba(38, 208, 190, 0.82);
}

.prompt-reference-card.is-missing,
.prompt-reference-card.is-unsent {
  border-color: rgba(245, 158, 11, 0.72);
}

.prompt-reference-limit {
  flex: 0 0 auto;
  align-self: center;
  border: 1px solid rgba(143, 183, 255, 0.18);
  border-radius: 999px;
  padding: 6px 10px;
  color: var(--text-2);
  background: rgba(15, 23, 42, 0.78);
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.prompt-reference-promote-strip {
  display: flex;
  flex: 1 0 100%;
  flex-direction: column;
  gap: 6px;
}

.prompt-reference-promote-row {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-2);
  font-size: 11px;
}

.prompt-reference-promote-row button {
  border: 1px solid rgba(143, 183, 255, 0.18);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.9);
  color: var(--text-1);
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
}

.prompt-reference-promote-row button:hover {
  border-color: rgba(37, 99, 235, 0.38);
  color: var(--accent-text);
}

.prompt-reference-issue {
  color: var(--warning);
  font-weight: 800;
}

.prompt-compile-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid rgba(143, 183, 255, 0.16);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.76);
}

.prompt-compile-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.prompt-compile-copy {
  min-width: 0;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 700;
}

.prompt-compile-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid rgba(220, 38, 38, 0.2);
  border-radius: 10px;
  background: rgba(254, 242, 242, 0.88);
  color: #991b1b;
  font-size: 13px;
  font-weight: 800;
}

.prompt-editor-textarea {
  min-height: 360px;
  max-height: 56vh;
  font-size: 15px;
  line-height: 1.82;
}

.prompt-editor-highlight-wrap {
  position: relative;
  min-height: 360px;
  max-height: 56vh;
}

.prompt-editor-highlight,
.prompt-editor-textarea-highlighted {
  min-height: 360px;
  max-height: 56vh;
  margin: 0;
  font-size: 15px;
  line-height: 1.82;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
}

.prompt-editor-highlight {
  position: absolute;
  inset: 0;
  color: var(--text-1);
  background: rgba(8, 12, 18, 0.88);
  pointer-events: none;
}

.prompt-editor-textarea-highlighted {
  position: relative;
  z-index: 1;
  width: 100%;
  color: transparent;
  caret-color: var(--text-1);
  background: transparent;
  resize: vertical;
}

.prompt-editor-textarea-highlighted:disabled {
  opacity: 0.28;
}

.prompt-compile-overlay {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  border: 1px solid rgba(143, 183, 255, 0.18);
  border-radius: 8px;
  background: rgba(10, 15, 24, 0.92);
  color: var(--accent-text);
  font-size: 14px;
  font-weight: 800;
}

.prompt-compile-spinner {
  width: 24px;
  height: 24px;
  border: 3px solid rgba(37, 99, 235, 0.2);
  border-top-color: #2563eb;
  border-radius: 999px;
  animation: prompt-compile-spin 0.8s linear infinite;
}

@keyframes prompt-compile-spin {
  to {
    transform: rotate(360deg);
  }
}

:deep(.prompt-ref-hit) {
  color: #16cfc3;
  font-weight: 800;
  background: rgba(22, 207, 195, 0.1);
  border-radius: 4px;
}

.dialog-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 22px;
  border-top: 1px solid rgba(143, 183, 255, 0.14);
  background: rgba(8, 12, 18, 0.72);
}

.dialog-foot-copy {
  min-width: 0;
  flex: 1;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
}

@media (max-width: 960px) {
  .image-viewer-overlay {
    padding: 16px;
  }

  .prompt-editor-dialog {
    width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
  }

  .prompt-editor-body {
    padding: 16px 16px 14px;
  }

  .prompt-editor-highlight-wrap,
  .prompt-editor-textarea,
  .prompt-editor-highlight,
  .prompt-editor-textarea-highlighted {
    min-height: 300px;
  }

  .dialog-foot {
    flex-wrap: wrap;
    padding: 12px 16px;
  }

  .dialog-foot-copy {
    flex: 0 0 100%;
  }

  .dialog-foot .btn-primary {
    flex: 1 1 180px;
  }
}
</style>
