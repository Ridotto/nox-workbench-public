<template>
  <div class="import-page" v-if="drama">
    <div class="import-head">
      <button class="back-btn" @click="navigateTo('/')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="19" y1="12" x2="5" y2="12" />
          <polyline points="12 19 5 12 12 5" />
        </svg>
        返回项目列表
      </button>
      <div class="import-head-copy">
        <div class="import-kicker">Step 1 · 整剧导入</div>
        <h1 class="import-title">{{ drama.title }}</h1>
        <p class="import-desc">上传 `fdx / pdf / docx / txt` 或直接粘贴整剧文本。系统会优先识别文件中是否已经写好分集，若没有则再用 AI 按你指定集数拆分。</p>
      </div>
      <div class="import-head-actions">
        <button class="btn" @click="navigateTo(`/drama/${dramaId}`)">稍后再说</button>
      </div>
    </div>

    <div class="import-layout">
      <aside class="card import-aside">
        <div class="aside-title">导入流程</div>
        <div class="aside-step" :class="{ active: currentStep === 1, done: sourceReady }">
          <span class="aside-step-num">1</span>
          <div class="aside-step-copy">
            <div class="aside-step-label">导入整剧</div>
            <div class="aside-step-desc">上传文件或粘贴文本</div>
          </div>
        </div>
        <div class="aside-step" :class="{ active: currentStep === 2, done: !!preview }">
          <span class="aside-step-num">2</span>
          <div class="aside-step-copy">
            <div class="aside-step-label">识别分集</div>
            <div class="aside-step-desc">{{ splitModeLabel }}</div>
          </div>
        </div>
        <div class="aside-step" :class="{ active: currentStep === 3 }">
          <span class="aside-step-num">3</span>
          <div class="aside-step-copy">
            <div class="aside-step-label">预览确认</div>
            <div class="aside-step-desc">可编辑每集标题和正文</div>
          </div>
        </div>

        <div class="import-summary">
          <div class="summary-row">
            <span>当前集数</span>
            <strong>{{ drama.progress_overview?.total_episodes || drama.total_episodes || 0 }}</strong>
          </div>
          <div class="summary-row">
            <span>已导入原稿</span>
            <strong>{{ drama.progress_overview?.imported_count || 0 }}</strong>
          </div>
          <div class="summary-row">
            <span>已改写</span>
            <strong>{{ drama.progress_overview?.scripted_count || 0 }}</strong>
          </div>
        </div>
      </aside>

      <main class="import-main">
        <section class="card import-panel">
          <div class="import-panel-head">
            <div>
              <div class="panel-title">整剧文本来源</div>
              <div class="panel-desc">如果文件里已经写好分集，系统会自动锁定集数；如果没写好，你再补一个目标集数即可。</div>
            </div>
            <div class="tab-row">
              <button :class="['tab-btn', sourceMode === 'upload' && 'active']" @click="sourceMode = 'upload'">上传文件</button>
              <button :class="['tab-btn', sourceMode === 'paste' && 'active']" @click="sourceMode = 'paste'">粘贴文本</button>
            </div>
          </div>

          <div v-if="sourceMode === 'upload'" class="source-pane">
            <label class="upload-drop">
              <input type="file" accept=".txt,.pdf,.docx,.fdx" class="sr-only" @change="onFileChange" />
              <div class="upload-icon">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="17 8 12 3 7 8"/>
                  <line x1="12" y1="3" x2="12" y2="15"/>
                </svg>
              </div>
              <div class="upload-title">{{ uploadFileName || '选择 fdx / pdf / docx / txt 文件' }}</div>
              <div class="upload-desc">支持 Final Draft、可抽取文本的 PDF、现代 Word 文档和纯文本文件</div>
            </label>
            <div class="source-actions">
              <button class="btn btn-primary" :disabled="!selectedFile || importLoading" @click="importFile">
                {{ importLoading ? '导入中...' : '导入原文并识别分集' }}
              </button>
            </div>
          </div>

          <div v-else class="source-pane">
            <label class="field">
              <span class="field-label">整剧文本</span>
              <textarea v-model="manualText" class="textarea mono" rows="16" placeholder="把完整剧本直接粘贴到这里..." />
            </label>
            <div class="source-actions">
              <button class="btn btn-primary" :disabled="!manualText.trim() || analyzeLoading" @click="analyzeManualText">
                {{ analyzeLoading ? '分析中...' : '分析文本' }}
              </button>
            </div>
          </div>
        </section>

        <section class="card import-panel" v-if="sourceReady">
          <div class="import-panel-head">
            <div>
              <div class="panel-title">分集判断</div>
              <div class="panel-desc">
                <template v-if="preview && splitMode === 'explicit'">系统已识别到文件中自带 {{ preview.episodes.length }} 集结构，当前不允许自定义集数。</template>
                <template v-else-if="needsTargetEpisodeCount">当前文本未识别到可靠分集，请输入希望拆成多少集。</template>
                <template v-else-if="preview">已生成拆集预览，可继续编辑并应用到剧集。</template>
                <template v-else>当前文本已保存，可以继续分析分集。</template>
              </div>
            </div>
            <span class="tag">{{ splitModeLabel }}</span>
          </div>

          <div class="split-mode-panel">
            <label class="field target-field">
              <span class="field-label">目标集数</span>
              <input v-model.number="targetEpisodeCount" class="input" type="number" min="1" max="120" :disabled="splitMode === 'explicit'" />
              <span class="field-hint" v-if="splitMode === 'explicit'">文件中已明确写好分集，集数已锁定。</span>
            </label>
            <div class="split-actions">
              <button class="btn" :disabled="splitLoading" @click="reanalyzeCurrentSource">重新识别</button>
              <button
                class="btn btn-primary"
                :disabled="splitLoading || (needsTargetEpisodeCount && !targetEpisodeCount)"
                @click="generateSplitPreview"
              >
                {{ splitLoading ? '生成中...' : (needsTargetEpisodeCount ? 'AI 拆集' : '继续分析') }}
              </button>
            </div>
          </div>
        </section>

        <section class="card import-panel" v-if="preview">
          <div class="import-panel-head">
            <div>
              <div class="panel-title">拆集预览</div>
              <div class="panel-desc">这里会直接决定每集写进项目的原始内容。你可以修改标题和正文，再应用到剧集。</div>
            </div>
            <span class="tag mono">{{ preview.episodes.length }} 集</span>
          </div>

          <div class="preview-list">
            <article v-for="episode in preview.episodes" :key="episode.episode_number" class="preview-card">
              <div class="preview-card-head">
                <span class="preview-badge">第 {{ episode.episode_number }} 集</span>
                <span class="preview-summary">{{ episode.summary }}</span>
              </div>
              <label class="field">
                <span class="field-label">标题</span>
                <input v-model="episode.title" class="input" />
              </label>
              <label class="field">
                <span class="field-label">原始内容</span>
                <textarea v-model="episode.raw_content" class="textarea mono" rows="9" />
              </label>
            </article>
          </div>

          <div class="preview-foot">
            <div class="preview-foot-copy">应用成功后会返回项目总览页。你可以逐集进入 workbench，也可以手动启动多集排队。</div>
            <button class="btn btn-primary" :disabled="applyLoading" @click="applySplit">
              {{ applyLoading ? '应用中...' : '应用到剧集' }}
            </button>
          </div>
        </section>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { toast } from 'vue-sonner'
