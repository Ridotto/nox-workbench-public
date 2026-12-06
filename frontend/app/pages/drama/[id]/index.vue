<template>
  <div class="page" v-if="drama">
    <!-- Header -->
    <div class="page-head">
      <div class="head-left">
        <button class="back-btn" @click="navigateTo('/')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>
          </svg>
          返回
        </button>
        <div class="head-info">
          <h1 class="page-title">{{ drama.title }}</h1>
          <div class="page-meta">
            <span v-if="drama.style" class="style-chip">{{ drama.style }}</span>
            <span v-if="drama.style" class="meta-divider"></span>
            <span class="meta-item">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              {{ drama.characters?.length || 0 }} 角色
            </span>
            <span class="meta-divider"></span>
            <span class="meta-item">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/></svg>
              {{ drama.scenes?.length || 0 }} 场景
            </span>
          </div>
        </div>
      </div>
      <div class="head-actions">
        <button v-if="showImportPrimary" class="btn btn-primary" @click="navigateTo(`/drama/${drama.id}/import`)">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
          </svg>
          导入整剧
        </button>
        <button
          v-if="!governanceReady || hasRunnableEpisodes || hasActiveDramaQueue"
          class="btn"
          :disabled="!governanceReady || (!hasActiveDramaQueue && !canRunPipeline)"
          :title="!governanceReady ? governanceStatusText : runPipelineDisabledReason"
          @click="hasActiveDramaQueue ? stopDramaPipeline() : runDramaPipeline()"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polygon v-if="!hasActiveDramaQueue" points="5 3 19 12 5 21 5 3"/>
            <rect v-else x="6" y="6" width="12" height="12" rx="2"/>
          </svg>
          {{ !governanceReady ? '状态加载中' : (hasActiveDramaQueue ? '停止批量制作' : '启动批量制作') }}
        </button>
        <BaseActionMenu :min-width="172">
          <template #trigger>
            <button class="btn">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/>
              </svg>
              更多操作
            </button>
          </template>
          <template #default="{ close }">
            <button v-if="!showImportPrimary" class="btn btn-sm menu-btn" @click="close(); navigateTo(`/drama/${drama.id}/import`)">重新导入整剧</button>
            <button class="btn btn-sm menu-btn" @click="close(); openAddEpisode()">手动补一集</button>
          </template>
        </BaseActionMenu>
      </div>
    </div>

    <div class="project-dashboard">
      <main class="project-main-column">
        <section class="card drama-overview">
          <div class="overview-card">
            <span class="overview-label">总集数</span>
            <strong>{{ drama.progress_overview?.total_episodes || drama.episodes?.length || 0 }}</strong>
          </div>
          <div class="overview-card">
            <span class="overview-label">已导入原稿</span>
            <strong>{{ drama.progress_overview?.imported_count || 0 }}</strong>
          </div>
          <div class="overview-card">
            <span class="overview-label">已改写</span>
            <strong>{{ drama.progress_overview?.scripted_count || 0 }}</strong>
          </div>
          <div class="overview-card">
            <span class="overview-label">已分镜</span>
            <strong>{{ drama.progress_overview?.storyboarded_count || 0 }}</strong>
          </div>
          <div class="overview-card">
            <span class="overview-label">已成片</span>
            <strong>{{ drama.progress_overview?.merged_count || 0 }}</strong>
          </div>
        </section>

        <section v-if="projectStatusCards.length" class="project-stage-panel">
          <div
            v-for="card in projectStatusCards"
            :key="card.key"
            :class="['project-stage-item', `is-${card.tone}`]"
          >
            <span>{{ card.label }}</span>
            <strong>{{ card.value }}</strong>
            <small>{{ card.detail }}</small>
          </div>
        </section>

        <!-- Episode List -->
        <div class="episode-list-head">
          <div class="section-label">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <rect x="2" y="2" width="20" height="20" rx="2.5"/>
              <line x1="7" y1="8" x2="7" y2="16"/>
              <line x1="10" y1="8" x2="10" y2="16"/>
              <line x1="13" y1="8" x2="13" y2="16"/>
              <line x1="16" y1="8" x2="16" y2="16"/>
            </svg>
            剧集列表
          </div>
          <div v-if="showEpisodeFilters" class="episode-filter-tabs">
            <button
              v-for="filter in episodeFilterOptions"
              :key="filter.value"
              type="button"
              :class="['episode-filter-tab', episodeFilter === filter.value && 'active']"
              @click="episodeFilter = filter.value"
            >
              {{ filter.label }}
            </button>
          </div>
        </div>

        <div class="ep-grid">
          <div
            v-for="(ep, i) in visibleEpisodes"
            :key="ep.id"
            class="card ep-card"
            :style="{ animationDelay: `${i * 0.05}s` }"
            @click="navigateTo(`/drama/${drama.id}/episode/${ep.episode_number || ep.episodeNumber}`)"
          >
            <div class="ep-number">E{{ String(ep.episode_number || ep.episodeNumber).padStart(2, '0') }}</div>
            <div class="ep-body">
              <span class="ep-title">{{ ep.title }}</span>
              <div class="ep-status">
                <span :class="['status-dot', episodeStatusTone(ep)]"></span>
                <span class="status-text">{{ episodeStatusText(ep) }}</span>
                <span v-if="ep.duration" class="ep-duration">{{ ep.duration }}s</span>
              </div>
              <div v-if="ep.governance" class="ep-governance">
                <span v-if="ep.governance.queue?.status" class="queue-chip" :class="`queue-chip--${ep.governance.queue.status}`">
                  {{ queueLabel(ep) }}
                </span>
                <span v-if="ep.governance.current_stage_label" class="queue-chip queue-chip--stage">
                  {{ ep.governance.current_stage_label }}
                </span>
              </div>
              <div v-if="episodeNextStepText(ep)" class="ep-next-step">{{ episodeNextStepText(ep) }}</div>
            </div>
            <div class="ep-actions" @click.stop>
              <BaseActionMenu :min-width="148">
                <template #trigger>
                  <button class="btn btn-sm ep-actions-trigger">{{ hasEpisodeQueueAction(ep) ? '队列操作' : '更多操作' }}</button>
                </template>
                <template #default="{ close }">
                  <button v-if="canRetryEpisode(ep)" class="btn btn-sm menu-btn" @click.stop="close(); retryEpisode(ep)">重试当前集</button>
                  <button v-if="canReleaseEpisode(ep)" class="btn btn-sm menu-btn" @click.stop="close(); releaseEpisode(ep)">释放队列</button>
                  <button class="btn btn-sm menu-btn danger" @click.stop="close(); deleteEpisode(ep)">删除本集</button>
                </template>
              </BaseActionMenu>
            </div>
            <div class="ep-arrow">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"/>
              </svg>
            </div>
          </div>

          <!-- Empty episode state -->
          <div v-if="!visibleEpisodes.length" class="card ep-empty">
            <div class="ep-empty-icon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">
                <circle cx="12" cy="12" r="10"/>
                <line x1="12" y1="8" x2="12" y2="16"/>
                <line x1="8" y1="12" x2="16" y2="12"/>
              </svg>
            </div>
            <p>{{ emptyEpisodeListText }}</p>
          </div>
        </div>
      </main>

      <aside class="project-rail">
        <section class="card rail-card rail-next">
          <div class="rail-kicker">下一步</div>
          <h2>{{ projectRailTitle }}</h2>
          <p>{{ projectRailDetail }}</p>
          <button class="btn btn-primary rail-action" @click="runProjectRailAction">
            {{ projectRailActionLabel }}
          </button>
        </section>
        <section class="card rail-card">
          <div class="rail-kicker">风险与队列</div>
          <div class="rail-metric-row">
            <span>执行中</span>
            <strong>{{ activeQueueEpisodes.length }}</strong>
          </div>
          <div class="rail-metric-row">
            <span>失败</span>
            <strong :class="failedEpisodes.length ? 'is-danger' : ''">{{ failedEpisodes.length }}</strong>
          </div>
          <div class="rail-metric-row">
            <span>需处理</span>
            <strong>{{ needsActionEpisodes.length }}</strong>
          </div>
          <button v-if="failedEpisodes.length" class="btn btn-sm rail-secondary" @click="episodeFilter = 'failed'">只看失败剧集</button>
        </section>
      </aside>
    </div>

    <div v-if="addDialog" class="dialog-mask" @click.self="addDialog = false">
      <div class="card dialog">
        <div class="dialog-head">
          <div class="dialog-head-copy">
            <div class="dialog-kicker">Episode Setup</div>
            <div class="dialog-title-row">
              <div class="dialog-title">创建新集</div>
              <span class="dialog-badge">配置将锁定</span>
            </div>
            <div class="dialog-sub">为这一集预先锁定图片和视频生成服务；没有音频服务时，配音阶段会跳过。</div>
          </div>
          <button class="back-btn" @click="addDialog = false">取消</button>
        </div>
        <div class="dialog-summary">
          <div class="summary-chip">图片 · {{ usableImageConfigs.length }} 可选</div>
          <div class="summary-chip">视频 · {{ usableVideoConfigs.length }} 可选</div>
          <div class="summary-chip">音频 · {{ usableAudioConfigs.length }} 可选</div>
        </div>
        <div class="dialog-body">
          <div class="dialog-section">
            <div class="dialog-section-head">
              <span class="dialog-section-title">基础信息</span>
              <span class="dialog-section-copy">这一项只影响显示名称，不影响生成配置</span>
            </div>
            <label class="field">
              <span class="field-label">标题</span>
              <input v-model="newEpisodeTitle" class="input" placeholder="默认按集数自动命名" />
              <span class="field-hint">留空时会自动按集数命名，例如“第 3 集”。</span>
            </label>
          </div>

          <div class="dialog-section">
            <div class="dialog-section-head">
              <span class="dialog-section-title">生成配置</span>
              <span class="dialog-section-copy">创建后不可更改，建议在这里一次性选对</span>
            </div>
            <div class="config-grid">
              <label class="config-card">
                <span class="config-card-kicker">IMAGE</span>
                <span class="field-label">图片配置</span>
                <BaseSelect v-model="newEpisodeImageConfigId" :options="imageConfigOptions" placeholder="选择图片服务" searchable />
              </label>
              <label class="config-card">
                <span class="config-card-kicker">VIDEO</span>
                <span class="field-label">视频配置</span>
                <BaseSelect v-model="newEpisodeVideoConfigId" :options="videoConfigOptions" placeholder="选择视频服务" searchable />
              </label>
              <label class="config-card">
                <span class="config-card-kicker">AUDIO</span>
                <span class="field-label">音频配置（可选）</span>
                <BaseSelect v-model="newEpisodeAudioConfigId" :options="audioConfigOptions" placeholder="不使用音频服务" searchable />
              </label>
            </div>
          </div>

          <div class="dialog-section">
            <div class="dialog-section-head">
              <span class="dialog-section-title">视频输出格式</span>
              <span class="dialog-section-copy">先锁这一集默认成片参数，进入视频阶段后还能继续微调</span>
            </div>
            <div class="config-grid">
              <label class="config-card">
                <span class="config-card-kicker">RATIO</span>
                <span class="field-label">画幅比例</span>
                <BaseSelect v-model="newEpisodeVideoAspectRatio" :options="videoAspectRatioOptions" placeholder="选择画幅比例" searchable />
              </label>
              <label class="config-card">
                <span class="config-card-kicker">SIZE</span>
                <span class="field-label">分辨率</span>
                <BaseSelect v-model="newEpisodeVideoResolution" :options="videoResolutionOptions" placeholder="选择分辨率" searchable />
              </label>
            </div>
          </div>
        </div>
        <div class="dialog-foot">
          <div class="dialog-foot-copy">创建后，工作台中的图片和视频生成入口会锁定到当前集；音频未配置时会明确跳过。</div>
          <button class="btn btn-primary" :disabled="creatingEpisode || !canCreateEpisode" @click="addEpisode">
            {{ creatingEpisode ? '创建中...' : '创建并锁定配置' }}
          </button>
        </div>
      </div>
    </div>
  </div>
  <div v-else class="page page-loading">
    <div class="page-head">
      <div class="head-left">
        <div class="skeleton-line skeleton-back"></div>
        <div class="head-info">
          <div class="skeleton-line skeleton-title"></div>
          <div class="skeleton-line skeleton-meta"></div>
        </div>
      </div>
      <div class="head-actions">
        <div class="skeleton-line skeleton-action"></div>
        <div class="skeleton-line skeleton-action"></div>
      </div>
    </div>
    <section class="card drama-overview">
      <div v-for="i in 5" :key="i" class="overview-card skeleton-overview-card">
        <div class="skeleton-line skeleton-label"></div>
        <div class="skeleton-line skeleton-number"></div>
      </div>
    </section>
    <div class="episode-list-head">
      <div class="skeleton-line skeleton-section"></div>
    </div>
    <div class="ep-grid">
      <div v-for="i in 4" :key="i" class="card ep-card skeleton-ep-card">
        <div class="skeleton-line skeleton-episode-number"></div>
        <div class="ep-body">
          <div class="skeleton-line skeleton-episode-title"></div>
          <div class="skeleton-line skeleton-episode-meta"></div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { toast } from 'vue-sonner'
