<template>
  <div class="page">
    <!-- Page Header -->
    <div class="page-head">
      <div class="head-left">
        <h1 class="page-title">短剧项目</h1>
        <p class="page-desc">{{ dramas.length }} 个项目</p>
      </div>
      <button class="btn btn-primary" @click="showCreate = true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
          <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
        新建项目
      </button>
    </div>

    <section v-if="!loading && dramas.length" class="card home-ops-bar">
      <div class="home-ops-main">
        <div class="home-ops-kicker">继续制作</div>
        <div class="home-ops-title">{{ featuredDrama?.title || '选择一个项目继续' }}</div>
        <div class="home-ops-desc">{{ featuredDrama ? projectNextLabel(featuredDrama) : '最近更新的项目会显示在这里' }}</div>
      </div>
      <div class="home-ops-stats">
        <div class="home-ops-stat">
          <span>有风险</span>
          <strong>{{ failedProjectCount }}</strong>
        </div>
        <div class="home-ops-stat">
          <span>未成片</span>
          <strong>{{ unfinishedProjectCount }}</strong>
        </div>
      </div>
      <button v-if="featuredDrama" class="btn btn-primary home-ops-action" @click="navigateTo(`/drama/${featuredDrama.id}`)">
        继续制作
      </button>
    </section>

    <!-- Loading -->
    <div v-if="loading" class="loading-state">
      <div class="loading-grid">
        <div v-for="i in 3" :key="i" class="skeleton-card card"></div>
      </div>
    </div>

    <!-- Grid -->
    <div v-else class="grid">
      <div
        v-for="(d, i) in dramas"
        :key="d.id"
        class="card project-card"
        :style="{ animationDelay: `${i * 0.06}s` }"
        @click="navigateTo(`/drama/${d.id}`)"
      >
        <!-- Card film strip decoration -->
        <div class="card-film-strip">
          <span v-for="j in 5" :key="j" class="film-hole"></span>
        </div>

        <div class="card-body">
          <div class="card-header">
            <div class="episode-badge">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10"/></svg>
              {{ d.episodes?.length || 0 }} 集
            </div>
            <button class="btn btn-ghost btn-icon card-delete" @click.stop="delDrama(d)" title="删除">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>
              </svg>
            </button>
          </div>

          <h3 class="project-title">{{ d.title }}</h3>

          <div class="project-meta">
            <span v-if="d.style" class="style-tag">{{ d.style }}</span>
            <span class="meta-item">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              {{ d.characters?.length || 0 }}
            </span>
            <span class="meta-item">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/></svg>
              {{ d.scenes?.length || 0 }}
            </span>
          </div>
          <div class="project-stage-row">
            <span class="project-stage-chip">导入 {{ d.progress_overview?.imported_count || 0 }}/{{ d.progress_overview?.total_episodes || d.episodes?.length || 0 }}</span>
            <span class="project-stage-chip">改写 {{ d.progress_overview?.scripted_count || 0 }}</span>
            <span class="project-stage-chip">成片 {{ d.progress_overview?.merged_count || 0 }}</span>
          </div>
          <div class="project-next-row">
            <span>{{ projectNextLabel(d) }}</span>
            <strong>打开</strong>
          </div>
        </div>

        <div class="card-footer">
          <div class="progress-mini">
            <div class="progress-mini-track">
              <div class="progress-mini-fill" :style="{ width: getProgress(d) + '%' }"></div>
            </div>
          </div>
          <span class="card-date">{{ fmtDate(d.updated_at || d.updatedAt) }}</span>
        </div>
      </div>

      <!-- Empty State -->
      <div v-if="!dramas.length" class="card empty-card" @click="showCreate = true">
        <div class="empty-icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">
            <rect x="3" y="3" width="18" height="18" rx="3"/>
            <line x1="12" y1="8" x2="12" y2="16"/>
            <line x1="8" y1="12" x2="16" y2="12"/>
          </svg>
        </div>
        <p class="empty-title">新建第一个短剧项目</p>
        <p class="empty-desc">从剧本到成片，AI 助力的短剧制作工作台</p>
      </div>
    </div>

    <!-- Create Dialog -->
    <div v-if="showCreate" class="overlay" @click.self="showCreate = false">
      <div class="modal card">
        <div class="modal-header">
          <div class="modal-icon">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <rect x="3" y="3" width="18" height="18" rx="3"/>
              <line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>
            </svg>
          </div>
          <h2 class="modal-title">新建短剧项目</h2>
          <p class="modal-desc">输入项目基本信息，即可开始制作</p>
        </div>
        <form @submit.prevent="create" class="modal-form">
          <label class="field">
            <span class="field-label">项目名称 <span class="required">*</span></span>
            <input v-model="form.title" class="input" placeholder="例如：都市情感短剧《时光邮局》" required autofocus />
          </label>
          <div class="field-row">
            <label class="field">
              <span class="field-label">计划集数</span>
              <input v-model.number="form.total_episodes" class="input" type="number" min="1" max="100" />
            </label>
            <label class="field">
              <span class="field-label">视觉风格</span>
              <BaseSelect v-model="form.style" :options="styleSelectOptions" placeholder="选择风格" searchable />
            </label>
            <label class="field">
              <span class="field-label">对白/旁白语言</span>
              <BaseSelect v-model="form.language" :options="languageOptions" placeholder="选择语言" :searchable="false" />
            </label>
          </div>
          <div class="field-row">
            <label class="field">
              <span class="field-label">默认图片模型</span>
              <BaseSelect v-model="form.image_config_id" :options="imageConfigOptions" placeholder="选择图片模型" searchable />
            </label>
            <label class="field">
              <span class="field-label">默认视频模型</span>
              <BaseSelect v-model="form.video_config_id" :options="videoConfigOptions" placeholder="选择视频模型" searchable />
            </label>
            <label class="field">
              <span class="field-label">默认音频模型</span>
              <BaseSelect v-model="form.audio_config_id" :options="audioConfigOptions" placeholder="选择音频模型" searchable />
            </label>
          </div>
          <div class="field-row">
            <label class="field">
              <span class="field-label">默认画幅</span>
              <BaseSelect v-model="form.video_aspect_ratio" :options="videoAspectRatioOptions" placeholder="选择画幅" searchable />
            </label>
            <label class="field">
              <span class="field-label">默认分辨率</span>
              <BaseSelect v-model="form.video_resolution" :options="videoResolutionOptions" placeholder="选择分辨率" searchable />
            </label>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" @click="showCreate = false">取消</button>
            <button type="submit" class="btn btn-primary">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
              创建项目
            </button>
          </div>
        </form>
      </div>
    </div>
  </div>