import { dramaAPI } from '~/composables/useApi'

const route = useRoute()
const dramaId = Number(route.params.id)
const { confirm: dialogConfirm } = useDialog()

const drama = ref<any>(null)
const sourceMode = ref<'upload' | 'paste'>('upload')
const selectedFile = ref<File | null>(null)
const uploadFileName = ref('')
const manualText = ref('')
const splitMode = ref<'explicit' | 'undetermined' | 'ai'>('undetermined')
const targetEpisodeCount = ref<number | null>(null)
const preview = ref<any | null>(null)
const importLoading = ref(false)
const analyzeLoading = ref(false)
const splitLoading = ref(false)
const applyLoading = ref(false)
const needsTargetEpisodeCount = ref(false)

const hasPersistedSource = computed(() => !!(drama.value?.full_script_content || drama.value?.fullScriptContent))
const hasPendingUpload = computed(() => sourceMode.value === 'upload' && !!selectedFile.value)
const sourceReady = computed(() => {
  if (hasPendingUpload.value) return false
  return !!(hasPersistedSource.value || manualText.value.trim())
})
const currentStep = computed(() => {
  if (preview.value) return 3
  if (sourceReady.value) return 2
  return 1
})
const splitModeLabel = computed(() => {
  if (splitMode.value === 'explicit') return '文件已分集'
  if (splitMode.value === 'ai') return 'AI 拆集'
  return needsTargetEpisodeCount.value ? '等待目标集数' : '等待分析'
})
const activeEpisodeNumbers = computed(() => {
  const episodes = Array.isArray(drama.value?.episodes) ? drama.value.episodes : []
  return episodes
    .map((item: any) => Number(item?.episode_number || item?.episodeNumber || 0))
    .filter((episodeNumber: number) => episodeNumber > 0)
    .sort((a: number, b: number) => a - b)
})
const splitImpact = computed(() => {
  const previewEpisodes = Array.isArray(preview.value?.episodes) ? preview.value.episodes : []
  const targetNumbers = previewEpisodes
    .map((item: any) => Number(item?.episode_number || 0))
    .filter((episodeNumber: number) => episodeNumber > 0)
  const currentNumbers = activeEpisodeNumbers.value
  return {
    target_count: targetNumbers.length,
    updated: targetNumbers.filter((episodeNumber: number) => currentNumbers.includes(episodeNumber)),
    created: targetNumbers.filter((episodeNumber: number) => !currentNumbers.includes(episodeNumber)),
    archived: currentNumbers.filter((episodeNumber: number) => episodeNumber > targetNumbers.length),
  }
})