import BaseActionMenu from '~/components/BaseActionMenu.vue'
import {
  episodeNextStepText as resolveEpisodeNextStepText,
  episodeQueueStatus,
  episodeStatusText as resolveEpisodeStatusText,
  episodeStatusTone as resolveEpisodeStatusTone,
  failedStageLabel,
  hasRunnableEpisodeStage,
  isEpisodeFailed,
  needsEpisodeAction,
} from '~/composables/drama/episodeCardStatus'
import { aiConfigAPI, dramaAPI, episodeAPI } from '~/composables/useApi'

const route = useRoute()
const drama = ref(null)
const dramaId = Number(route.params.id)
const { confirm: dialogConfirm } = useDialog()
const addDialog = ref(false)
const creatingEpisode = ref(false)
const newEpisodeTitle = ref('')
const textConfigs = ref([])
const imageConfigs = ref([])
const videoConfigs = ref([])
const audioConfigs = ref([])
const newEpisodeImageConfigId = ref(null)
const newEpisodeVideoConfigId = ref(null)
const newEpisodeAudioConfigId = ref(null)
const newEpisodeVideoAspectRatio = ref('9:16')
const newEpisodeVideoResolution = ref('720p')
const promptDialog = ref(false)
const savingPromptOverrides = ref(false)
const episodeFilter = ref('all')
const governanceLoading = ref(false)
const governanceLoaded = ref(false)
let governanceLoadToken = 0
const promptTemplates = ref([])
const promptTemplateLabels = {
  character_image: '角色图',
  scene_image: '场景图',
  prop_image: '道具图',
  shot_frame: '镜头帧图',
  video: '视频提示词',
}
const promptForm = reactive({
  character_image: '',
  scene_image: '',
  prop_image: '',
  shot_frame: '',
  video: '',
})
const usableTextConfigs = computed(() => textConfigs.value.filter(c => c.is_active && c.is_usable))
const usableImageConfigs = computed(() => imageConfigs.value.filter(c => c.is_active && c.is_usable))
const usableVideoConfigs = computed(() => videoConfigs.value.filter(c => c.is_active && c.is_usable))
const usableAudioConfigs = computed(() => audioConfigs.value.filter(c => c.is_active && c.is_usable))
const canRunPipeline = computed(() => !!(usableTextConfigs.value.length && usableImageConfigs.value.length && usableVideoConfigs.value.length))
const episodes = computed(() => Array.isArray(drama.value?.episodes) ? drama.value.episodes : [])
const governanceReady = computed(() => governanceLoaded.value && !governanceLoading.value)
const governanceStatusText = computed(() => governanceLoading.value ? '正在加载每集制作状态' : '每集制作状态未加载')
const hasFullScript = computed(() => !!(drama.value?.full_script_content || drama.value?.fullScriptContent))
const hasSplitPreview = computed(() => {
  const episodes = drama.value?.split_preview?.episodes || drama.value?.splitPreview?.episodes || []
  return Array.isArray(episodes) && episodes.length > 0
})
const showImportPrimary = computed(() => !hasFullScript.value || !hasSplitPreview.value)
const runnableEpisodes = computed(() => episodes.value.filter(hasRunnableEpisodeStage))
const hasRunnableEpisodes = computed(() => runnableEpisodes.value.length > 0)
const activeQueueEpisodes = computed(() => episodes.value.filter(canReleaseEpisode))
const failedEpisodes = computed(() => episodes.value.filter(isEpisodeFailed))
const pausedEpisodes = computed(() => episodes.value.filter(ep => ep?.governance?.episode_status === 'paused' || ep?.status === 'paused'))
const needsActionEpisodes = computed(() => episodes.value.filter(needsEpisodeAction))
const hasActiveDramaQueue = computed(() => episodes.value.some(ep => {
  const status = ep?.governance?.queue?.status
  return status === 'waiting' || status === 'running'
}))
const runPipelineDisabledReason = computed(() => {
  if (!governanceReady.value) return governanceStatusText.value
  if (hasActiveDramaQueue.value) return '停止当前项目里正在排队或执行的剧集。'
  if (!canRunPipeline.value) return '请先在设置中补全文本、图片和视频的可用 AI 配置。'
  if (!hasRunnableEpisodes.value) return '当前项目没有可继续执行的剧集。'
  return `将把 ${runnableEpisodes.value.length} 集加入制作队列。`
})
const projectStatusCards = computed(() => {
  const cards = []
  if (!governanceReady.value && episodes.value.length) {
    cards.push({
      key: 'governance-loading',
      tone: 'neutral',
      label: '状态加载中',
      value: episodes.value.length,
      detail: '剧集制作状态会自动补齐，不影响进入单集工作台',
    })
    return cards
  }
  if (activeQueueEpisodes.value.length) {
    const running = activeQueueEpisodes.value.find(ep => episodeQueueStatus(ep) === 'running')
    cards.push({
      key: 'active',
      tone: 'info',
      label: running ? '正在执行' : '排队中',
      value: activeQueueEpisodes.value.length,
      detail: running ? `当前 ${episodeDisplayName(running)} · ${running?.governance?.current_stage_label || '制作中'}` : '等待队列推进',
    })
  }
  if (failedEpisodes.value.length) {
    const first = failedEpisodes.value[0]
    cards.push({
      key: 'failed',
      tone: 'error',
      label: '失败待处理',
      value: failedEpisodes.value.length,
      detail: `${episodeDisplayName(first)} · ${failedStageLabel(first) || '当前阶段'}`,
    })
  }
  if (pausedEpisodes.value.length) {
    cards.push({
      key: 'paused',
      tone: 'warning',
      label: '已暂停',
      value: pausedEpisodes.value.length,
      detail: '可在单集工作台恢复',
    })
  }
  if (runnableEpisodes.value.length && !activeQueueEpisodes.value.length) {
    cards.push({
      key: 'runnable',
      tone: 'success',
      label: '可继续制作',
      value: runnableEpisodes.value.length,
      detail: '启动批量制作前会再次确认外部 AI 调用',
    })
  }
  if (!cards.length && episodes.value.length) {
    cards.push({
      key: 'quiet',
      tone: 'neutral',
      label: '当前无队列异常',
      value: episodes.value.length,
      detail: '可进入单集继续制作或检查进度',
    })
  }
  return cards
})
const episodeFilterOptions = computed(() => [
  { value: 'all', label: `全部 ${episodes.value.length}` },
  { value: 'active', label: `执行中 ${activeQueueEpisodes.value.length}` },
  { value: 'failed', label: `失败 ${failedEpisodes.value.length}` },
  { value: 'needs_action', label: `需处理 ${needsActionEpisodes.value.length}` },
])
const showEpisodeFilters = computed(() => (
  episodes.value.length > 6
    || activeQueueEpisodes.value.length > 0
    || failedEpisodes.value.length > 0
    || needsActionEpisodes.value.length > 0
))
const visibleEpisodes = computed(() => {
  if (episodeFilter.value === 'active') return activeQueueEpisodes.value
  if (episodeFilter.value === 'failed') return failedEpisodes.value
  if (episodeFilter.value === 'needs_action') return needsActionEpisodes.value
  return episodes.value
})
const emptyEpisodeListText = computed(() => {
  if (!episodes.value.length) return showImportPrimary.value ? '先导入整剧开始制作，也可以在“更多操作”里手动补一集。' : '可以在“更多操作”里手动补一集。'
  return '当前筛选没有匹配剧集，切回“全部”查看完整列表。'
})
const firstEpisode = computed(() => episodes.value[0] || null)
const projectRailTitle = computed(() => {
  if (showImportPrimary.value) return '先导入整剧'
  if (failedEpisodes.value.length) return '先处理失败集'
  if (hasActiveDramaQueue.value) return '队列正在运行'
  if (hasRunnableEpisodes.value) return '可以继续批量制作'
  return firstEpisode.value ? '进入单集工作台' : '手动补一集'
})
const projectRailDetail = computed(() => {
  if (showImportPrimary.value) return '当前项目还缺整剧文本或拆集预览，先把内容入口补齐。'
  if (failedEpisodes.value.length) return `${failedEpisodes.value.length} 集存在失败阶段，建议先筛出来逐集处理。`
  if (hasActiveDramaQueue.value) return `${activeQueueEpisodes.value.length} 集在排队或执行，可在顶部停止批量制作。`
  if (hasRunnableEpisodes.value) return `${runnableEpisodes.value.length} 集可加入队列，启动前会再次确认外部 AI 调用。`
  return firstEpisode.value ? '项目没有明显队列异常，可以进入第一集继续检查制作状态。' : '当前还没有剧集，可以手动补一集开始。'
})
const projectRailActionLabel = computed(() => {
  if (showImportPrimary.value) return '导入整剧'
  if (failedEpisodes.value.length) return '查看失败'
  if (hasActiveDramaQueue.value) return '停止队列'
  if (hasRunnableEpisodes.value) return '启动批量制作'
  return firstEpisode.value ? '进入第一集' : '手动补一集'
})