</template>

<script setup>
import { toast } from 'vue-sonner'
import { aiConfigAPI, dramaAPI } from '~/composables/useApi'
import BaseSelect from '~/components/BaseSelect.vue'

const dramas = ref([])
const loading = ref(false)
const showCreate = ref(false)
const form = ref({
  title: '',
  total_episodes: 1,
  style: '',
  language: 'zh',
  image_config_id: '',
  video_config_id: '',
  audio_config_id: '',
  video_aspect_ratio: '9:16',
  video_resolution: '720p',
})
const { confirm: dialogConfirm } = useDialog()
const imageConfigs = ref([])
const videoConfigs = ref([])
const audioConfigs = ref([])
const styles = ['realistic', 'anime', 'ghibli', 'cinematic', 'comic', 'watercolor']
const styleSelectOptions = computed(() => styles.map(s => ({ label: s, value: s })))
const languageOptions = [
  { label: '中文', value: 'zh' },
  { label: 'English', value: 'en' },
]
const videoAspectRatioOptions = [
  { label: '9:16 竖版', value: '9:16' },
  { label: '16:9 横版', value: '16:9' },
  { label: '1:1 方版', value: '1:1' },
]
const videoResolutionOptions = [
  { label: '720p', value: '720p' },
  { label: '1080p', value: '1080p' },
]
function configLabel(item) {
  if (!item) return ''
  const model = Array.isArray(item.model) ? item.model[0] : ''
  return model ? `${item.name || item.provider} · ${model}` : `${item.name || item.provider}`
}