function formatEpisodeNumbers(episodeNumbers: number[]) {
  if (!episodeNumbers.length) return ''
  return episodeNumbers.map((episodeNumber) => `第 ${episodeNumber} 集`).join('、')
}

function formatApplySplitError(error: any) {
  const message = String(error?.message || '应用拆集结果失败')
  if (message.includes('已有制作进度')) {
    return `${message}。请先保留这些集的现有内容并调整拆集预览，或清理对应测试内容后再应用。`
  }
  return message
}

function syncDramaState(data: any) {
  drama.value = data
  if (!targetEpisodeCount.value) {
    targetEpisodeCount.value = data?.total_episodes || data?.progress_overview?.total_episodes || 1
  }
  if (data?.full_script_content && !manualText.value) manualText.value = data.full_script_content
  if (data?.split_preview?.episodes?.length) {
    preview.value = data.split_preview
    splitMode.value = data.split_preview.source_mode || 'undetermined'
    needsTargetEpisodeCount.value = false
    if (data.split_preview.detected_episode_count) targetEpisodeCount.value = data.split_preview.detected_episode_count
  }
}

async function load() {
  try {
    const data = await dramaAPI.get(dramaId)
    syncDramaState(data)
  } catch (error: any) {
    toast.error(error.message)
  }
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] || null
  selectedFile.value = file
  uploadFileName.value = file?.name || ''
  preview.value = null
  needsTargetEpisodeCount.value = false
  splitMode.value = 'undetermined'
}

async function importFile() {
  if (!selectedFile.value) return
  try {
    importLoading.value = true
    const form = new FormData()
    form.append('file', selectedFile.value)
    const result = await dramaAPI.importScriptFile(dramaId, form)
    manualText.value = result.full_script_content || ''
    preview.value = result.preview || null
    splitMode.value = result.split_mode || 'undetermined'
    needsTargetEpisodeCount.value = !!result.requires_target_episode_count
    if (result.detected_episode_count) targetEpisodeCount.value = result.detected_episode_count
    selectedFile.value = null
    await load()
    toast.success(result.preview ? '文件已识别为显式分集' : '整剧文本已导入')
  } catch (error: any) {
    toast.error(error.message)
  } finally {
    importLoading.value = false
  }
}

async function analyzeManualText() {
  if (!manualText.value.trim()) return
  try {
    analyzeLoading.value = true
    preview.value = null
    const result = await dramaAPI.splitPreview(dramaId, {
      full_script_content: manualText.value,
      source_type: 'manual',
    })
    preview.value = result.preview || null
    splitMode.value = result.source_mode || 'undetermined'
    needsTargetEpisodeCount.value = !!result.requires_target_episode_count
    if (result.detected_episode_count) targetEpisodeCount.value = result.detected_episode_count
    await load()
    toast.success(result.preview ? '已识别拆集结果' : '文本已保存，请继续指定集数')
  } catch (error: any) {
    toast.error(error.message)
  } finally {
    analyzeLoading.value = false
  }
}