function hasScript(ep) { return !!(ep.script_content || ep.scriptContent) }
function hasRaw(ep) { return !!(ep.content || ep.full_script_content || ep.fullScriptContent) }
function canReleaseEpisode(ep) {
  if (!governanceReady.value) return false
  const status = episodeQueueStatus(ep)
  return status === 'waiting' || status === 'running'
}
function canRetryEpisode(ep) {
  if (!governanceReady.value) return false
  if (canReleaseEpisode(ep)) return false
  const stages = Array.isArray(ep?.governance?.stages) ? ep.governance.stages : []
  return ep?.governance?.episode_status === 'failed'
    || stages.some(stage => stage?.status === 'failed')
}
function episodeDisplayName(ep) {
  return `E${String(ep?.episode_number || ep?.episodeNumber || 0).padStart(2, '0')}`
}
function hasEpisodeQueueAction(ep) {
  return canRetryEpisode(ep) || canReleaseEpisode(ep)
}
function queueLabel(ep) {
  const status = episodeQueueStatus(ep)
  if (status === 'running') return '执行中'
  if (status === 'waiting') {
    const pos = ep?.governance?.queue?.queue_position
    return pos ? `排队第 ${pos} 位` : '排队中'
  }
  if (status === 'failed') return '队列失败'
  if (status === 'cancelled') return '已释放'
  if (status === 'completed') return '排队完成'
  return '未排队'
}