function usableConfigs(items) {
  return (items || []).filter(item => item.is_active !== false && item.is_usable !== false)
}

const imageConfigOptions = computed(() => usableConfigs(imageConfigs.value).map(item => ({ label: configLabel(item), value: item.id })))
const videoConfigOptions = computed(() => usableConfigs(videoConfigs.value).map(item => ({ label: configLabel(item), value: item.id })))
const audioConfigOptions = computed(() => usableConfigs(audioConfigs.value).map(item => ({ label: configLabel(item), value: item.id })))
const featuredDrama = computed(() => {
  return [...dramas.value].sort((a, b) => {
    const at = new Date(a.updated_at || a.updatedAt || 0).getTime()
    const bt = new Date(b.updated_at || b.updatedAt || 0).getTime()
    return bt - at
  })[0] || null
})
const failedProjectCount = computed(() => dramas.value.filter(d => {
  const failed = d.progress_overview?.failed_episodes || d.progressOverview?.failedEpisodes || []
  return Array.isArray(failed) && failed.length > 0
}).length)
const unfinishedProjectCount = computed(() => dramas.value.filter(d => {
  const total = d.progress_overview?.total_episodes || d.episodes?.length || 0
  const merged = d.progress_overview?.merged_count || 0
  return total > merged
}).length)

function normalizeCreatePayload() {
  const payload = { ...form.value }
  if (!payload.image_config_id) delete payload.image_config_id
  if (!payload.video_config_id) delete payload.video_config_id
  if (!payload.audio_config_id) delete payload.audio_config_id
  return payload
}

async function loadCreateConfigs() {
  try {
    const [images, videos, audios] = await Promise.all([
      aiConfigAPI.list('image'),
      aiConfigAPI.list('video'),
      aiConfigAPI.list('audio'),
    ])
    imageConfigs.value = images || []
    videoConfigs.value = videos || []
    audioConfigs.value = audios || []
    form.value.image_config_id = imageConfigOptions.value[0]?.value || ''
    form.value.video_config_id = videoConfigOptions.value[0]?.value || ''
    form.value.audio_config_id = audioConfigOptions.value[0]?.value || ''
  } catch (e) {
    toast.error(e.message || '模型配置加载失败')
  }
}

async function load() {
  loading.value = true
  try {
    const res = await dramaAPI.list()
    dramas.value = res.items || []
  } catch (e) {
    toast.error(e.message)
  } finally {
    loading.value = false
  }
}

async function create() {
  if (!form.value.title?.trim()) return
  try {
    const d = await dramaAPI.create(normalizeCreatePayload())
    showCreate.value = false
    navigateTo(`/drama/${d.id}/import`)
  } catch (e) {
    toast.error(e.message)
  }
}