async function reanalyzeCurrentSource() {
  if (sourceMode.value === 'upload' && selectedFile.value) {
    await importFile()
    return
  }
  if (manualText.value.trim()) {
    await analyzeManualText()
  }
}

async function generateSplitPreview() {
  try {
    splitLoading.value = true
    const payload: Record<string, any> = {
      target_episode_count: targetEpisodeCount.value,
    }
    if (manualText.value.trim()) {
      payload.full_script_content = manualText.value
      payload.source_type = sourceMode.value === 'paste'
        ? 'manual'
        : (drama.value?.full_script_source_type || drama.value?.fullScriptSourceType || 'manual')
    }
    const result = await dramaAPI.splitPreview(dramaId, payload)
    preview.value = result.preview || null
    splitMode.value = result.source_mode || (result.preview ? 'ai' : 'undetermined')
    needsTargetEpisodeCount.value = !!result.requires_target_episode_count
    if (result.detected_episode_count) targetEpisodeCount.value = result.detected_episode_count
    await load()
    if (preview.value) toast.success('拆集预览已生成')
  } catch (error: any) {
    toast.error(error.message)
  } finally {
    splitLoading.value = false
  }
}

async function applySplit() {
  if (!preview.value?.episodes?.length) return
  const impact = splitImpact.value
  const details = [
    impact.updated.length ? `更新：${formatEpisodeNumbers(impact.updated)}` : '',
    impact.created.length ? `新增：${formatEpisodeNumbers(impact.created)}` : '',
    impact.archived.length ? `归档超出新集数的旧剧集：${formatEpisodeNumbers(impact.archived)}` : '',
  ].filter(Boolean)
  const confirmed = await dialogConfirm({
    title: '应用拆集结果？',
    message: `将把当前预览写入 ${impact.target_count} 集。`,
    detail: details.length
      ? `${details.join('；')}。已有制作进度的剧集后端会拒绝覆盖。`
      : '会用当前预览覆盖对应剧集的原始内容，已有制作进度的剧集后端会拒绝覆盖。',
    confirmLabel: '确认应用',
    cancelLabel: '先不应用',
    destructive: true,
  })
  if (!confirmed) return
  try {
    applyLoading.value = true
    await dramaAPI.applySplit(dramaId, {
      episodes: preview.value.episodes,
      source_mode: splitMode.value,
    })
    toast.success('拆集结果已应用到剧集')
    navigateTo(`/drama/${dramaId}`)
  } catch (error: any) {
    toast.error(formatApplySplitError(error))
  } finally {
    applyLoading.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.import-page {
  padding: 28px 40px 40px;
  overflow-y: auto;
  height: 100%;
}

.import-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 24px;
}

.import-head-copy {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: rgba(17, 23, 34, 0.88);
  color: var(--text-1);
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 13px;
}

.back-btn:hover {
  background: var(--bg-hover);
  color: var(--text-0);
  border-color: var(--border-strong);
}

.import-kicker {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--text-2);
  text-transform: uppercase;
}

.import-title {
  font-family: var(--font-display);
  font-size: 28px;
  line-height: 1.15;
}

.import-desc {
  font-size: 14px;
  color: var(--text-2);
  line-height: 1.7;
  max-width: 760px;
}

.import-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 18px;
}

.import-aside,
.import-panel {
  padding: 18px;
}

.import-aside {
  position: sticky;
  top: 0;
  height: fit-content;
}

.aside-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-0);
  margin-bottom: 14px;
}

.aside-step {
  display: flex;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}

.aside-step:last-of-type {
  border-bottom: none;
  padding-bottom: 0;
}

.aside-step-num {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: var(--bg-2);
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-mono);
  font-size: 11px;
  flex-shrink: 0;
}

.aside-step.active .aside-step-num,
.aside-step.done .aside-step-num {
  background: var(--accent-bg);
  border-color: rgba(184, 120, 20, 0.16);
  color: var(--accent);
}

.aside-step-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-0);
}

.aside-step-desc {
  font-size: 12px;
  color: var(--text-2);
  margin-top: 2px;
}

.import-summary {
  margin-top: 16px;
  border-top: 1px solid var(--border);
  padding-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.summary-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12.5px;
  color: var(--text-1);
}