function episodeStatusText(ep) {
  return resolveEpisodeStatusText(ep, governanceReady.value)
}

function episodeStatusTone(ep) {
  return resolveEpisodeStatusTone(ep, governanceReady.value)
}

function episodeNextStepText(ep) {
  return resolveEpisodeNextStepText(ep, governanceReady.value)
}

function runProjectRailAction() {
  if (showImportPrimary.value) {
    navigateTo(`/drama/${dramaId}/import`)
    return
  }
  if (failedEpisodes.value.length) {
    episodeFilter.value = 'failed'
    return
  }
  if (hasActiveDramaQueue.value) {
    stopDramaPipeline()
    return
  }
  if (hasRunnableEpisodes.value) {
    runDramaPipeline()
    return
  }
  if (firstEpisode.value) {
    navigateTo(`/drama/${dramaId}/episode/${firstEpisode.value.episode_number || firstEpisode.value.episodeNumber}`)
    return
  }
  openAddEpisode()
}

function configLabel(config) {
  if (!config) return ''
  let modelName = ''
  try { const m = JSON.parse(config.model || '[]'); modelName = Array.isArray(m) ? (m[0] || '') : (m || '') } catch { modelName = config.model || '' }
  return modelName ? `${config.name} · ${modelName} (${config.provider})` : `${config.name} (${config.provider})`
}