async function delDrama(d) {
  const confirmed = await dialogConfirm({
    title: '删除这个项目？',
    message: `「${d.title}」会从项目列表隐藏，此操作不可在界面恢复；已生成的本地图片、视频和成片文件不会被删除。`,
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return
  try {
    await dramaAPI.del(d.id)
    toast.success('已删除')
    load()
  } catch (e) {
    toast.error(e.message)
  }
}

function fmtDate(s) {
  if (!s) return ''
  const d = new Date(s)
  const now = new Date()
  const diff = now.getTime() - d.getTime()
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  if (diff < 604800000) return `${Math.floor(diff / 86400000)} 天前`
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

function getProgress(d) {
  const total = d.progress_overview?.total_episodes || d.episodes?.length || 0
  if (!total) return 0
  const weighted = (
    (d.progress_overview?.imported_count || 0) * 0.2 +
    (d.progress_overview?.scripted_count || 0) * 0.25 +
    (d.progress_overview?.storyboarded_count || 0) * 0.2 +
    (d.progress_overview?.video_ready_count || 0) * 0.15 +
    (d.progress_overview?.composed_count || 0) * 0.1 +
    (d.progress_overview?.merged_count || 0) * 0.1
  ) / total
  return Math.max(0, Math.min(100, Math.round(weighted * 100)))
}

function projectNextLabel(d) {
  const total = d.progress_overview?.total_episodes || d.episodes?.length || 0
  const imported = d.progress_overview?.imported_count || 0
  const scripted = d.progress_overview?.scripted_count || 0
  const storyboarded = d.progress_overview?.storyboarded_count || 0
  const merged = d.progress_overview?.merged_count || 0
  const failed = d.progress_overview?.failed_episodes || d.progressOverview?.failedEpisodes || []
  if (Array.isArray(failed) && failed.length) return `${failed.length} 集需要处理失败状态`
  if (!total || imported < total) return '下一步：导入或补齐原稿'
  if (scripted < total) return '下一步：改写剧本'
  if (storyboarded < total) return '下一步：拆解分镜'
  if (merged < total) return '下一步：继续视频与合成'
  return '已完成，可查看导出结果'
}

onMounted(() => {
  load()
  loadCreateConfigs()
})
</script>

<style scoped>
.page {
  padding: 28px 48px 40px;
  overflow-y: auto;
  height: 100%;
  animation: fadeUp 0.35s var(--ease-out) both;
}

/* Page Head */
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  margin-bottom: 28px;
}
.head-left { display: flex; flex-direction: column; gap: 4px; }
.page-title {
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: 0;
  color: var(--text-0);
}
.page-desc { font-size: 13.5px; color: var(--text-2); font-weight: 500; }

.home-ops-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 18px;
  padding: 16px 18px;
  margin-bottom: 16px;
}

.home-ops-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.home-ops-kicker {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-2);
}

.home-ops-title {
  color: var(--text-0);
  font-size: 17px;
  font-weight: 800;
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-ops-desc {
  color: var(--text-2);
  font-size: 13px;
}

.home-ops-stats {
  display: flex;
  align-items: center;
  gap: 8px;
}

.home-ops-stat {
  min-width: 74px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: rgba(8, 12, 18, 0.58);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.home-ops-stat span {
  font-size: 11.5px;
  color: var(--text-2);
}

.home-ops-stat strong {
  font-size: 18px;
  line-height: 1;
  color: var(--text-0);
  font-family: var(--font-display);
}

/* Grid */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 20px;
}

/* Project Card */
.project-card {
  padding: 0;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: fadeUp 0.4s var(--ease-out) both;
  transition: transform 0.22s var(--ease-out), box-shadow 0.22s var(--ease-out), border-color 0.2s;
}
.project-card:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-card);
  transform: translateY(-2px);
}

/* Film strip decoration */
.card-film-strip {
  display: none;
  justify-content: space-around;
  align-items: center;
  padding: 6px 16px;
  background: var(--bg-2);
  border-bottom: 1px solid var(--border);
}
.film-hole {
  width: 10px; height: 8px;
  background: var(--bg-3);
  border-radius: 2px;
  transition: background 0.2s;
}
.project-card:hover .film-hole:nth-child(2) { background: var(--accent); }
.project-card:hover .film-hole:nth-child(4) { background: var(--accent); opacity: 0.5; }

.card-body { padding: 18px 18px 14px; flex: 1; display: flex; flex-direction: column; gap: 10px; }
.card-header { display: flex; justify-content: space-between; align-items: center; }
.episode-badge {
  display: flex; align-items: center; gap: 5px;
  font-size: 12px; font-weight: 700;
  color: var(--text-2);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.episode-badge svg { color: var(--accent); }

.card-delete { opacity: 0; transition: opacity 0.15s; }
.project-card:hover .card-delete { opacity: 1; }

.project-title {
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text-0);
}

.project-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.project-stage-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.project-next-row {
  margin-top: auto;
  padding-top: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--text-2);
  font-size: 12px;
}

.project-next-row span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-next-row strong {
  color: var(--accent-text);
  font-size: 11px;
}

.project-stage-chip {
  font-size: 11.5px;
  color: var(--text-1);
  border: 1px solid var(--border);
  background: var(--bg-1);
  border-radius: 999px;
  padding: 3px 7px;
}
.style-tag {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 8px;
  background: var(--accent-bg);
  color: var(--accent-text);
  border-radius: 99px;
  border: 1px solid rgba(143, 183, 255, 0.26);
}
.meta-item {
  display: flex; align-items: center; gap: 4px;
  font-size: 12.5px; color: var(--text-2);
}