.import-main {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.import-panel-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 16px;
}

.panel-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-0);
}

.panel-desc {
  margin-top: 4px;
  font-size: 13px;
  color: var(--text-2);
  line-height: 1.7;
}

.tab-row {
  display: flex;
  gap: 8px;
}

.tab-btn {
  padding: 8px 12px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-0);
  color: var(--text-2);
  cursor: pointer;
}

.tab-btn.active {
  color: var(--accent);
  background: var(--accent-bg);
  border-color: rgba(184, 120, 20, 0.16);
}

.source-pane {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.upload-drop {
  border: 1px dashed var(--border-strong);
  background: var(--bg-1);
  border-radius: calc(var(--radius) + 4px);
  min-height: 210px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
  cursor: pointer;
  padding: 24px;
}

.upload-icon {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--bg-2);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--accent);
}

.upload-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-0);
}

.upload-desc {
  font-size: 12.5px;
  color: var(--text-2);
  max-width: 360px;
  line-height: 1.6;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
}

.source-actions,
.split-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.split-mode-panel {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: flex-end;
}

.target-field {
  max-width: 220px;
}

.preview-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.preview-card {
  border: 1px solid var(--border);
  border-radius: calc(var(--radius) + 2px);
  background: var(--bg-1);
  padding: 14px;
}

.preview-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.preview-badge {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent);
}

.preview-summary {
  font-size: 12.5px;
  color: var(--text-2);
}

.preview-foot {
  margin-top: 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.preview-foot-copy {
  font-size: 12.5px;
  color: var(--text-2);
  line-height: 1.7;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
}

.field-hint {
  font-size: 12px;
  color: var(--text-2);
}

.input,
.textarea {
  width: 100%;
}

/* Dark redesign pass */
.import-page {
  background: var(--bg-page);
}
.import-title {
  letter-spacing: 0;
}
.import-aside,
.import-panel,
.preview-card,
.split-mode-card {
  background: var(--bg-panel);
  border-color: var(--border);
  box-shadow: var(--shadow-card);
}
.import-aside,
.import-panel {
  border-radius: 10px;
}
.aside-step {
  border-color: var(--border);
}
.aside-step-num,
.upload-icon,
.preview-badge,
.tab-btn {
  background: rgba(15, 22, 32, 0.92);
  border-color: var(--border);
  color: var(--text-1);
}
.aside-step.active .aside-step-num,
.aside-step.done .aside-step-num,
.tab-btn.active {
  background: var(--accent-bg);
  border-color: rgba(143, 183, 255, 0.28);
  color: var(--accent-text);
}
.upload-drop {
  background: rgba(8, 12, 18, 0.58);
  border-color: var(--border-strong);
  border-radius: 10px;
}
.upload-drop:hover {
  border-color: var(--accent);
  background: rgba(143, 183, 255, 0.08);
}
.split-mode-panel,
.source-actions,
.preview-foot {
  border-color: var(--border);
}

@media (max-width: 980px) {
  .import-page {
    padding: 24px 16px 32px;
  }

  .import-layout {
    grid-template-columns: 1fr;
  }

  .import-main {
    order: -1;
  }

  .import-aside {
    position: static;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    padding: 14px;
  }

  .aside-title {
    grid-column: 1 / -1;
    margin-bottom: 0;
  }

  .aside-step {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px;
    background: rgba(8, 12, 18, 0.44);
  }

  .aside-step:last-of-type {
    border-bottom: 1px solid var(--border);
    padding-bottom: 10px;
  }

  .import-summary {
    grid-column: 1 / -1;
    margin-top: 2px;
    padding-top: 12px;
  }

  .import-head {
    flex-direction: column;
    gap: 12px;
  }

  .import-head-actions,
  .import-head-actions .btn {
    width: 100%;
  }

  .import-panel-head {
    flex-direction: column;
  }

  .tab-row {
    width: 100%;
  }

  .tab-btn {
    flex: 1;
    justify-content: center;
  }

  .split-mode-panel,
  .preview-foot {
    flex-direction: column;
    align-items: stretch;
  }

  .target-field {
    max-width: none;
  }
}

@media (max-width: 640px) {
  .import-title {
    font-size: 24px;
  }

  .import-aside {
    grid-template-columns: 1fr;
  }

  .upload-drop {
    min-height: 168px;
  }
}
</style>