const imageConfigOptions = computed(() => usableImageConfigs.value.map(c => ({ label: configLabel(c), value: c.id })))
const videoConfigOptions = computed(() => usableVideoConfigs.value.map(c => ({ label: configLabel(c), value: c.id })))
const audioConfigOptions = computed(() => usableAudioConfigs.value.map(c => ({ label: configLabel(c), value: c.id })))
const videoAspectRatioOptions = [
  { label: '9:16 竖版', value: '9:16' },
  { label: '16:9 横版', value: '16:9' },
  { label: '1:1 方版', value: '1:1' },
]
const videoResolutionOptions = [
  { label: '720p', value: '720p' },
  { label: '1080p', value: '1080p' },
]
const canCreateEpisode = computed(() => !!(newEpisodeImageConfigId.value && newEpisodeVideoConfigId.value))

function getDramaVideoOutputDefaults() {
  try {
    const metadata = typeof drama.value?.metadata === 'string'
      ? JSON.parse(drama.value.metadata)
      : (drama.value?.metadata || {})
    const defaults = metadata?.video_output_defaults || {}
    return {
      aspect_ratio: defaults.aspect_ratio || '9:16',
      resolution: defaults.resolution || '720p',
    }
  } catch {
    return {
      aspect_ratio: '9:16',
      resolution: '720p',
    }
  }
}

function getDramaDefaultConfigIds() {
  try {
    const metadata = typeof drama.value?.metadata === 'string'
      ? JSON.parse(drama.value.metadata)
      : (drama.value?.metadata || {})
    return metadata?.default_config_ids || {}
  } catch {
    return {}
  }
}

function pickConfigOption(options, preferredId) {
  if (preferredId && options.some(item => item.value === preferredId)) return preferredId
  return options[0]?.value || null
}

async function load() {
  try {
    governanceLoaded.value = false
    drama.value = await dramaAPI.get(dramaId, { governance: 'none' })
    loadGovernanceSummary()
  } catch (e) {
    toast.error(e.message)
  }
}

function mergeGovernanceSummary(summary) {
  if (!drama.value || !Array.isArray(summary?.episodes)) return
  const governanceByEpisodeId = new Map(
    summary.episodes
      .filter(ep => ep?.id && ep?.governance)
      .map(ep => [Number(ep.id), ep.governance]),
  )
  drama.value = {
    ...drama.value,
    progress_overview: summary.progress_overview || drama.value.progress_overview,
    episodes: (drama.value.episodes || []).map((ep) => {
      const governance = governanceByEpisodeId.get(Number(ep.id))
      return governance ? { ...ep, governance } : ep
    }),
  }
}

async function loadGovernanceSummary() {
  const token = ++governanceLoadToken
  governanceLoading.value = true
  try {
    const summary = await dramaAPI.get(dramaId, { governance: 'summary' })
    if (token !== governanceLoadToken) return
    mergeGovernanceSummary(summary)
    governanceLoaded.value = true
  } catch (e) {
    if (token === governanceLoadToken) toast.error(e.message || '剧集制作状态加载失败')
  } finally {
    if (token === governanceLoadToken) governanceLoading.value = false
  }
}

async function loadConfigs() {
  try {
    const [texts, imgs, vids, auds] = await Promise.all([
      aiConfigAPI.list('text'),
      aiConfigAPI.list('image'),
      aiConfigAPI.list('video'),
      aiConfigAPI.list('audio'),
    ])
    textConfigs.value = texts || []
    imageConfigs.value = imgs || []
    videoConfigs.value = vids || []
    audioConfigs.value = auds || []
    if (!newEpisodeImageConfigId.value && usableImageConfigs.value.length) newEpisodeImageConfigId.value = usableImageConfigs.value[0].id
    if (!newEpisodeVideoConfigId.value && usableVideoConfigs.value.length) newEpisodeVideoConfigId.value = usableVideoConfigs.value[0].id
    if (!newEpisodeAudioConfigId.value && usableAudioConfigs.value.length) newEpisodeAudioConfigId.value = usableAudioConfigs.value[0].id
  } catch (e) {
    toast.error(e.message)
  }
}