.card-footer {
  padding: 10px 18px 14px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  gap: 10px;
}
.progress-mini { flex: 1; }
.progress-mini-track {
  height: 3px; background: var(--bg-3);
  border-radius: 99px; overflow: hidden;
}
.progress-mini-fill {
  height: 100%;
  background: var(--accent-gradient);
  border-radius: 99px;
  transition: width 0.6s var(--ease-out);
}
.card-date { font-size: 12px; color: var(--text-2); white-space: nowrap; }

/* Loading Skeleton */
.loading-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 20px;
}
.skeleton-card {
  height: 180px;
  background: linear-gradient(90deg, var(--bg-2) 25%, var(--bg-hover) 50%, var(--bg-2) 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite;
  border: none;
}
@keyframes shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }

/* Empty Card */
.empty-card {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; padding: 56px 32px;
  cursor: pointer;
  border-style: dashed; border-width: 1.5px;
  text-align: center;
  transition: all 0.2s var(--ease-out);
}
.empty-card:hover {
  border-color: var(--accent);
  background: var(--accent-bg);
  transform: translateY(-2px);
}
.empty-icon {
  width: 56px; height: 56px; border-radius: var(--radius-lg);
  background: var(--bg-2);
  display: flex; align-items: center; justify-content: center;
  color: var(--text-2);
  margin-bottom: 4px;
  transition: all 0.2s;
}
.empty-card:hover .empty-icon { background: var(--accent-bg); color: var(--accent); }
.empty-title { font-size: 14px; font-weight: 600; color: var(--text-1); }
.empty-desc { font-size: 12.5px; color: var(--text-2); max-width: 220px; line-height: 1.6; }

/* Modal */
.modal { padding: 32px; width: 460px; box-shadow: var(--shadow-elevated); animation: scaleIn 0.2s var(--ease-out); }
.modal-header { margin-bottom: 24px; display: flex; flex-direction: column; gap: 6px; }
.modal-icon {
  width: 44px; height: 44px; border-radius: var(--radius);
  background: var(--accent-bg); color: var(--accent);
  display: flex; align-items: center; justify-content: center;
  margin-bottom: 4px;
}
.modal-title { font-family: var(--font-display); font-size: 19px; font-weight: 700; }
.modal-desc { font-size: 13px; color: var(--text-2); }
.modal-form { display: flex; flex-direction: column; gap: 16px; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12px; font-weight: 600; color: var(--text-1); }
.required { color: var(--error); }
.field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 10px; padding-top: 6px; }

/* Dark redesign pass */
.page {
  background: var(--bg-page);
}
.page-head {
  align-items: center;
  margin-bottom: 22px;
}
.page-title {
  font-size: 24px;
  font-weight: 800;
}
.grid,
.loading-grid {
  gap: 14px;
}
.project-card {
  min-height: 190px;
  background: var(--bg-panel);
}
.card-body {
  padding: 18px 18px 12px;
}
.project-title {
  font-size: 15px;
  font-weight: 700;
}
.episode-badge {
  color: var(--text-2);
  letter-spacing: 0;
  text-transform: none;
}
.project-stage-chip,
.style-tag {
  background: rgba(16, 22, 34, 0.92);
}
.card-footer {
  background: rgba(7, 11, 17, 0.44);
}
.progress-mini-track {
  background: rgba(164, 178, 203, 0.16);
}
.empty-card,
.modal {
  background: var(--bg-0);
}
.modal {
  width: min(560px, calc(100vw - 32px));
  border-radius: 12px;
}
.modal-icon {
  border-radius: 10px;
}

@media (max-width: 760px) {
  .page {
    padding: 20px 16px 32px;
  }

  .field-row {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .page-head,
  .home-ops-bar {
    grid-template-columns: 1fr;
    align-items: stretch;
  }

  .page-head {
    flex-direction: column;
    align-items: stretch;
  }

  .home-ops-stats {
    justify-content: stretch;
  }

  .home-ops-stat {
    flex: 1;
  }
}
</style>