function openAddEpisode() {
  newEpisodeTitle.value = ''
  const defaults = getDramaVideoOutputDefaults()
  const configIds = getDramaDefaultConfigIds()
  newEpisodeImageConfigId.value = pickConfigOption(imageConfigOptions.value, configIds.image_config_id)
  newEpisodeVideoConfigId.value = pickConfigOption(videoConfigOptions.value, configIds.video_config_id)
  newEpisodeAudioConfigId.value = pickConfigOption(audioConfigOptions.value, configIds.audio_config_id)
  newEpisodeVideoAspectRatio.value = defaults.aspect_ratio
  newEpisodeVideoResolution.value = defaults.resolution
  addDialog.value = true
}

async function addEpisode() {
  try {
    creatingEpisode.value = true
    await episodeAPI.create({
      drama_id: dramaId,
      title: newEpisodeTitle.value || undefined,
      image_config_id: newEpisodeImageConfigId.value,
      video_config_id: newEpisodeVideoConfigId.value,
      audio_config_id: newEpisodeAudioConfigId.value || null,
      video_aspect_ratio: newEpisodeVideoAspectRatio.value,
      video_resolution: newEpisodeVideoResolution.value,
    })
    toast.success('已添加新集')
    addDialog.value = false
    load()
  } catch (e) {
    toast.error(e.message)
  } finally {
    creatingEpisode.value = false
  }
}

async function runDramaPipeline() {
  if (!governanceReady.value) {
    toast.info('剧集制作状态加载中，请稍后再操作')
    return
  }
  if (!canRunPipeline.value) {
    toast.error('请先在设置中补全文本、图片和视频的可用 AI 配置（Base URL / API Key / Model）')
    navigateTo('/settings')
    return
  }
  const executableCount = runnableEpisodes.value.length
  if (!executableCount) {
    toast.info('当前项目没有可继续执行的剧集')
    return
  }
  const confirmed = await dialogConfirm({
    title: '启动批量制作？',
    message: `将把 ${executableCount} 集加入制作队列。`,
    detail: '后续步骤可能调用外部 AI 服务并消耗 API 额度，请确认不是误点。',
    confirmLabel: '确认启动',
    cancelLabel: '先不启动',
    destructive: true,
  })
  if (!confirmed) return
  try {
    const res = await dramaAPI.runPipeline(dramaId)
    toast.success(`已加入 ${res?.enqueued_count || 0} 集到批量制作队列`)
    await load()
  } catch (e) {
    toast.error(e.message)
  }
}

async function retryEpisode(ep) {
  if (!governanceReady.value) {
    toast.info('剧集制作状态加载中，请稍后再操作')
    return
  }
  if (!canRetryEpisode(ep)) {
    toast.info('当前集没有失败阶段需要重试')
    return
  }
  const confirmed = await dialogConfirm({
    title: '重试这一集？',
    message: `将重新开始「${ep?.governance?.current_stage_label || '当前'}」阶段。`,
    detail: '这会重置该阶段的失败信息，并把这一集重新放回制作队列。',
    confirmLabel: '确认重试',
    cancelLabel: '先不重试',
    destructive: true,
  })
  if (!confirmed) return
  try {
    await episodeAPI.retryPipeline(ep.id)
    toast.success(`已重试 ${ep.title}`)
    await load()
  } catch (e) {
    toast.error(e.message)
  }
}

async function releaseEpisode(ep) {
  if (!governanceReady.value) {
    toast.info('剧集制作状态加载中，请稍后再操作')
    return
  }
  const confirmed = await dialogConfirm({
    title: '释放这一集的队列？',
    message: `「${ep.title}」会从当前排队或执行状态中释放。`,
    detail: '适合处理卡住的任务；如果任务仍在外部平台运行，本地只会停止继续等待它。',
    confirmLabel: '确认释放',
    cancelLabel: '先不释放',
    destructive: true,
  })
  if (!confirmed) return
  try {
    await episodeAPI.forceReleaseQueue(ep.id, 'Released from drama detail')
    toast.success(`已释放 ${ep.title}`)
    await load()
  } catch (e) {
    toast.error(e.message)
  }
}

async function stopDramaPipeline() {
  if (!governanceReady.value) {
    toast.info('剧集制作状态加载中，请稍后再操作')
    return
  }
  const activeCount = (drama.value?.episodes || []).filter(ep => {
    const status = ep?.governance?.queue?.status
    return status === 'waiting' || status === 'running'
  }).length
  const confirmed = await dialogConfirm({
    title: '停止批量制作？',
    message: `将停止当前项目里 ${activeCount || '正在排队/执行的'} 个队列任务。`,
    detail: '已提交到外部平台的任务不一定能被取消，但本地会停止继续推进这些队列。',
    confirmLabel: '确认停止',
    cancelLabel: '继续制作',
    destructive: true,
  })
  if (!confirmed) return
  try {
    const res = await dramaAPI.stopPipeline(dramaId)
    toast.success(`已停止批量制作，处理 ${res?.cancelled_count || 0} 条队列`)
    await load()
  } catch (e) {
    toast.error(e.message)
  }
}

async function deleteEpisode(ep) {
  const confirmed = await dialogConfirm({
    title: '删除这一集？',
    message: `「${ep.title}」会从项目里移除，需要再次手动创建才能恢复。已生成图片、视频历史记录和本地文件不会被删除。`,
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return
  try {
    await episodeAPI.del(ep.id)
    toast.success(`已删除 ${ep.title}`)
    await load()
  } catch (e) {
    toast.error(e.message)
  }
}

onMounted(() => { load(); loadConfigs() })
</script>

<style scoped>
.page {
  padding: 28px 48px 40px;
  overflow-y: auto;
  height: 100%;
  animation: fadeUp 0.35s var(--ease-out) both;
}

.page-loading {
  pointer-events: none;
}

.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  margin-bottom: 24px;
  gap: 20px;
}
.head-actions { display: flex; align-items: center; gap: 10px; }
.head-left { display: flex; align-items: flex-start; gap: 12px; }
.head-info { display: flex; flex-direction: column; gap: 8px; }

.skeleton-line {
  display: block;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--bg-2) 25%, var(--bg-hover) 50%, var(--bg-2) 75%);
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite;
}
.skeleton-back { width: 74px; height: 32px; border-radius: var(--radius); }
.skeleton-title { width: min(320px, 42vw); height: 31px; }
.skeleton-meta { width: 210px; height: 16px; }
.skeleton-action { width: 118px; height: 36px; border-radius: var(--radius); }
.skeleton-label { width: 58px; height: 12px; }
.skeleton-number { width: 42px; height: 24px; }
.skeleton-section { width: 92px; height: 16px; }
.skeleton-episode-number { width: 44px; height: 28px; }
.skeleton-episode-title { width: 220px; height: 17px; }
.skeleton-episode-meta { width: 160px; height: 13px; }
.skeleton-overview-card,
.skeleton-ep-card {
  cursor: default;
}

.back-btn {
  display: flex; align-items: center; gap: 6px;
  padding: 7px 12px; font-size: 13px; font-weight: 500;
  border: 1px solid var(--border); border-radius: var(--radius);
  background: var(--bg-0); color: var(--text-2);
  cursor: pointer; transition: all 0.18s var(--ease-out);
  box-shadow: var(--shadow-xs);
}
.back-btn:hover { background: var(--bg-hover); border-color: var(--border-strong); color: var(--text-0); }

.page-title {
  font-family: var(--font-display);
  font-size: 26px; font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.page-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.style-chip {
  font-size: 11px; font-weight: 500;
  padding: 2px 8px;
  background: var(--accent-bg); color: var(--accent-text);
  border-radius: 99px; border: 1px solid rgba(184,120,20,0.12);
}
.meta-divider { width: 3px; height: 3px; border-radius: 50%; background: var(--text-3); }
.meta-item {
  display: flex; align-items: center; gap: 5px;
  font-size: 12.5px; color: var(--text-2);
}

.drama-overview {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  padding: 14px;
  margin-bottom: 12px;
}

.project-dashboard {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  align-items: start;
  gap: 18px;
}

.project-main-column {
  min-width: 0;
}

.overview-card {
  background: var(--bg-1);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.overview-label {
  font-size: 12px;
  color: var(--text-2);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.overview-card strong {
  font-family: var(--font-display);
  font-size: 22px;
  line-height: 1;
}
.project-stage-panel {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px;
  margin-bottom: 18px;
}
.project-stage-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 12px 14px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: rgba(255,255,255,0.72);
}
.project-stage-item span {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-2);
}
.project-stage-item strong {
  font-family: var(--font-display);
  font-size: 24px;
  line-height: 1;
  color: var(--text-0);
}
.project-stage-item small {
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.5;
}
.project-stage-item.is-info { border-color: rgba(46, 170, 220, 0.22); }
.project-stage-item.is-warning { border-color: rgba(184,120,20,0.2); }
.project-stage-item.is-error { border-color: rgba(220, 92, 92, 0.22); }
.project-stage-item.is-error strong { color: var(--error); }
.project-stage-item.is-success strong { color: var(--success); }

/* Section label */
.section-label {
  display: flex; align-items: center; gap: 7px;
  font-size: 12px; font-weight: 800;
  color: var(--text-2); letter-spacing: 0.08em;
  text-transform: uppercase;
}
.episode-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.episode-filter-tabs {
  display: flex;
  gap: 4px;
  padding: 2px;
  border-radius: var(--radius);
  background: var(--bg-2);
}
.episode-filter-tab {
  border: 0;
  background: transparent;
  color: var(--text-2);
  border-radius: calc(var(--radius) - 2px);
  padding: 5px 9px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
.episode-filter-tab.active {
  background: #fff;
  color: var(--text-0);
  box-shadow: var(--shadow-xs);
}

/* Episode Grid */
.ep-grid { display: flex; flex-direction: column; gap: 10px; }

.ep-card {
  display: flex; align-items: center; gap: 16px;
  padding: 14px 16px;
  cursor: pointer;
  animation: fadeUp 0.35s var(--ease-out) both;
  transition: transform 0.18s var(--ease-out), box-shadow 0.18s var(--ease-out), border-color 0.18s;
}
.ep-body { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 8px; }
.ep-governance { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.queue-chip {
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 12px;
  color: var(--text-2);
  background: var(--bg-1);
}
.queue-chip--running { border-color: rgba(46, 170, 220, 0.25); color: var(--accent); }
.queue-chip--waiting { border-color: rgba(184,120,20,0.18); color: var(--warning); }
.queue-chip--failed { border-color: rgba(220, 92, 92, 0.24); color: var(--error); }
.queue-chip--cancelled { border-color: rgba(140,140,150,0.2); color: var(--text-2); }
.queue-chip--completed { border-color: rgba(52, 168, 83, 0.24); color: var(--success); }
.queue-chip--stage { color: var(--text-1); }
.ep-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  position: relative;
}
.ep-actions-trigger {
  min-width: 84px;
  justify-content: center;
}
.prompt-dialog { max-width: 820px; width: min(820px, calc(100vw - 48px)); }
.menu-btn {
  width: 100%;
  justify-content: flex-start;
}
.menu-btn.danger {
  color: var(--error);
}
.menu-btn.danger:hover {
  background: var(--error-bg);
  color: var(--error);
}
.ep-card:hover {
  border-color: var(--accent);
  box-shadow: var(--shadow);
  transform: translateX(4px);
}

.ep-number {
  width: 44px; height: 44px; flex-shrink: 0;
  border-radius: var(--radius);
  background: var(--bg-2);
  border: 1px solid var(--border);
  display: flex; align-items: center; justify-content: center;
  font-family: var(--font-mono);
  font-size: 12px; font-weight: 700;
  color: var(--text-2);
  transition: all 0.18s;
}
.ep-card:hover .ep-number {
  background: var(--accent-bg);
  border-color: rgba(184,120,20,0.2);
  color: var(--accent);
}

.ep-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.ep-title { font-size: 14px; font-weight: 600; color: var(--text-0); }
.ep-status { display: flex; align-items: center; gap: 6px; }
.status-dot {
  width: 6px; height: 6px; border-radius: 50%;
}
.dot-ready { background: var(--success); }
.dot-pending { background: var(--text-3); }
.dot-imported { background: var(--warning); }
.dot-running { background: var(--accent); }
.dot-waiting { background: var(--warning); }
.dot-failed { background: var(--error); }
.status-text { font-size: 12px; color: var(--text-2); }
.ep-duration { font-size: 12px; color: var(--text-2); font-family: var(--font-mono); margin-left: 4px; }
.ep-next-step {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-2);
}

.ep-arrow { color: var(--text-2); flex-shrink: 0; transition: transform 0.18s; }
.ep-card:hover .ep-arrow { transform: translateX(3px); color: var(--accent); }

/* Empty */
.ep-empty {
  display: flex; flex-direction: column; align-items: center; gap: 10px;
  padding: 48px; text-align: center; color: var(--text-2); font-size: 13px;
  border-style: dashed;
}
.ep-empty-icon {
  width: 48px; height: 48px; border-radius: 50%;
  background: var(--bg-2); display: flex; align-items: center; justify-content: center;
}

.project-rail {
  position: sticky;
  top: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rail-card {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rail-kicker {
  color: var(--text-2);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.rail-card h2 {
  color: var(--text-0);
  font-size: 18px;
  font-weight: 800;
  line-height: 1.25;
}

.rail-card p {
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.65;
  margin: 0;
}

.rail-action {
  width: 100%;
  justify-content: center;
}

.rail-metric-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
  color: var(--text-2);
  font-size: 13px;
}

.rail-metric-row strong {
  color: var(--text-0);
  font-size: 18px;
  font-family: var(--font-display);
}

.rail-metric-row strong.is-danger {
  color: var(--error);
}

.rail-secondary {
  justify-content: center;
}

.dialog-mask {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 38, 0.18);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.dialog {
  width: min(760px, 100%);
  max-height: min(860px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 26px 26px 22px;
  border-radius: 28px;
  background:
    radial-gradient(circle at top left, rgba(122,167,255,0.14), transparent 34%),
    radial-gradient(circle at top right, rgba(76,125,255,0.08), transparent 26%),
    linear-gradient(180deg, rgba(255,255,255,0.98), rgba(242,247,255,0.92));
  overflow: hidden;
  border: 1px solid rgba(27, 41, 64, 0.08);
  box-shadow: 0 22px 52px rgba(32, 48, 77, 0.14), 0 8px 18px rgba(32, 48, 77, 0.08);
}
.dialog-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.dialog-head-copy { display: flex; flex-direction: column; gap: 8px; max-width: 520px; }
.dialog-kicker {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-2);
}
.dialog-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dialog-title { font-size: 28px; font-weight: 800; color: var(--text-0); letter-spacing: -0.03em; }
.dialog-badge {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  background: rgba(76,125,255,0.1);
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 700;
}
.dialog-sub { font-size: 14px; line-height: 1.7; color: var(--text-2); }
.dialog-summary {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.summary-chip {
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  background: rgba(255,255,255,0.78);
  border: 1px solid rgba(27, 41, 64, 0.08);
  font-size: 12px;
  color: var(--text-2);
}
.dialog-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  overflow-y: auto;
  padding-right: 4px;
}
.dialog-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border-radius: 22px;
  background: rgba(255,255,255,0.72);
  border: 1px solid rgba(27, 41, 64, 0.08);
}
.dialog-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.dialog-section-title { font-size: 14px; font-weight: 700; color: var(--text-0); }
.dialog-section-copy { font-size: 12.5px; color: var(--text-2); }
.config-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.config-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px;
  border-radius: 18px;
  background: linear-gradient(180deg, rgba(244,248,255,0.96), rgba(255,255,255,0.78));
  border: 1px solid rgba(27, 41, 64, 0.08);
}
.config-card-kicker {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-2);
}
.dialog-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 2px;
}
.dialog-foot-copy {
  flex: 1;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-2);
}
.field { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12px; font-weight: 600; color: var(--text-1); }
.field-hint { font-size: 12px; color: var(--text-2); }

/* Dark redesign pass */
.page {
  background: var(--bg-page);
}
.page-head {
  align-items: center;
}
.back-btn,
.episode-filter-tabs,
.ep-number,
.summary-chip {
  background: rgba(15, 22, 32, 0.9);
  border-color: var(--border);
  color: var(--text-1);
}
.back-btn:hover,
.episode-filter-tab.active {
  background: var(--bg-hover);
  color: var(--text-0);
}
.page-title {
  letter-spacing: 0;
}
.drama-overview,
.project-stage-panel,
.ep-card,
.rail-card,
.dialog,
.dialog-section,
.config-card {
  background: var(--bg-panel);
  border-color: var(--border);
  box-shadow: var(--shadow-card);
}
.overview-card,
.project-stage-item {
  background: rgba(8, 12, 18, 0.62);
  border-color: var(--border);
  border-radius: 8px;
}
.style-chip,
.queue-chip,
.dialog-badge {
  background: var(--accent-bg);
  border-color: rgba(143, 183, 255, 0.26);
  color: var(--accent-text);
}
.ep-card {
  border-radius: 10px;
}
.ep-card:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-card);
}
.dialog-mask {
  background: rgba(0, 0, 0, 0.68);
  backdrop-filter: blur(10px);
}
.dialog {
  border-radius: 14px;
}
.config-card {
  border-radius: 10px;
}

@media (max-width: 860px) {
  .project-dashboard {
    grid-template-columns: 1fr;
  }

  .project-rail {
    position: static;
    order: -1;
  }

  .drama-overview {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .dialog {
    width: 100%;
    max-height: calc(100vh - 24px);
    padding: 18px;
    border-radius: 22px;
  }

  .dialog-title {
    font-size: 24px;
  }

  .config-grid {
    grid-template-columns: 1fr;
  }

  .dialog-foot {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
