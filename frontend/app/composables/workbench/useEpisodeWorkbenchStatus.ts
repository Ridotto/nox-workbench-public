import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { toast } from 'vue-sonner'
import {
  aiConfigAPI,
  characterAPI,
  composeAPI,
  customReferenceAPI,
  dramaAPI,
  episodeAPI,
  imageAPI,
  mergeAPI,
  promptReferenceAPI,
  propAPI,
  sceneAPI,
  videoAPI,
  voicesAPI,
} from '~/composables/useApi'
import type {
  ImageGenerationEntry,
  ImageGenerationStateMap,
  VideoGenerationEntry,
  VideoGenerationStateMap,
  VideoReuseHintMap,
  WorkbenchEntity,
  WorkbenchRecord,
} from './types'
import {
  generationFailureMessage,
  isGenerationFailed,
  isGenerationPending,
  isStoryboardImageFrameGeneration,
  normalizeGenerationStatus,
} from './generationStatus'

interface DramaLike extends WorkbenchRecord {
  title?: string
  episodes?: EpisodeLike[]
}

interface EpisodeLike extends WorkbenchEntity {
  episode_number?: number
  episodeNumber?: number
  content?: string
  script_content?: string
  scriptContent?: string
  image_config_id?: number
  imageConfigId?: number
  video_config_id?: number
  videoConfigId?: number
  audio_config_id?: number
  audioConfigId?: number
  video_aspect_ratio?: string
  videoAspectRatio?: string
  video_resolution?: string
  videoResolution?: string
  governance?: WorkbenchRecord | null
  status?: string
}

interface StoryboardVersionLike extends WorkbenchEntity {
  id: number
  label?: string
  version_number?: number
  versionNumber?: number
  source_version_id?: number
  sourceVersionId?: number
  locked_at?: string
  lockedAt?: string
}

interface StoryboardLike extends WorkbenchEntity {
  id: number
  duration?: number
  composed_video_url?: string
  composedVideoUrl?: string
  video_url?: string
  videoUrl?: string
  dialogue?: string
  composed_image?: string
  composedImage?: string
  first_frame_image?: string
  firstFrameImage?: string
  last_frame_image?: string
  lastFrameImage?: string
  selected_image_gen_id?: number
  selectedImageGenId?: number
  selected_video_gen_id?: number
  selectedVideoGenId?: number
  tts_audio_url?: string
  ttsAudioUrl?: string
  subtitle_url?: string
  subtitleUrl?: string
}

interface AssetLike extends WorkbenchEntity {
  image_url?: string
  imageUrl?: string
  url?: string
  local_path?: string
  localPath?: string
  image_gen_id?: number
  imageGenId?: number
  selected_image_gen_id?: number
  selectedImageGenId?: number
  is_global?: boolean
  isGlobal?: boolean
  custom_repair_shot_id?: number
  customRepairShotId?: number
}

interface AiConfigLike extends WorkbenchEntity {
  name?: string
  provider?: string
  base_url?: string
  baseUrl?: string
  model?: string | string[]
  protocol?: string
  settings?: WorkbenchRecord
  image_capabilities?: WorkbenchRecord
  imageCapabilities?: WorkbenchRecord
  video_capabilities?: WorkbenchRecord
  videoCapabilities?: WorkbenchRecord
  is_active?: boolean
  is_usable?: boolean
}

interface VoiceProfile {
  id: string
  label: string
  gender: string
  traits: string
  suitable: string
}

interface GovernanceQueueLike extends WorkbenchRecord {
  status?: string
  queue_position?: number
  error_message?: string
}

interface GovernanceStageSnapshotLike extends WorkbenchRecord {
  storyboard_version_id?: number
}

interface GovernanceStageLike extends WorkbenchRecord {
  stage_type?: string
  stage_label?: string
  status?: string
  error_message?: string
  input_snapshot?: GovernanceStageSnapshotLike
  output_snapshot?: GovernanceStageSnapshotLike
}

interface GovernanceLike extends WorkbenchRecord {
  queue?: GovernanceQueueLike
  episode_status?: string
  current_stage?: string
  current_stage_label?: string
  active_storyboard_version_id?: number | null
  target_storyboard_version_id?: number | null
  is_historical_view?: boolean
  stages?: GovernanceStageLike[]
}

interface WorkbenchStatusNotice {
  tone: 'info' | 'warning' | 'error' | 'success'
  title: string
  detail: string
}

interface ImageGenerationLike extends ImageGenerationEntry {}

interface UseEpisodeWorkbenchStatusOptions {
  dramaId: number
  episodeNumber: number
  panel: Ref<string>
  prodTab: Ref<string>
  route: RouteLocationNormalizedLoaded
  router: Router
  selectedSb: Ref<StoryboardLike | null>
  drama: Ref<DramaLike | null>
  episode: Ref<EpisodeLike | null>
  chars: Ref<AssetLike[]>
  scenes: Ref<AssetLike[]>
  propsList: Ref<AssetLike[]>
  customRefs: Ref<AssetLike[]>
  sbs: Ref<StoryboardLike[]>
  mergeData: Ref<WorkbenchRecord | null>
  projectChars: Ref<AssetLike[]>
  projectScenes: Ref<AssetLike[]>
  projectProps: Ref<AssetLike[]>
  projectCustomRefs: Ref<AssetLike[]>
  promptScopedCustomRefs?: Ref<AssetLike[]>
  storyboardVersions: Ref<StoryboardVersionLike[]>
  governanceSnapshot: Ref<WorkbenchRecord | null>
  rn: Ref<boolean>
  rt: Ref<string>
  loadLatestGridImage: () => Promise<void>
  cancelPolling?: () => void
}

interface ImageSizePreset {
  aspectRatio: string
  resolution: string
  size: string
  label: string
}

const FALLBACK_IMAGE_SIZE_PRESETS: ImageSizePreset[] = [
  { aspectRatio: '16:9', resolution: '1.5K', size: '1536x864', label: '16:9 · 1.5K' },
  { aspectRatio: '9:16', resolution: '1.5K', size: '864x1536', label: '9:16 · 1.5K' },
  { aspectRatio: '1:1', resolution: '1024p', size: '1024x1024', label: '1:1 · 1024p' },
]

const IMAGE_ASPECT_RATIO_LABELS: Record<string, string> = {
  '1:1': '1:1 方图',
  '4:3': '4:3 横图',
  '3:4': '3:4 竖图',
  '5:4': '5:4 横图',
  '4:5': '4:5 竖图',
  '3:2': '3:2 横图',
  '2:3': '2:3 竖图',
  '16:9': '16:9 横版',
  '9:16': '9:16 竖版',
  '21:9': '21:9 超宽',
  '9:21': '9:21 超竖',
}

const IMAGE_QUALITY_OPTIONS = [
  { label: '自动', value: 'auto' },
  { label: '低', value: 'low' },
  { label: '中', value: 'medium' },
  { label: '高', value: 'high' },
]

const FALLBACK_VIDEO_ASPECT_RATIOS = ['9:16', '16:9', '1:1']
const FALLBACK_VIDEO_RESOLUTIONS = ['720p', '1080p']

function normalizeStringOptionList(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback
  const options = value.map(item => String(item || '').trim()).filter(Boolean)
  return options.length ? Array.from(new Set(options)) : fallback
}

function videoCapabilityOptions(
  caps: WorkbenchRecord | null | undefined,
  snakeKey: string,
  camelKey: string,
  fallback: string[],
) {
  return normalizeStringOptionList(caps?.[snakeKey] ?? caps?.[camelKey], fallback)
}

const ROLLBACK_STAGE_ORDER = [
  'raw_content',
  'script_rewrite',
  'extract_assets',
  'voice_assignment',
  'storyboard',
  'dubbing',
  'shot_frames',
  'video_generation',
  'compose',
  'merge',
] as const

const ROLLBACK_STAGE_LABELS: Record<string, string> = {
  raw_content: '原始内容',
  script_rewrite: 'AI 改写',
  extract_assets: '提取角色/场景/道具',
  voice_assignment: '角色音色',
  storyboard: '分镜拆解',
  dubbing: '镜头配音',
  shot_frames: '故事板图',
  video_generation: '视频生成',
  compose: '配音字幕合成',
  merge: '整集拼接',
}

function firstModelName(config?: AiConfigLike | null) {
  const raw = config?.model
  if (Array.isArray(raw)) return String(raw[0] || '').trim()
  try {
    const parsed = JSON.parse(String(raw || '[]')) as unknown
    if (Array.isArray(parsed)) return String(parsed[0] || '').trim()
    return String(parsed || '').trim()
  } catch {
    return String(raw || '').trim()
  }
}

function getImageCapabilities(config?: AiConfigLike | null) {
  return config?.image_capabilities || config?.imageCapabilities || null
}

function imageSizePresetsForConfig(config?: AiConfigLike | null) {
  const raw = getImageCapabilities(config)?.size_options || getImageCapabilities(config)?.sizeOptions
  if (Array.isArray(raw)) {
    const options = raw.map((item: any) => {
      const aspectRatio = String(item?.aspect_ratio || item?.aspectRatio || '').trim()
      const resolution = String(item?.resolution || '').trim()
      const size = String(item?.size || '').trim()
      if (!aspectRatio || !resolution || !size) return null
      return {
        aspectRatio,
        resolution,
        size,
        label: String(item?.label || `${aspectRatio} · ${resolution}`).trim(),
      }
    }).filter(Boolean) as ImageSizePreset[]
    if (options.length) return options
  }
  return FALLBACK_IMAGE_SIZE_PRESETS
}

function imageDefaultSizeForConfig(config?: AiConfigLike | null) {
  const caps = getImageCapabilities(config)
  return String(caps?.default_size || caps?.defaultSize || '').trim()
}

function findDefaultImageSizePreset(
  config: AiConfigLike | null | undefined,
  presets: ImageSizePreset[],
) {
  if (!presets.length) return null
  const defaultSize = imageDefaultSizeForConfig(config)
  return (defaultSize ? presets.find(item => item.size === defaultSize) : null)
    || presets.find(item => item.aspectRatio === '16:9' && item.resolution === '2K')
    || presets.find(item => item.aspectRatio === '16:9')
    || presets[0]
}

function preferredImageSizePresetForAspect(
  config: AiConfigLike | null | undefined,
  presets: ImageSizePreset[],
  aspectRatio: string,
) {
  const defaultPreset = findDefaultImageSizePreset(config, presets)
  return presets.find(item => item.aspectRatio === aspectRatio && item.resolution === defaultPreset?.resolution)
    || presets.find(item => item.aspectRatio === aspectRatio && item.resolution === '2K')
    || presets.find(item => item.aspectRatio === aspectRatio)
    || defaultPreset
    || null
}

function imageQualityOptionsForConfig(config?: AiConfigLike | null) {
  const raw = getImageCapabilities(config)?.quality_options || getImageCapabilities(config)?.qualityOptions
  if (!Array.isArray(raw) || !raw.length) return []
  return raw.map((item: any) => {
    if (typeof item === 'object' && item) {
      const value = String(item.value || '').trim()
      return value ? { label: String(item.label || value), value } : null
    }
    const value = String(item || '').trim()
    return value ? (IMAGE_QUALITY_OPTIONS.find(option => option.value === value) || { label: value, value }) : null
  }).filter((item): item is { label: string; value: string } => Boolean(item))
}

export function useEpisodeWorkbenchStatus(options: UseEpisodeWorkbenchStatusOptions) {
  const { confirm: dialogConfirm } = useDialog()
  const {
    dramaId,
    episodeNumber,
    panel,
    prodTab,
    route,
    router,
    selectedSb,
    drama,
    episode,
    chars,
    scenes,
    propsList,
    customRefs,
    sbs,
    mergeData,
    projectChars,
    projectScenes,
    projectProps,
    projectCustomRefs,
    promptScopedCustomRefs,
    storyboardVersions,
    governanceSnapshot,
    rn,
    rt,
    loadLatestGridImage,
    cancelPolling,
  } = options

  const textConfigs = ref<AiConfigLike[]>([])
  const imageConfigs = ref<AiConfigLike[]>([])
  const videoConfigs = ref<AiConfigLike[]>([])
  const audioConfigs = ref<AiConfigLike[]>([])

  const voiceProfiles = ref<VoiceProfile[]>([])
  const storyboardLayout = ref('3x3')
  const imageAspectRatio = ref('16:9')
  const imageResolution = ref('2K')
  const imageQuality = ref('auto')
  const imageConfigOverrideId = ref<number | null>(null)
  const videoAspectRatio = ref('9:16')
  const videoResolution = ref('720p')
  const extractTextConfigOverrideId = ref<number | null>(null)
  const storyboardTextConfigOverrideId = ref<number | null>(null)
  const segmentTextConfigOverrideId = ref<number | null>(null)
  const shotTextConfigOverrideId = ref<number | null>(null)
  const segmentVideoConfigOverrideId = ref<number | null>(null)
  const shotVideoConfigOverrideId = ref<number | null>(null)
  const segmentVideoAspectRatio = ref('9:16')
  const segmentVideoResolution = ref('720p')
  const shotVideoAspectRatio = ref('9:16')
  const shotVideoResolution = ref('720p')
  const includeStoryboardReference = ref(true)
  const promptScopedCustomReferenceRows = promptScopedCustomRefs || ref<AssetLike[]>([])

  const pendingCharImageIds = ref<number[]>([])
  const pendingSceneImageIds = ref<number[]>([])
  const pendingPropImageIds = ref<number[]>([])
  const failedCharImageMessages = ref<Record<number, string>>({})
  const failedSceneImageMessages = ref<Record<number, string>>({})
  const failedPropImageMessages = ref<Record<number, string>>({})
  const pendingShotFrameKeys = ref<string[]>([])
  const pendingVideoIds = ref<number[]>([])
  const pendingComposeIds = ref<number[]>([])
  const failedShotFrameMessages = ref<Record<number, string>>({})
  const failedVideoMessages = ref<Record<number, string>>({})
  const failedComposeMessages = ref<Record<number, string>>({})
  const imageGenerationStates = ref<ImageGenerationStateMap>({})
  const videoGenerationStates = ref<VideoGenerationStateMap>({})
  const videoReuseHints = ref<VideoReuseHintMap>({})
  const refreshRunToken = ref(0)

  let autoRefreshTimer: ReturnType<typeof window.setTimeout> | null = null
  let disposed = false

  const epId = computed(() => Number(episode.value?.id || 0) || 0)
  const charsVoiced = computed(() => chars.value.filter(item => item.voice_style || item.voiceStyle).length)
  const voiceSampleCount = computed(() => chars.value.filter(item => item.voice_sample_url || item.voiceSampleUrl).length)
  const composedCount = computed(() => sbs.value.filter(item => item.composed_video_url || item.composedVideoUrl).length)
  const mergeUrl = computed(() => String(
    mergeData.value?.current_merged_url
      || mergeData.value?.currentMergedUrl
      || mergeData.value?.merged_url
      || mergeData.value?.mergedUrl
      || '',
  ))
  const propImgCount = computed(() => propsList.value.filter(item => item.image_url || item.imageUrl).length)
  const governance = computed<GovernanceLike | null>(() => (
    (governanceSnapshot.value || episode.value?.governance || null) as GovernanceLike | null
  ))

  const usableTextConfigs = computed(() => textConfigs.value.filter(item => item.is_active && item.is_usable))
  const usableImageConfigs = computed(() => imageConfigs.value.filter(item => item.is_active && item.is_usable))
  const usableVideoConfigs = computed(() => videoConfigs.value.filter(item => item.is_active && item.is_usable))
  const usableAudioConfigs = computed(() => audioConfigs.value.filter(item => item.is_active && item.is_usable))

  const voiceSelectOptions = computed(() => voiceProfiles.value.map(item => ({ label: `${item.label} · ${item.traits}`, value: item.id })))
  const videoConfigSelectOptions = computed(() => videoConfigs.value.map((item) => {
    let modelName = ''
    try {
      const parsed = JSON.parse(String(item.model || '[]')) as unknown
      modelName = Array.isArray(parsed)
        ? String(parsed[0] || '')
        : String(parsed || '')
    } catch {
      modelName = Array.isArray(item.model) ? String(item.model[0] || '') : String(item.model || '')
    }
    const label = modelName ? `${modelName} (${item.provider})` : `${item.name} (${item.provider})`
    return { label, value: item.id }
  }))

  const storyboardLayoutOptions = [
    { label: '3x3 故事板', value: '3x3' },
    { label: '2x3 故事板', value: '2x3' },
  ]
  const currentStoryboardVersion = computed(() => {
    return resolveStoryboardVersionFromList(storyboardVersions.value, route.query.sv)
  })
  const shouldLoadStoryboardScopedPromptReferences = computed(() => (
    panel.value === 'production' && prodTab.value === 'shotVideos'
  ))
  const currentStoryboardVersionId = computed(() => currentStoryboardVersion.value?.id || null)
  const currentStoryboardVersionNumber = computed(() => Number(currentStoryboardVersion.value?.version_number || currentStoryboardVersion.value?.versionNumber || 0) || null)
  const currentStoryboardVersionSourceId = computed(() => Number(
    currentStoryboardVersion.value?.source_version_id
      || currentStoryboardVersion.value?.sourceVersionId
      || 0,
  ) || null)
  const currentStoryboardVersionLabel = computed(() => currentStoryboardVersion.value?.label || '')
  const latestStoryboardVersion = computed(() => storyboardVersions.value[storyboardVersions.value.length - 1] || null)
  const latestStoryboardVersionNumber = computed(() => Number(
    latestStoryboardVersion.value?.version_number
      || latestStoryboardVersion.value?.versionNumber
      || 0,
  ) || null)
  const currentStoryboardVersionLockedAt = computed(() => String(
    currentStoryboardVersion.value?.locked_at
      || currentStoryboardVersion.value?.lockedAt
      || '',
  ))
  const currentStoryboardVersionLocked = computed(() => !!currentStoryboardVersionLockedAt.value)
  const shouldUseStoryboardRebreakFlow = computed(() => (
    !!currentStoryboardVersionSourceId.value
    || (!!currentStoryboardVersionId.value && !!sbs.value.length)
  ))

  const governanceQueueLabel = computed(() => {
    const status = governance.value?.queue?.status
    if (status === 'running') return '执行中'
    if (status === 'waiting') {
      const position = governance.value?.queue?.queue_position
      return position ? `排队第 ${position} 位` : '排队中'
    }
    if (status === 'failed') return '队列失败'
    if (status === 'cancelled') return '已释放'
    if (episode.value?.status === 'paused') return '已暂停'
    return ''
  })
  const governanceCurrentStageKey = computed(() => String(governance.value?.current_stage || ''))
  const governanceCurrentStageLabel = computed(() => String(governance.value?.current_stage_label || ''))
  const isHistoricalGovernanceView = computed(() => (
    !!currentStoryboardVersionNumber.value
    && !!latestStoryboardVersionNumber.value
    && currentStoryboardVersionNumber.value !== latestStoryboardVersionNumber.value
  ))
  const canRetryEpisodePipeline = computed(() => {
    if (isHistoricalGovernanceView.value) return false
    const queueStatus = String(governance.value?.queue?.status || '').trim()
    if (queueStatus === 'waiting' || queueStatus === 'running') return false
    const stages = Array.isArray(governance.value?.stages) ? governance.value.stages : []
    return episode.value?.status === 'failed'
      || stages.some((item: GovernanceStageLike) => item.status === 'failed')
  })
  const canReleaseEpisodeQueue = computed(() => {
    if (isHistoricalGovernanceView.value) return false
    const queueStatus = String(governance.value?.queue?.status || '').trim()
    return queueStatus === 'waiting' || queueStatus === 'running'
  })
  const canRollbackCurrentStage = computed(() => (
    !!governanceCurrentStageKey.value && !isHistoricalGovernanceView.value
  ))
  const canResumeEpisodePipeline = computed(() => (
    episode.value?.status === 'paused'
      && !!governanceCurrentStageKey.value
      && !isHistoricalGovernanceView.value
  ))
  const hasAdvancedEpisodeActions = computed(() => !isHistoricalGovernanceView.value && (
    canResumeEpisodePipeline.value
      || canRetryEpisodePipeline.value
      || canReleaseEpisodeQueue.value
      || canRollbackCurrentStage.value
  ))
  const queuePillClass = computed(() => {
    const status = governance.value?.queue?.status || episode.value?.status
    if (status === 'running' || status === 'processing') return 'is-progress'
    if (status === 'failed') return 'is-error'
    if (status === 'waiting' || status === 'queued') return 'is-warning'
    return ''
  })
  const failedGovernanceStage = computed(() => Array.isArray(governance.value?.stages)
    ? governance.value.stages.find((item: GovernanceStageLike) => item.status === 'failed') || null
    : null)
  const pendingGenerationSummary = computed(() => {
    const items: string[] = []
    const assetImageCount = pendingCharImageIds.value.length + pendingSceneImageIds.value.length + pendingPropImageIds.value.length
    if (assetImageCount) items.push(`${assetImageCount} 个资产图`)
    if (pendingShotFrameKeys.value.length) items.push(`${pendingShotFrameKeys.value.length} 个故事板图`)
    if (pendingVideoIds.value.length) items.push(`${pendingVideoIds.value.length} 个单镜头视频`)
    if (pendingComposeIds.value.length) items.push(`${pendingComposeIds.value.length} 个合成任务`)
    return items
  })
  const failedGenerationSummary = computed(() => {
    const items: string[] = []
    const assetImageCount = Object.keys(failedCharImageMessages.value).length
      + Object.keys(failedSceneImageMessages.value).length
      + Object.keys(failedPropImageMessages.value).length
    if (assetImageCount) items.push(`${assetImageCount} 个资产图`)
    if (Object.keys(failedShotFrameMessages.value).length) items.push(`${Object.keys(failedShotFrameMessages.value).length} 个故事板图`)
    if (Object.keys(failedVideoMessages.value).length) items.push(`${Object.keys(failedVideoMessages.value).length} 个单镜头视频`)
    if (Object.keys(failedComposeMessages.value).length) items.push(`${Object.keys(failedComposeMessages.value).length} 个合成任务`)
    return items
  })
  function isStructuredStoryboardJsonError(message: string) {
    return /AI 结构化输出没有返回可解析的 JSON|JSON|Expected .* after array element/i.test(message)
  }

  function buildStageFailureNotice(stageLabel: string, errorMessage: string): WorkbenchStatusNotice {
    if (stageLabel.includes('分镜') && isStructuredStoryboardJsonError(errorMessage)) {
      return {
        tone: 'error',
        title: '分镜返回格式不合法',
        detail: '文本模型返回的分镜 JSON 不完整或格式错误，后端没有保存这次分镜。可在高级操作里重试当前阶段；如果连续失败，优先切换更稳定的文本模型或简化本集内容后再试。',
      }
    }
    return {
      tone: 'error',
      title: `${stageLabel}执行失败`,
      detail: errorMessage
        ? `${errorMessage}。处理对应配置、Prompt 或素材后，可在高级操作里重试当前阶段。`
        : '处理对应配置、Prompt 或素材后，可在高级操作里重试当前阶段。',
    }
  }

  const workbenchStateNotice = computed<WorkbenchStatusNotice | null>(() => {
    if (isHistoricalGovernanceView.value) {
      return {
        tone: 'warning',
        title: '历史版本只读',
        detail: '当前查看的不是最新分镜版本，生成和修改入口会锁定；点击右上角主按钮可切回最新版本。',
      }
    }

    const queueStatus = String(governance.value?.queue?.status || '').trim()
    const queueError = String(governance.value?.queue?.error_message || '').trim()
    const failedStage = failedGovernanceStage.value
    const processingStage = Array.isArray(governance.value?.stages)
      ? governance.value.stages.find((item: GovernanceStageLike) => item.status === 'processing' || item.status === 'verifying')
      : null
    const queueBusy = queueStatus === 'waiting' || queueStatus === 'running'

    if (queueBusy) {
      const position = governance.value?.queue?.queue_position
      return {
        tone: 'info',
        title: queueStatus === 'waiting' ? (position ? `排队第 ${position} 位` : '正在排队') : '队列执行中',
        detail: governanceCurrentStageLabel.value
          ? `当前阶段是「${governanceCurrentStageLabel.value}」。可以离开页面，刷新后会继续显示当前进度。`
          : '可以离开页面，刷新后会继续显示当前进度。',
      }
    }

    if (processingStage) {
      return {
        tone: 'info',
        title: `${processingStage.stage_label || '当前阶段'}处理中`,
        detail: '后台仍在处理这一阶段，可以刷新或离开页面后回来继续查看。',
      }
    }

    if (failedStage || queueStatus === 'failed' || episode.value?.status === 'failed') {
      const stageLabel = String(failedStage?.stage_label || governanceCurrentStageLabel.value || '当前阶段')
      const errorMessage = String(failedStage?.error_message || queueError || '').trim()
      return buildStageFailureNotice(stageLabel, errorMessage)
    }

    if (episode.value?.status === 'paused') {
      return {
        tone: 'warning',
        title: '当前剧集已暂停',
        detail: '可在高级操作里恢复当前剧集；恢复后会重新进入制作队列，并可能继续调用外部 AI 服务。',
      }
    }

    if (failedGenerationSummary.value.length) {
      return {
        tone: 'error',
        title: '有生成任务失败',
        detail: `${failedGenerationSummary.value.join('、')}失败；失败原因显示在对应卡片或任务历史里，调整后可重新生成。`,
      }
    }

    return null
  })
  const storyboardStageRun = computed(() => Array.isArray(governance.value?.stages)
    ? governance.value.stages.find((item: GovernanceStageLike) => item.stage_type === 'storyboard') || null
    : null)
  const storyboardStageVersionId = computed(() => {
    const stage = storyboardStageRun.value
    const raw = stage?.input_snapshot?.storyboard_version_id
      ?? stage?.output_snapshot?.storyboard_version_id
      ?? null
    const parsed = Number(raw || 0)
    return parsed || null
  })
  const isStoryboardStageForCurrentVersion = computed(() => {
    if (!storyboardStageRun.value) return false
    if (storyboardStageVersionId.value != null) {
      return storyboardStageVersionId.value === currentStoryboardVersionId.value
    }
    return !currentStoryboardVersionId.value
  })
  const currentStoryboardFailureMessage = computed(() => {
    if (!storyboardStageRun.value || !isStoryboardStageForCurrentVersion.value) return ''
    if (storyboardStageRun.value.status !== 'failed') return ''
    return String(storyboardStageRun.value.error_message || '').trim()
  })

  const lockedImageConfigId = computed(() => episode.value?.image_config_id || episode.value?.imageConfigId || null)
  const lockedVideoConfigId = computed(() => episode.value?.video_config_id || episode.value?.videoConfigId || null)
  const lockedAudioConfigId = computed(() => episode.value?.audio_config_id || episode.value?.audioConfigId || null)
  const lockedAudioProvider = computed(() => audioConfigs.value.find(item => item.id === lockedAudioConfigId.value)?.provider || '')
  const fallbackUsableTextConfigId = computed(() => usableTextConfigs.value[0]?.id || null)
  const fallbackUsableVideoConfigId = computed(() => usableVideoConfigs.value[0]?.id || null)
  const lockedVideoConfigUsable = computed(() => {
    const lockedId = lockedVideoConfigId.value
    return !!lockedId && usableVideoConfigs.value.some(item => item.id === lockedId)
  })
  const effectiveLockedVideoConfigId = computed(() => lockedVideoConfigUsable.value ? lockedVideoConfigId.value : fallbackUsableVideoConfigId.value)
  const lockedVideoProtocol = computed(() => {
    const target = videoConfigs.value.find(item => item.id === lockedVideoConfigId.value)
    return target?.protocol || String(target?.settings?.protocol || '')
  })
  const lockedVideoCapabilities = computed(() => {
    const target = videoConfigs.value.find(item => item.id === lockedVideoConfigId.value)
    return target?.video_capabilities || target?.videoCapabilities || null
  })
  const segmentVideoProtocol = computed(() => videoProtocolForConfig(activeSegmentVideoConfig.value))
  const shotVideoProtocol = computed(() => videoProtocolForConfig(activeShotVideoConfig.value))
  const segmentVideoCapabilities = computed(() => videoCapabilitiesForConfig(activeSegmentVideoConfig.value))
  const shotVideoCapabilities = computed(() => videoCapabilitiesForConfig(activeShotVideoConfig.value))
  const videoAspectRatioOptions = computed(() => {
    return videoCapabilityOptions(
      lockedVideoCapabilities.value,
      'aspect_ratios',
      'aspectRatios',
      FALLBACK_VIDEO_ASPECT_RATIOS,
    ).map(value => ({ label: IMAGE_ASPECT_RATIO_LABELS[value] || value, value }))
  })
  const videoResolutionOptions = computed(() => {
    return videoCapabilityOptions(
      lockedVideoCapabilities.value,
      'resolutions',
      'resolutions',
      FALLBACK_VIDEO_RESOLUTIONS,
    ).map(value => ({ label: value, value }))
  })
  const segmentVideoAspectRatioOptions = computed(() => videoAspectRatioOptionsForCapabilities(segmentVideoCapabilities.value))
  const segmentVideoResolutionOptions = computed(() => videoResolutionOptionsForCapabilities(segmentVideoCapabilities.value))
  const shotVideoAspectRatioOptions = computed(() => videoAspectRatioOptionsForCapabilities(shotVideoCapabilities.value))
  const shotVideoResolutionOptions = computed(() => videoResolutionOptionsForCapabilities(shotVideoCapabilities.value))
  const storyboardDurationMin = computed(() => 1)
  const storyboardDurationMax = computed(() => 15)
  const videoDurationMin = computed(() => Number(
    lockedVideoCapabilities.value?.min_duration_seconds
      || lockedVideoCapabilities.value?.minDurationSeconds
      || 1,
  ))
  const videoDurationMax = computed(() => Number(
    lockedVideoCapabilities.value?.max_duration_seconds
      || lockedVideoCapabilities.value?.maxDurationSeconds
      || 15,
  ))
  const segmentVideoDurationMin = computed(() => videoDurationMinForCapabilities(segmentVideoCapabilities.value))
  const segmentVideoDurationMax = computed(() => videoDurationMaxForCapabilities(segmentVideoCapabilities.value))
  const shotVideoDurationMin = computed(() => videoDurationMinForCapabilities(shotVideoCapabilities.value))
  const shotVideoDurationMax = computed(() => videoDurationMaxForCapabilities(shotVideoCapabilities.value))
  const segmentVideoMaxReferenceImages = computed(() => videoMaxReferenceImagesForCapabilities(segmentVideoCapabilities.value))
  const shotVideoMaxReferenceImages = computed(() => videoMaxReferenceImagesForCapabilities(shotVideoCapabilities.value))
  const shotDurationMin = storyboardDurationMin
  const shotDurationMax = storyboardDurationMax
  const fallbackUsableImageConfigId = computed(() => usableImageConfigs.value[0]?.id || null)
  const lockedImageConfigUsable = computed(() => {
    const lockedId = lockedImageConfigId.value
    return !!lockedId && usableImageConfigs.value.some(item => item.id === lockedId)
  })
  const effectiveLockedImageConfigId = computed(() => lockedImageConfigUsable.value ? lockedImageConfigId.value : fallbackUsableImageConfigId.value)
  const activeImageConfigId = computed<number | null>({
    get: () => imageConfigOverrideId.value ?? effectiveLockedImageConfigId.value,
    set: (value) => {
      const next = value == null || value === 0 ? null : Number(value)
      imageConfigOverrideId.value = next && next !== lockedImageConfigId.value ? next : null
    },
  })
  const activeImageConfig = computed(() => imageConfigs.value.find(item => item.id === activeImageConfigId.value) || null)
  const activeExtractTextConfigId = computed<number | null>({
    get: () => extractTextConfigOverrideId.value ?? fallbackUsableTextConfigId.value,
    set: (value) => {
      extractTextConfigOverrideId.value = value == null || Number(value) <= 0 ? null : Number(value)
    },
  })
  const activeStoryboardTextConfigId = computed<number | null>({
    get: () => storyboardTextConfigOverrideId.value ?? fallbackUsableTextConfigId.value,
    set: (value) => {
      storyboardTextConfigOverrideId.value = value == null || Number(value) <= 0 ? null : Number(value)
    },
  })
  const activeSegmentTextConfigId = computed<number | null>({
    get: () => segmentTextConfigOverrideId.value ?? fallbackUsableTextConfigId.value,
    set: (value) => {
      segmentTextConfigOverrideId.value = value == null || Number(value) <= 0 ? null : Number(value)
    },
  })
  const activeShotTextConfigId = computed<number | null>({
    get: () => shotTextConfigOverrideId.value ?? fallbackUsableTextConfigId.value,
    set: (value) => {
      shotTextConfigOverrideId.value = value == null || Number(value) <= 0 ? null : Number(value)
    },
  })
  const activeSegmentVideoConfigId = computed<number | null>({
    get: () => segmentVideoConfigOverrideId.value ?? effectiveLockedVideoConfigId.value,
    set: (value) => {
      const next = value == null || Number(value) <= 0 ? null : Number(value)
      segmentVideoConfigOverrideId.value = next && next !== effectiveLockedVideoConfigId.value ? next : null
    },
  })
  const activeShotVideoConfigId = computed<number | null>({
    get: () => shotVideoConfigOverrideId.value ?? effectiveLockedVideoConfigId.value,
    set: (value) => {
      const next = value == null || Number(value) <= 0 ? null : Number(value)
      shotVideoConfigOverrideId.value = next && next !== effectiveLockedVideoConfigId.value ? next : null
    },
  })
  const activeSegmentVideoConfig = computed(() => videoConfigs.value.find(item => item.id === activeSegmentVideoConfigId.value) || null)
  const activeShotVideoConfig = computed(() => videoConfigs.value.find(item => item.id === activeShotVideoConfigId.value) || null)
  const imageConfigOptions = computed(() => usableImageConfigs.value.map(item => ({ label: configLabel(item), value: item.id })))
  const textConfigOptions = computed(() => usableTextConfigs.value.map(item => ({ label: configLabel(item), value: item.id })))
  const videoConfigOptions = computed(() => usableVideoConfigs.value.map(item => ({ label: configLabel(item), value: item.id })))
  const lockedVideoConfigLabel = computed(() => configLabel(videoConfigs.value.find(item => item.id === lockedVideoConfigId.value)))
  const lockedAudioConfigLabel = computed(() => configLabel(audioConfigs.value.find(item => item.id === lockedAudioConfigId.value)))
  const currentImageSizePresets = computed(() => imageSizePresetsForConfig(activeImageConfig.value))
  const imageAspectRatioOptions = computed(() => {
    return [...new Set(currentImageSizePresets.value.map(item => item.aspectRatio))]
      .map(value => ({ label: IMAGE_ASPECT_RATIO_LABELS[value] || value, value }))
  })
  const imageResolutionOptions = computed(() => {
    const seen = new Set<string>()
    return currentImageSizePresets.value
      .filter(item => item.aspectRatio === imageAspectRatio.value)
      .filter((item) => {
        if (seen.has(item.resolution)) return false
        seen.add(item.resolution)
        return true
      })
      .map(item => ({ label: item.resolution, value: item.resolution }))
  })
  const imageQualityOptions = computed(() => imageQualityOptionsForConfig(activeImageConfig.value))
  const imageQualityForRequest = computed(() => imageQualityOptions.value.length ? imageQuality.value : undefined)
  const currentImageSizePreset = computed(() => {
    return currentImageSizePresets.value.find(item => item.aspectRatio === imageAspectRatio.value && item.resolution === imageResolution.value)
      || preferredImageSizePresetForAspect(activeImageConfig.value, currentImageSizePresets.value, imageAspectRatio.value)
      || null
  })
  const imageSize = computed(() => {
    return currentImageSizePreset.value?.size || '1024x1024'
  })
  const isStoryboardBreaking = computed(() => {
    if (rn.value && rt.value === 'storyboard_breaker') return true
    const queueStatus = String(governance.value?.queue?.status || '').trim()
    return isStoryboardStageForCurrentVersion.value && (
      storyboardStageRun.value?.status === 'processing'
        || (governanceCurrentStageKey.value === 'storyboard' && (queueStatus === 'running' || episode.value?.status === 'processing'))
    )
  })

  let lastImageDefaultKey = ''
  watch([activeImageConfigId, currentImageSizePresets], () => {
    const presets = currentImageSizePresets.value
    const key = `${activeImageConfigId.value || 'none'}:${presets.map(item => item.size).join('|')}`
    if (key === lastImageDefaultKey) return
    lastImageDefaultKey = key
    const defaultPreset = findDefaultImageSizePreset(activeImageConfig.value, presets)
    if (!defaultPreset) return
    imageAspectRatio.value = defaultPreset.aspectRatio
    imageResolution.value = defaultPreset.resolution
  }, { immediate: true })

  watch([currentImageSizePresets, imageAspectRatio], () => {
    const presets = currentImageSizePresets.value
    const availableAspectRatios = [...new Set(presets.map(item => item.aspectRatio))]
    if (!availableAspectRatios.length) return
    let nextAspectRatio = imageAspectRatio.value
    if (!availableAspectRatios.includes(nextAspectRatio)) {
      nextAspectRatio = availableAspectRatios[0]
      imageAspectRatio.value = nextAspectRatio
    }
    const available = presets.filter(item => item.aspectRatio === nextAspectRatio).map(item => item.resolution)
    if (available.length && !available.includes(imageResolution.value)) {
      imageResolution.value = preferredImageSizePresetForAspect(activeImageConfig.value, presets, nextAspectRatio)?.resolution || available[0]
    }
  }, { immediate: true })

  watch(imageQualityOptions, (options) => {
    const available = options.map(item => item.value)
    if (available.length && !available.includes(imageQuality.value)) {
      imageQuality.value = available[0]
    }
  }, { immediate: true })

  watch([videoAspectRatioOptions, videoResolutionOptions], ([aspectOptions, resolutionOptions]) => {
    const availableAspectRatios = aspectOptions.map(item => item.value)
    if (availableAspectRatios.length && !availableAspectRatios.includes(videoAspectRatio.value)) {
      videoAspectRatio.value = availableAspectRatios[0]
    }
    const availableResolutions = resolutionOptions.map(item => item.value)
    if (availableResolutions.length && !availableResolutions.includes(videoResolution.value)) {
      videoResolution.value = availableResolutions[0]
    }
  }, { immediate: true })

  watch([segmentVideoAspectRatioOptions, segmentVideoResolutionOptions], ([aspectOptions, resolutionOptions]) => {
    const availableAspectRatios = aspectOptions.map(item => item.value)
    if (availableAspectRatios.length && !availableAspectRatios.includes(segmentVideoAspectRatio.value)) {
      segmentVideoAspectRatio.value = availableAspectRatios[0]
    }
    const availableResolutions = resolutionOptions.map(item => item.value)
    if (availableResolutions.length && !availableResolutions.includes(segmentVideoResolution.value)) {
      segmentVideoResolution.value = availableResolutions[0]
    }
  }, { immediate: true })

  watch([shotVideoAspectRatioOptions, shotVideoResolutionOptions], ([aspectOptions, resolutionOptions]) => {
    const availableAspectRatios = aspectOptions.map(item => item.value)
    if (availableAspectRatios.length && !availableAspectRatios.includes(shotVideoAspectRatio.value)) {
      shotVideoAspectRatio.value = availableAspectRatios[0]
    }
    const availableResolutions = resolutionOptions.map(item => item.value)
    if (availableResolutions.length && !availableResolutions.includes(shotVideoResolution.value)) {
      shotVideoResolution.value = availableResolutions[0]
    }
  }, { immediate: true })

  watch([lockedAudioConfigId, audioConfigs], () => {
    void loadVoices()
  }, { deep: true })

  onBeforeUnmount(() => {
    disposed = true
    refreshRunToken.value += 1
    clearAutoRefreshTimer()
  })

  function clearAutoRefreshTimer() {
    if (typeof window !== 'undefined' && autoRefreshTimer) {
      window.clearTimeout(autoRefreshTimer)
      autoRefreshTimer = null
    }
  }

  function isRefreshStale(runToken?: number) {
    return disposed || (runToken != null && runToken !== refreshRunToken.value)
  }

  async function loadForRefresh<T>(
    runToken: number,
    loader: () => Promise<T>,
    fallback: T,
    apply: (value: T) => void,
  ) {
    try {
      const value = await loader()
      if (isRefreshStale(runToken)) return false
      apply(value)
      return true
    } catch {
      if (isRefreshStale(runToken)) return false
      apply(fallback)
      return true
    }
  }

  async function loadPromptScopedCustomReferences(
    runToken: number,
    dramaId: number,
    storyboards: StoryboardLike[],
    customRepairShotIds: number[] = [],
  ) {
    const scopedRows: AssetLike[] = []
    for (const storyboard of storyboards) {
      const storyboardId = Number(storyboard?.id || 0)
      if (!storyboardId) continue
      try {
        const rows = await promptReferenceAPI.list({
          drama_id: dramaId,
          storyboard_id: storyboardId,
        }) as AssetLike[]
        if (isRefreshStale(runToken)) return []
        scopedRows.push(...rows)
      } catch {
        if (isRefreshStale(runToken)) return []
      }
    }
    const repairShotIds = [...new Set(customRepairShotIds.map(Number).filter(id => id > 0))]
    for (const customRepairShotId of repairShotIds) {
      try {
        const rows = await promptReferenceAPI.list({
          drama_id: dramaId,
          custom_repair_shot_id: customRepairShotId,
        }) as AssetLike[]
        if (isRefreshStale(runToken)) return []
        scopedRows.push(...rows)
      } catch {
        if (isRefreshStale(runToken)) return []
      }
    }
    const byKey = new Map<string, AssetLike>()
    for (const row of scopedRows) {
      byKey.set(String(row?.id || `${row?.storyboard_id || row?.storyboardId || row?.custom_repair_shot_id || row?.customRepairShotId || 0}:${row?.name || ''}`), row)
    }
    return [...byKey.values()]
  }

  function resolveStoryboardVersionFromList(versions: StoryboardVersionLike[], requestedVersionNumber: unknown) {
    if (!versions.length) return null
    const requested = Number(requestedVersionNumber || 0)
    if (requested) {
      return versions.find(item => Number(item.version_number || item.versionNumber || 0) === requested)
        || versions[versions.length - 1]
        || null
    }
    return versions[versions.length - 1] || null
  }

  function isInvalidStoryboardVersionError(error: unknown) {
    const message = String((error as any)?.message || error || '')
    return /storyboard version/i.test(message) && /不属于当前集|does not belong/i.test(message)
  }

  async function clearInvalidStoryboardVersionQuery() {
    const nextQuery = { ...route.query }
    delete nextQuery.sv
    await router.replace({ query: nextQuery })
  }

  function configLabel(config?: AiConfigLike | null) {
    if (!config) return '未配置'
    const modelName = firstModelName(config)
    return modelName
      ? `${config.name || '未命名配置'} · ${modelName} (${config.provider || 'unknown'})`
      : `${config.name || '未命名配置'} (${config.provider || 'unknown'})`
  }

  function videoProtocolForConfig(config?: AiConfigLike | null) {
    return config?.protocol || String(config?.settings?.protocol || '')
  }

  function videoCapabilitiesForConfig(config?: AiConfigLike | null) {
    return config?.video_capabilities || config?.videoCapabilities || null
  }

  function videoAspectRatioOptionsForCapabilities(caps?: WorkbenchRecord | null) {
    return videoCapabilityOptions(
      caps,
      'aspect_ratios',
      'aspectRatios',
      FALLBACK_VIDEO_ASPECT_RATIOS,
    ).map(value => ({ label: IMAGE_ASPECT_RATIO_LABELS[value] || value, value }))
  }

  function videoResolutionOptionsForCapabilities(caps?: WorkbenchRecord | null) {
    return videoCapabilityOptions(
      caps,
      'resolutions',
      'resolutions',
      FALLBACK_VIDEO_RESOLUTIONS,
    ).map(value => ({ label: value, value }))
  }

  function videoDurationMinForCapabilities(caps?: WorkbenchRecord | null) {
    const value = Number(caps?.min_duration_seconds || caps?.minDurationSeconds || 1)
    return Number.isFinite(value) && value > 0 ? value : 1
  }

  function videoDurationMaxForCapabilities(caps?: WorkbenchRecord | null) {
    const value = Number(caps?.max_duration_seconds || caps?.maxDurationSeconds || 15)
    return Number.isFinite(value) && value > 0 ? value : 15
  }

  function videoMaxReferenceImagesForCapabilities(caps?: WorkbenchRecord | null) {
    const raw = caps?.max_reference_images ?? caps?.maxReferenceImages ?? caps?.reference_image_limit ?? caps?.referenceImageLimit ?? 6
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 6
  }

  function framePendingKey(id: number, frameType: string) {
    return `${id}:${frameType}`
  }

  function imageHistoryKey(kind: 'character' | 'scene' | 'prop' | 'storyboard' | 'custom_reference' | 'prompt_reference', id: number) {
    return `${kind}:${id}`
  }

  function updateImageGenerationStates(nextStates: ImageGenerationStateMap, keysToClear: string[] = []) {
    const merged = { ...imageGenerationStates.value }
    for (const key of keysToClear) delete merged[key]
    for (const [key, value] of Object.entries(nextStates)) merged[key] = value
    imageGenerationStates.value = merged
  }

  function imageTaskHistory(kind: 'character' | 'scene' | 'prop' | 'storyboard' | 'custom_reference' | 'prompt_reference', id: number) {
    return imageGenerationStates.value[imageHistoryKey(kind, id)]?.history || []
  }

  function getImageTaskId(task: ImageGenerationEntry | null) {
    return Number(task?.id || 0) || 0
  }

  function getImageTaskStatus(task: ImageGenerationEntry | null) {
    return String(task?.status || '').trim()
  }

  function getImageTaskCreatedAt(task: ImageGenerationEntry | null) {
    return String(task?.created_at || task?.createdAt || '').trim()
  }

  function getImageTaskLabel(task: ImageGenerationEntry | null) {
    return String(task?.label || '').trim()
  }

  function getImageTaskUrl(task: ImageGenerationEntry | null) {
    return String(task?.local_path || task?.localPath || task?.image_url || task?.imageUrl || '').trim()
  }

  function hasImageTaskLocalFile(task: ImageGenerationEntry | null) {
    return !!getImageTaskUrl(task)
  }

  function isPendingCharImage(id: number) {
    return pendingCharImageIds.value.includes(id)
  }

  function isPendingSceneImage(id: number) {
    return pendingSceneImageIds.value.includes(id)
  }

  function isPendingPropImage(id: number) {
    return pendingPropImageIds.value.includes(id)
  }

  function assetImageFailureMessage(kind: 'character' | 'scene' | 'prop', id: number) {
    if (kind === 'character') return failedCharImageMessages.value[id] || ''
    if (kind === 'scene') return failedSceneImageMessages.value[id] || ''
    return failedPropImageMessages.value[id] || ''
  }

  function assetImageState(kind: 'character' | 'scene' | 'prop', id: number, imageUrl?: string | null) {
    if (imageUrl) return 'ready'
    if (kind === 'character' && isPendingCharImage(id)) return 'pending'
    if (kind === 'scene' && isPendingSceneImage(id)) return 'pending'
    if (kind === 'prop' && isPendingPropImage(id)) return 'pending'
    if (assetImageFailureMessage(kind, id)) return 'failed'
    return 'idle'
  }

  function assetImageBadgeClass(kind: 'character' | 'scene' | 'prop', id: number, imageUrl?: string | null) {
    const state = assetImageState(kind, id, imageUrl)
    if (state === 'ready') return 'is-ready'
    if (state === 'pending') return 'is-pending'
    if (state === 'failed') return 'is-failed'
    return ''
  }

  function assetImageStatusText(kind: 'character' | 'scene' | 'prop', id: number, imageUrl?: string | null) {
    const state = assetImageState(kind, id, imageUrl)
    if (state === 'ready') return '已生成'
    if (state === 'pending') return '生成中'
    if (state === 'failed') return '失败'
    return '待生成'
  }

  function assetImageStatusDetail(kind: 'character' | 'scene' | 'prop', id: number, imageUrl?: string | null) {
    const state = assetImageState(kind, id, imageUrl)
    if (state === 'ready') return '已生成'
    if (state === 'pending') return '生成中'
    if (state === 'failed') return '生成失败'
    return '待生成'
  }

  function isPendingShotFrame(id: number, frameType: string) {
    return pendingShotFrameKeys.value.includes(framePendingKey(id, frameType))
  }

  function shotFrameFailMessage(id: number) {
    return failedShotFrameMessages.value[id] || ''
  }

  function isPendingVideo(id: number) {
    return pendingVideoIds.value.includes(id)
  }

  function videoFailMessage(id: number) {
    return failedVideoMessages.value[id] || ''
  }

  function videoTaskState(id: number) {
    return videoGenerationStates.value[id] || null
  }

  function videoTaskLatest(id: number) {
    return videoTaskState(id)?.latest || null
  }

  function videoTaskHistory(id: number) {
    const history = videoTaskState(id)?.history || []
    return history
  }

  function getVideoTaskId(task: VideoGenerationEntry | null) {
    return Number(task?.id || 0) || 0
  }

  function getVideoTaskStatus(task: VideoGenerationEntry | null) {
    return String(task?.status || '').trim()
  }

  function getVideoTaskError(task: VideoGenerationEntry | null) {
    return String(task?.error_msg || task?.errorMsg || '').trim()
  }

  function getVideoTaskCreatedAt(task: VideoGenerationEntry | null) {
    return String(task?.created_at || task?.createdAt || '').trim()
  }

  function hasVideoTaskLocalFile(task: VideoGenerationEntry | null) {
    return !!(task?.local_path || task?.localPath)
  }

  function formatVideoTaskTime(value: string) {
    const raw = String(value || '').trim()
    if (!raw) return ''
    const date = new Date(raw)
    if (!Number.isNaN(date.getTime())) {
      const mm = String(date.getMonth() + 1).padStart(2, '0')
      const dd = String(date.getDate()).padStart(2, '0')
      const hh = String(date.getHours()).padStart(2, '0')
      const minute = String(date.getMinutes()).padStart(2, '0')
      return `${mm}-${dd} ${hh}:${minute}`
    }
    return raw.replace('T', ' ').slice(5, 16)
  }

  function videoTaskStatusText(status: string) {
    const normalized = normalizeGenerationStatus(status)
    if (normalized === 'pending') return '处理中'
    if (normalized === 'superseded') return '已转为历史'
    if (normalized === 'completed') return '已完成'
    if (normalized === 'failed') return '失败'
    return status || '未知'
  }

  function videoTaskStatusClass(status: string) {
    const normalized = normalizeGenerationStatus(status)
    if (normalized === 'pending') return 'processing'
    if (normalized === 'superseded') return 'idle'
    if (normalized === 'completed') return 'completed'
    if (normalized === 'failed') return 'failed'
    return 'idle'
  }

  function summarizeResetStages(stageType: string) {
    const startIndex = ROLLBACK_STAGE_ORDER.indexOf(stageType as any)
    if (startIndex < 0) return '当前阶段及后续阶段'
    return ROLLBACK_STAGE_ORDER
      .slice(startIndex)
      .map(item => ROLLBACK_STAGE_LABELS[item])
      .join('、')
  }

  function countStoryboardsWithAny(keys: Array<keyof StoryboardLike>) {
    return sbs.value.filter(sb => keys.some(key => !!sb[key])).length
  }

  function appendGeneratedStoryboardCounts(lines: string[]) {
    const frameCount = countStoryboardsWithAny(['first_frame_image', 'firstFrameImage', 'last_frame_image', 'lastFrameImage', 'composed_image', 'composedImage'])
    const dubbingCount = countStoryboardsWithAny(['tts_audio_url', 'ttsAudioUrl', 'subtitle_url', 'subtitleUrl'])
    const videoCount = countStoryboardsWithAny(['video_url', 'videoUrl'])
    if (frameCount || pendingShotFrameKeys.value.length) {
      const pendingCopy = pendingShotFrameKeys.value.length ? `，另有 ${pendingShotFrameKeys.value.length} 个生成中的帧图任务` : ''
      lines.push(`当前故事板图：${frameCount} 个镜头已有故事板图/参考图/拼图${pendingCopy}。`)
    }
    if (dubbingCount) lines.push(`当前配音字幕：${dubbingCount} 个镜头已有配音或字幕。`)
    if (videoCount || pendingVideoIds.value.length) {
      const pendingCopy = pendingVideoIds.value.length ? `，另有 ${pendingVideoIds.value.length} 个生成中的视频任务` : ''
      lines.push(`当前视频：${videoCount} 个镜头已有视频${pendingCopy}。`)
    }
    if (composedCount.value) lines.push(`当前配音字幕合成：${composedCount.value} 个镜头已有合成视频。`)
    if (mergeUrl.value) lines.push('当前整集成片：已有整集拼接结果。')
  }

  function appendCurrentCounts(stageType: string, lines: string[]) {
    const deletesStoryboards = ['raw_content', 'script_rewrite', 'extract_assets', 'voice_assignment', 'storyboard'].includes(stageType)
    if (chars.value.length || scenes.value.length || propsList.value.length) {
      if (stageType === 'raw_content' || stageType === 'script_rewrite' || stageType === 'extract_assets') {
        lines.push(`当前资产：${chars.value.length} 个角色、${scenes.value.length} 个场景、${propsList.value.length} 个道具。`)
      }
    }
    if (charsVoiced.value || voiceSampleCount.value) {
      if (stageType === 'voice_assignment') {
        const sampleCopy = voiceSampleCount.value ? `，其中 ${voiceSampleCount.value} 个有音色样本` : ''
        lines.push(`当前音色：${charsVoiced.value} 个角色已设置音色${sampleCopy}。`)
      }
    }
    if (deletesStoryboards) {
      if (sbs.value.length) lines.push(`当前分镜：${sbs.value.length} 个镜头会一起删除。`)
      appendGeneratedStoryboardCounts(lines)
      return
    }

    const dubbingCount = countStoryboardsWithAny(['tts_audio_url', 'ttsAudioUrl', 'subtitle_url', 'subtitleUrl'])
    const videoCount = countStoryboardsWithAny(['video_url', 'videoUrl'])
    const frameCount = countStoryboardsWithAny(['first_frame_image', 'firstFrameImage', 'last_frame_image', 'lastFrameImage', 'composed_image', 'composedImage'])

    if (stageType === 'dubbing') {
      if (dubbingCount) lines.push(`当前配音字幕：${dubbingCount} 个镜头已有配音或字幕。`)
      if (composedCount.value) lines.push(`当前配音字幕合成：${composedCount.value} 个镜头已有合成视频。`)
      if (mergeUrl.value) lines.push('当前整集成片：已有整集拼接结果。')
    } else if (stageType === 'shot_frames') {
      if (sbs.value.length) lines.push(`当前分镜：${sbs.value.length} 个镜头的图、视频、配音字幕字段会被重置。`)
      if (frameCount || pendingShotFrameKeys.value.length) {
        const pendingCopy = pendingShotFrameKeys.value.length ? `，另有 ${pendingShotFrameKeys.value.length} 个生成中的帧图任务` : ''
        lines.push(`当前故事板图：${frameCount} 个镜头已有故事板图/参考图/拼图${pendingCopy}。`)
      }
      if (dubbingCount) lines.push(`当前配音字幕：${dubbingCount} 个镜头已有配音或字幕。`)
      if (videoCount || pendingVideoIds.value.length) {
        const pendingCopy = pendingVideoIds.value.length ? `，另有 ${pendingVideoIds.value.length} 个生成中的视频任务` : ''
        lines.push(`当前视频：${videoCount} 个镜头已有视频${pendingCopy}。`)
      }
      if (composedCount.value) lines.push(`当前配音字幕合成：${composedCount.value} 个镜头已有合成视频。`)
      if (mergeUrl.value) lines.push('当前整集成片：已有整集拼接结果。')
    } else if (stageType === 'video_generation') {
      if (videoCount || pendingVideoIds.value.length) {
        const pendingCopy = pendingVideoIds.value.length ? `，另有 ${pendingVideoIds.value.length} 个生成中的视频任务` : ''
        lines.push(`当前视频：${videoCount} 个镜头已有视频${pendingCopy}。`)
      }
      if (composedCount.value) lines.push(`当前配音字幕合成：${composedCount.value} 个镜头已有合成视频。`)
      if (mergeUrl.value) lines.push('当前整集成片：已有整集拼接结果。')
    } else if (stageType === 'compose') {
      if (composedCount.value) lines.push(`当前配音字幕合成：${composedCount.value} 个镜头已有合成视频。`)
      if (mergeUrl.value) lines.push('当前整集成片：已有整集拼接结果。')
    } else if (stageType === 'merge' && mergeUrl.value) {
      lines.push('当前整集成片：已有整集拼接结果。')
    }
  }

  function buildRollbackImpactDetail(stageType: string) {
    const cleanupLines: string[] = []
    const currentLines: string[] = []

    if (stageType === 'raw_content') {
      cleanupLines.push('清空原始内容和 AI 改写文本。')
      cleanupLines.push('移除本集角色/场景/道具关联和全部分镜。')
      cleanupLines.push('清空分镜上的当前图片、视频、配音、字幕和合成结果指针；已生成图片/视频历史记录保留。')
    } else if (stageType === 'script_rewrite') {
      cleanupLines.push('清空 AI 改写文本。')
      cleanupLines.push('移除本集角色/场景/道具关联和全部分镜。')
      cleanupLines.push('清空分镜上的当前图片、视频、配音、字幕和合成结果指针；已生成图片/视频历史记录保留。')
    } else if (stageType === 'extract_assets') {
      cleanupLines.push('移除本集已提取的角色/场景/道具关联。')
      cleanupLines.push('删除全部分镜，并清空分镜上的当前图片、视频、配音、字幕和合成结果指针；已生成图片/视频历史记录保留。')
    } else if (stageType === 'voice_assignment') {
      cleanupLines.push('清空本集角色的音色、音色供应商和音色样本。')
      cleanupLines.push('删除全部分镜，并清空分镜上的当前图片、视频、配音、字幕和合成结果指针；已生成图片/视频历史记录保留。')
    } else if (stageType === 'storyboard') {
      cleanupLines.push('删除全部分镜，并清空分镜上的当前图片、视频、配音、字幕和合成结果指针；已生成图片/视频历史记录保留。')
    } else if (stageType === 'dubbing') {
      cleanupLines.push('清空所有镜头的配音音频、字幕和配音字幕合成视频。')
      cleanupLines.push('归档整集拼接记录，并清空当前整集成片地址。')
    } else if (stageType === 'shot_frames') {
      cleanupLines.push('清空所有镜头的故事板图、拼图、参考图、视频和配音字幕合成视频。')
      cleanupLines.push('同时清空配音音频、字幕、当前整集成片地址，并归档整集拼接记录。')
      cleanupLines.push('已生成图片/视频历史记录保留，可继续在历史里回选。')
    } else if (stageType === 'video_generation') {
      cleanupLines.push('清空所有镜头的视频和配音字幕合成视频。')
      cleanupLines.push('归档整集拼接记录，并清空当前整集成片地址；已生成视频历史记录保留。')
    } else if (stageType === 'compose') {
      cleanupLines.push('清空所有镜头的配音字幕合成视频，并把镜头状态重置为待处理。')
      cleanupLines.push('归档整集拼接记录，并清空当前整集成片地址。')
    } else if (stageType === 'merge') {
      cleanupLines.push('归档整集拼接记录，并清空当前整集成片地址。')
    } else {
      cleanupLines.push('清理当前阶段对应产物。')
    }
    cleanupLines.push('当前阶段及后续阶段的执行状态会重置为待处理。')
    appendCurrentCounts(stageType, currentLines)

    const lines = [
      `将重置阶段：${summarizeResetStages(stageType)}。`,
      '影响范围：本集所有分镜版本都会一起处理，不只当前页面选择的版本。',
      '实际会清理：',
      ...cleanupLines.map(line => `· ${line}`),
      currentLines.length ? '当前页面检测到的内容（实际影响可能更多）：' : '当前页面没有检测到已生成产物，但本集其他分镜版本和阶段状态仍可能受影响。',
      ...currentLines.map(line => `· ${line}`),
    ]
    return lines.join('\n')
  }

  function isPendingCompose(id: number) {
    return pendingComposeIds.value.includes(id)
  }

  function composeFailMessage(id: number) {
    return failedComposeMessages.value[id] || ''
  }

  function canComposeShot(sb: StoryboardLike) {
    return !!(sb?.video_url || sb?.videoUrl) && !isPendingCompose(sb.id)
  }

  function syncEpisodeVideoOutputSettings(target?: EpisodeLike | null) {
    const aspectRatios = videoAspectRatioOptions.value.map(item => item.value)
    const resolutions = videoResolutionOptions.value.map(item => item.value)
    const targetAspectRatio = String(target?.video_aspect_ratio || target?.videoAspectRatio || '9:16')
    const targetResolution = String(target?.video_resolution || target?.videoResolution || '720p')
    videoAspectRatio.value = aspectRatios.includes(targetAspectRatio)
      ? targetAspectRatio
      : (aspectRatios[0] || '9:16')
    videoResolution.value = resolutions.includes(targetResolution)
      ? targetResolution
      : (resolutions[0] || '720p')
    if (!segmentVideoConfigOverrideId.value) {
      const segmentAspectRatios = segmentVideoAspectRatioOptions.value.map(item => item.value)
      const segmentResolutions = segmentVideoResolutionOptions.value.map(item => item.value)
      segmentVideoAspectRatio.value = segmentAspectRatios.includes(videoAspectRatio.value)
        ? videoAspectRatio.value
        : (segmentAspectRatios[0] || segmentVideoAspectRatio.value)
      segmentVideoResolution.value = segmentResolutions.includes(videoResolution.value)
        ? videoResolution.value
        : (segmentResolutions[0] || segmentVideoResolution.value)
    }
    if (!shotVideoConfigOverrideId.value) {
      const shotAspectRatios = shotVideoAspectRatioOptions.value.map(item => item.value)
      const shotResolutions = shotVideoResolutionOptions.value.map(item => item.value)
      shotVideoAspectRatio.value = shotAspectRatios.includes(videoAspectRatio.value)
        ? videoAspectRatio.value
        : (shotAspectRatios[0] || shotVideoAspectRatio.value)
      shotVideoResolution.value = shotResolutions.includes(videoResolution.value)
        ? videoResolution.value
        : (shotResolutions[0] || shotVideoResolution.value)
    }
  }

  async function updateEpisodeVideoOutput(field: 'video_aspect_ratio' | 'video_resolution', value: string | number) {
    const nextValue = String(value)
    if (
      field === 'video_aspect_ratio'
      && !videoAspectRatioOptions.value.some(item => item.value === nextValue)
    ) {
      toast.error(`当前视频模型不支持 ${nextValue} 画幅`)
      return
    }
    if (
      field === 'video_resolution'
      && !videoResolutionOptions.value.some(item => item.value === nextValue)
    ) {
      toast.error(`当前视频模型不支持 ${nextValue} 分辨率`)
      return
    }
    const prev = {
      video_aspect_ratio: videoAspectRatio.value,
      video_resolution: videoResolution.value,
    }

    if (field === 'video_aspect_ratio') videoAspectRatio.value = nextValue
    if (field === 'video_resolution') videoResolution.value = nextValue

    try {
      await episodeAPI.update(epId.value, { [field]: nextValue })
      if (episode.value) {
        if (field === 'video_aspect_ratio') {
          episode.value.video_aspect_ratio = String(nextValue)
          episode.value.videoAspectRatio = String(nextValue)
        } else {
          episode.value.video_resolution = String(nextValue)
          episode.value.videoResolution = String(nextValue)
        }
      }
    } catch (error: any) {
      videoAspectRatio.value = prev.video_aspect_ratio
      videoResolution.value = prev.video_resolution
      toast.error(error?.message || '输出设置保存失败')
    }
  }

  async function loadShotFrameFailures(storyboardIds: number[] = [], runToken?: number) {
    if (isRefreshStale(runToken)) return
    if (!storyboardIds.length) {
      pendingShotFrameKeys.value = []
      failedShotFrameMessages.value = {}
      return
    }
    try {
      const rows = await imageAPI.list({ drama_id: dramaId }) as ImageGenerationLike[] | null
      if (isRefreshStale(runToken)) return
      const list = Array.isArray(rows) ? rows : []
      const targetIds = new Set(storyboardIds)
      const next: Record<number, string> = {}
      const nextPendingKeys: string[] = []
      const latestRows = new Map<number, ImageGenerationLike>()
      const orderedRows = [...list].sort((a, b) => Number(b?.id || 0) - Number(a?.id || 0))
      const nextImageStates: ImageGenerationStateMap = {}
      const keysToClear = storyboardIds.map(id => imageHistoryKey('storyboard', id))
      const groupedRows = new Map<number, ImageGenerationLike[]>()
      for (const row of orderedRows) {
        const storyboardId = Number(row.storyboard_id || row.storyboardId || 0)
        if (!isStoryboardImageFrameGeneration(row)) continue
        if (!targetIds.has(storyboardId) || latestRows.has(storyboardId)) continue
        latestRows.set(storyboardId, row)
      }
      for (const row of orderedRows) {
        const storyboardId = Number(row.storyboard_id || row.storyboardId || 0)
        if (!targetIds.has(storyboardId)) continue
        if (!isStoryboardImageFrameGeneration(row)) continue
        const existing = groupedRows.get(storyboardId) || []
        existing.push(row)
        groupedRows.set(storyboardId, existing)
      }
      for (const [storyboardId, history] of groupedRows.entries()) {
        nextImageStates[imageHistoryKey('storyboard', storyboardId)] = {
          latest: history[0] || null,
          history,
        }
      }
      const failedRows = list
        .filter(row => targetIds.has(Number(row.storyboard_id || row.storyboardId || 0)))
        .filter(row => isStoryboardImageFrameGeneration(row))
        .filter(row => isGenerationFailed(row?.status))
        .sort((a, b) => (a.id || 0) - (b.id || 0))

      for (const row of failedRows) {
        next[Number(row.storyboard_id || row.storyboardId || 0)] = generationFailureMessage(row, '故事板图生成失败')
      }

      for (const [storyboardId, row] of latestRows.entries()) {
        if (!isGenerationPending(row?.status)) continue
        const frameType = String(row?.frame_type || row?.frameType || '')
        nextPendingKeys.push(framePendingKey(storyboardId, frameType.startsWith('storyboard_') ? 'storyboard' : (frameType || 'storyboard')))
      }

      for (const sb of sbs.value) {
        if (sb?.composed_image || sb?.composedImage) {
          delete next[sb.id]
        }
      }

      pendingShotFrameKeys.value = nextPendingKeys
      failedShotFrameMessages.value = next
      updateImageGenerationStates(nextImageStates, keysToClear)
    } catch {
      if (isRefreshStale(runToken)) return
      pendingShotFrameKeys.value = []
      failedShotFrameMessages.value = {}
      updateImageGenerationStates({}, storyboardIds.map(id => imageHistoryKey('storyboard', id)))
    }
  }

  async function loadAssetImageStatuses(runToken?: number) {
    if (isRefreshStale(runToken)) return
    try {
      const rows = await imageAPI.list({ drama_id: dramaId })
      if (isRefreshStale(runToken)) return
      const latestChars = new Map<number, WorkbenchRecord>()
      const latestScenes = new Map<number, WorkbenchRecord>()
      const latestProps = new Map<number, WorkbenchRecord>()
      const charIds = chars.value.map(item => item.id)
      const sceneIds = scenes.value.map(item => item.id)
      const propIds = propsList.value.map(item => item.id)
      const imageStatusCustomRefs = [
        ...customRefs.value,
        ...promptScopedCustomReferenceRows.value,
      ]
      const legacyPromptScopedRefs = promptScopedCustomReferenceRows.value
        .filter(item => String(item?.kind || item?.source_type || item?.sourceType || '') !== 'prompt_reference')
      const promptReferenceRows = promptScopedCustomReferenceRows.value
        .filter(item => String(item?.kind || item?.source_type || item?.sourceType || '') === 'prompt_reference')
      const customRefIds = [...customRefs.value, ...legacyPromptScopedRefs].map(item => item.id)
      const promptRefIds = promptReferenceRows.map(item => item.id)
      const targetCharIds = new Set(charIds)
      const targetSceneIds = new Set(sceneIds)
      const targetPropIds = new Set(propIds)
      const customRefsBySelectedGeneration = new Map(
        customRefs.value
          .map(item => [Number(item.image_gen_id || item.imageGenId || 0), item.id] as const)
          .filter(([generationId]) => !!generationId),
      )
      const promptRefsBySelectedGeneration = new Map(
        promptReferenceRows
          .map(item => [Number(item.image_gen_id || item.imageGenId || 0), item.id] as const)
          .filter(([generationId]) => !!generationId),
      )
      const groupedRows = new Map<string, ImageGenerationLike[]>()
      const nextImageStates: ImageGenerationStateMap = {}
      const keysToClear = [
        ...charIds.map(id => imageHistoryKey('character', id)),
        ...sceneIds.map(id => imageHistoryKey('scene', id)),
        ...propIds.map(id => imageHistoryKey('prop', id)),
        ...customRefIds.map(id => imageHistoryKey('custom_reference', id)),
        ...promptRefIds.map(id => imageHistoryKey('prompt_reference', id)),
      ]

      for (const row of [...(rows || [])].sort((a, b) => Number(b?.id || 0) - Number(a?.id || 0))) {
        const characterId = Number(row.character_id || row.characterId || 0)
        const sceneId = Number(row.scene_id || row.sceneId || 0)
        const propId = Number(row.prop_id || row.propId || 0)
        const frameType = String(row.frame_type || row.frameType || '')
        const customRefIdFromFrame = Number(frameType.match(/^custom_reference_asset:(\d+)$/)?.[1] || 0)
        const promptRefIdFromFrame = Number(frameType.match(/^prompt_reference:(\d+)$/)?.[1] || 0)
        const customRefId = customRefIds.includes(customRefIdFromFrame)
          ? customRefIdFromFrame
          : (customRefsBySelectedGeneration.get(Number(row.id || 0)) || 0)
        const promptRefId = promptRefIds.includes(promptRefIdFromFrame)
          ? promptRefIdFromFrame
          : (promptRefsBySelectedGeneration.get(Number(row.id || 0)) || 0)
        if (characterId && targetCharIds.has(characterId) && !latestChars.has(characterId)) latestChars.set(characterId, row)
        if (sceneId && targetSceneIds.has(sceneId) && !latestScenes.has(sceneId)) latestScenes.set(sceneId, row)
        if (propId && targetPropIds.has(propId) && !latestProps.has(propId)) latestProps.set(propId, row)
        const key = characterId && targetCharIds.has(characterId)
          ? imageHistoryKey('character', characterId)
          : sceneId && targetSceneIds.has(sceneId)
            ? imageHistoryKey('scene', sceneId)
            : propId && targetPropIds.has(propId)
              ? imageHistoryKey('prop', propId)
              : customRefId
                ? imageHistoryKey('custom_reference', customRefId)
                : promptRefId
                  ? imageHistoryKey('prompt_reference', promptRefId)
                  : ''
        if (!key) continue
        const existing = groupedRows.get(key) || []
        existing.push(row)
        groupedRows.set(key, existing)
      }

      for (const [key, history] of groupedRows.entries()) {
        nextImageStates[key] = {
          latest: history[0] || null,
          history,
        }
      }

      pendingCharImageIds.value = [...latestChars.entries()]
        .filter(([, row]) => isGenerationPending(row?.status))
        .map(([id]) => Number(id))
      pendingSceneImageIds.value = [...latestScenes.entries()]
        .filter(([, row]) => isGenerationPending(row?.status))
        .map(([id]) => Number(id))
      pendingPropImageIds.value = [...latestProps.entries()]
        .filter(([, row]) => isGenerationPending(row?.status))
        .map(([id]) => Number(id))

      failedCharImageMessages.value = Object.fromEntries(
        [...latestChars.entries()]
          .filter(([, row]) => isGenerationFailed(row?.status))
          .map(([id, row]) => [Number(id), generationFailureMessage(row, '角色图生成失败')]),
      )
      failedSceneImageMessages.value = Object.fromEntries(
        [...latestScenes.entries()]
          .filter(([, row]) => isGenerationFailed(row?.status))
          .map(([id, row]) => [Number(id), generationFailureMessage(row, '场景图生成失败')]),
      )
      failedPropImageMessages.value = Object.fromEntries(
        [...latestProps.entries()]
          .filter(([, row]) => isGenerationFailed(row?.status))
          .map(([id, row]) => [Number(id), generationFailureMessage(row, '道具图生成失败')]),
      )

      updateImageGenerationStates(nextImageStates, keysToClear)
    } catch {
      if (isRefreshStale(runToken)) return
      pendingCharImageIds.value = []
      pendingSceneImageIds.value = []
      pendingPropImageIds.value = []
      failedCharImageMessages.value = {}
      failedSceneImageMessages.value = {}
      failedPropImageMessages.value = {}
      updateImageGenerationStates({}, [
        ...chars.value.map(item => imageHistoryKey('character', item.id)),
        ...scenes.value.map(item => imageHistoryKey('scene', item.id)),
        ...propsList.value.map(item => imageHistoryKey('prop', item.id)),
        ...customRefs.value.map(item => imageHistoryKey('custom_reference', item.id)),
        ...promptScopedCustomReferenceRows.value.map(item => imageHistoryKey('custom_reference', item.id)),
        ...promptScopedCustomReferenceRows.value.map(item => imageHistoryKey('prompt_reference', item.id)),
      ])
    }
  }

  async function loadVideoGenerationStatuses(storyboardIds: number[] = [], runToken?: number) {
    if (isRefreshStale(runToken)) return
    if (!storyboardIds.length) {
      pendingVideoIds.value = []
      failedVideoMessages.value = {}
      videoGenerationStates.value = {}
      videoReuseHints.value = {}
      return
    }
    try {
      const rows = await videoAPI.list({
        drama_id: dramaId,
        storyboard_version_id: currentStoryboardVersionId.value,
      })
      if (isRefreshStale(runToken)) return
      const targetIds = new Set(storyboardIds)
      const ordered = [...(rows || [])]
        .filter(row => targetIds.has(Number(row.storyboard_id || row.storyboardId || 0)))
        .sort((a, b) => (b.id || 0) - (a.id || 0))

      const groupedByStoryboard = new Map<number, VideoGenerationEntry[]>()
      for (const row of ordered) {
        const storyboardId = Number(row.storyboard_id || row.storyboardId || 0)
        if (!storyboardId) continue
        const existing = groupedByStoryboard.get(storyboardId) || []
        if (existing.length >= 8) continue
        existing.push(row)
        groupedByStoryboard.set(storyboardId, existing)
      }

      const pending: number[] = []
      const failed: Record<number, string> = {}
      const nextStates: VideoGenerationStateMap = {}
      const nextReuseHints: VideoReuseHintMap = { ...videoReuseHints.value }
      for (const sb of sbs.value) {
        const history = groupedByStoryboard.get(sb.id) || []
        const latest = history[0] || null
        nextStates[sb.id] = { latest, history }
        if (!latest) {
          delete nextReuseHints[sb.id]
          continue
        }
        if (isGenerationPending(latest.status)) {
          pending.push(sb.id)
        } else if (isGenerationFailed(latest.status)) {
          failed[sb.id] = generationFailureMessage(latest, '视频生成失败')
        }

        const reuseHint = nextReuseHints[sb.id]
        if (reuseHint && (getVideoTaskId(latest) !== reuseHint.generationId || !isGenerationPending(latest.status))) {
          delete nextReuseHints[sb.id]
        }
      }

      pendingVideoIds.value = pending
      failedVideoMessages.value = failed
      videoGenerationStates.value = nextStates
      videoReuseHints.value = nextReuseHints
    } catch {
      if (isRefreshStale(runToken)) return
      pendingVideoIds.value = []
      failedVideoMessages.value = {}
      videoGenerationStates.value = {}
    }
  }

  async function loadComposeStatuses(runToken?: number) {
    if (isRefreshStale(runToken)) return
    if (!epId.value || !currentStoryboardVersionId.value) {
      pendingComposeIds.value = []
      failedComposeMessages.value = {}
      return
    }
    try {
      const result = await composeAPI.status(epId.value, currentStoryboardVersionId.value)
      if (isRefreshStale(runToken)) return
      const items = Array.isArray(result?.items) ? result.items : []
      const nextPendingIds: number[] = []
      const nextFailedMessages: Record<number, string> = {}
      for (const item of items) {
        const id = Number(item?.id || 0) || 0
        if (!id) continue
        const status = String(item?.status || '').trim()
        if (status === 'compose_processing') {
          nextPendingIds.push(id)
        } else if (status === 'compose_failed') {
          nextFailedMessages[id] = generationFailureMessage(item, '配音字幕合成失败')
        }
      }
      pendingComposeIds.value = nextPendingIds
      failedComposeMessages.value = nextFailedMessages
    } catch {
      if (isRefreshStale(runToken)) return
      pendingComposeIds.value = []
      failedComposeMessages.value = {}
    }
  }

  async function refresh() {
    if (disposed) return
    const runToken = refreshRunToken.value + 1
    refreshRunToken.value = runToken
    try {
      const context = await dramaAPI.workbenchContext(dramaId, {
        episode_number: episodeNumber,
        sv: route.query.sv ? String(route.query.sv) : null,
      }) as { drama?: DramaLike; episode?: EpisodeLike | null; storyboard_versions?: StoryboardVersionLike[] }
      if (isRefreshStale(runToken)) return
      const nextDrama = (context.drama || {}) as DramaLike
      const nextEpisode = context.episode || null
      drama.value = {
        ...nextDrama,
        episodes: nextEpisode ? [nextEpisode] : [],
      }
      if (nextEpisode) {
        episode.value = nextEpisode
        syncEpisodeVideoOutputSettings(nextEpisode)
        if (!await loadForRefresh(runToken, () => characterAPI.list(dramaId), [], value => { projectChars.value = value })) return
        if (!await loadForRefresh(runToken, () => sceneAPI.list(dramaId), [], value => { projectScenes.value = value })) return
        if (!await loadForRefresh(runToken, () => propAPI.list(dramaId), [], value => { projectProps.value = value })) return
        if (!await loadForRefresh(
          runToken,
          () => customReferenceAPI.list({ drama_id: dramaId }),
          [],
          value => { projectCustomRefs.value = value },
        )) return
        if (!await loadForRefresh(
          runToken,
          () => customReferenceAPI.list({ drama_id: dramaId, episode_id: nextEpisode.id }),
          [],
          value => { customRefs.value = value },
        )) return
        if (!await loadForRefresh(runToken, () => episodeAPI.characters(nextEpisode.id), [], value => { chars.value = value })) return
        if (!await loadForRefresh(runToken, () => episodeAPI.scenes(nextEpisode.id), [], value => { scenes.value = value })) return
        if (!await loadForRefresh(runToken, () => episodeAPI.props(nextEpisode.id), [], value => { propsList.value = value })) return
        const nextStoryboardVersions: StoryboardVersionLike[] = Array.isArray(context.storyboard_versions)
          ? context.storyboard_versions
          : []
        if (isRefreshStale(runToken)) return
        storyboardVersions.value = nextStoryboardVersions
        const resolvedStoryboardVersion = resolveStoryboardVersionFromList(nextStoryboardVersions, route.query.sv)
        const requestedStoryboardVersion = Number(route.query.sv || 0)
        if (requestedStoryboardVersion
          && resolvedStoryboardVersion
          && requestedStoryboardVersion !== Number(resolvedStoryboardVersion.version_number || resolvedStoryboardVersion.versionNumber || 0)) {
          await router.replace({
            query: {
              ...route.query,
              sv: String(resolvedStoryboardVersion.version_number || resolvedStoryboardVersion.versionNumber),
            },
          })
          if (isRefreshStale(runToken)) return
        }
        const nextStoryboards = resolvedStoryboardVersion
          ? await episodeAPI.storyboards(nextEpisode.id, resolvedStoryboardVersion.id)
          : []
        if (isRefreshStale(runToken)) return
        sbs.value = nextStoryboards
        if (shouldLoadStoryboardScopedPromptReferences.value) {
          const nextPromptScopedCustomRefs = await loadPromptScopedCustomReferences(
            runToken,
            dramaId,
            nextStoryboards,
            promptScopedCustomReferenceRows.value.map(item => Number(item?.custom_repair_shot_id || item?.customRepairShotId || 0)),
          )
          if (isRefreshStale(runToken)) return
          promptScopedCustomReferenceRows.value = nextPromptScopedCustomRefs
        } else {
          promptScopedCustomReferenceRows.value = promptScopedCustomReferenceRows.value.filter(item => !Number(item?.storyboard_id || item?.storyboardId || 0))
        }
        try {
          const nextGovernanceSnapshot = await episodeAPI.stageRuns(nextEpisode.id, resolvedStoryboardVersion?.id || null)
          if (isRefreshStale(runToken)) return
          governanceSnapshot.value = nextGovernanceSnapshot
        } catch {
          if (isRefreshStale(runToken)) return
          governanceSnapshot.value = episode.value?.governance || null
        }
        if (isRefreshStale(runToken)) return
        if (!sbs.value.length) {
          selectedSb.value = null
        } else if (!selectedSb.value || !sbs.value.some(item => item.id === selectedSb.value?.id)) {
          selectedSb.value = sbs.value[0]
        } else {
          selectedSb.value = sbs.value.find(item => item.id === selectedSb.value?.id) || sbs.value[0]
        }

        await loadAssetImageStatuses(runToken)
        if (isRefreshStale(runToken)) return
        await loadShotFrameFailures(sbs.value.map(item => item.id), runToken)
        if (isRefreshStale(runToken)) return
        await loadVideoGenerationStatuses(sbs.value.map(item => item.id), runToken)
        if (isRefreshStale(runToken)) return
        await loadComposeStatuses(runToken)
        if (isRefreshStale(runToken)) return
        await loadLatestGridImage()
        if (isRefreshStale(runToken)) return
      }
    } catch (error: any) {
      if (isRefreshStale(runToken)) return
      if (route.query.sv && isInvalidStoryboardVersionError(error)) {
        await clearInvalidStoryboardVersionQuery()
        if (!isRefreshStale(runToken)) await refresh()
        return
      }
      governanceSnapshot.value = null
      toast.error(error?.message || '刷新工作台失败')
    }

    if (isRefreshStale(runToken)) return
    try {
      const nextMergeData = currentStoryboardVersionId.value
        ? await mergeAPI.status(epId.value, currentStoryboardVersionId.value)
        : null
      if (isRefreshStale(runToken)) return
      mergeData.value = nextMergeData
    } catch {
      if (isRefreshStale(runToken)) return
      mergeData.value = null
    }
    if (isRefreshStale(runToken)) return
    clearAutoRefreshTimer()
    const hasProcessingStage = Array.isArray(governance.value?.stages) && governance.value.stages.some((item: WorkbenchRecord) => item.status === 'processing')
    const queueBusy = ['waiting', 'running'].includes(String(governance.value?.queue?.status || '').trim())
    const hasPendingImageHistory = Object.values(imageGenerationStates.value)
      .some(state => isGenerationPending(state?.latest?.status))
    const mergePending = isGenerationPending(mergeData.value?.status)
    const hasPendingWork = pendingCharImageIds.value.length || pendingSceneImageIds.value.length || pendingPropImageIds.value.length
      || pendingShotFrameKeys.value.length || pendingVideoIds.value.length || pendingComposeIds.value.length
      || hasPendingImageHistory || mergePending || hasProcessingStage || queueBusy
    if (hasPendingWork && typeof window !== 'undefined' && !disposed) {
      autoRefreshTimer = window.setTimeout(() => { void refresh() }, 4000)
    }
  }

  async function retryEpisodePipeline() {
    const stageType = governanceCurrentStageKey.value
    const stageLabel = governanceCurrentStageLabel.value || stageType || '当前'
    const confirmed = await dialogConfirm({
      title: '重试当前阶段？',
      message: `将重新开始「${stageLabel}」阶段。`,
      detail: '这会重置该阶段的失败信息，并把任务重新放回队列执行。',
      confirmLabel: '确认重试',
      cancelLabel: '先不重试',
      destructive: true,
    })
    if (!confirmed) return

    try {
      await episodeAPI.retryPipeline(epId.value)
      toast.success('已重试当前阶段')
      await refresh()
    } catch (error: any) {
      toast.error(error?.message || '重试失败')
    }
  }

  async function rollbackCurrentStage() {
    const stageType = governanceCurrentStageKey.value
    if (!stageType) {
      toast.warning('当前没有可回滚阶段')
      return
    }
    const rollbackDetail = [
      buildRollbackImpactDetail(stageType),
      canReleaseEpisodeQueue.value ? '队列提示：将先取消正在排队/运行的任务，再执行回滚。' : '',
    ].filter(Boolean).join('\n\n')
    const confirmed = await dialogConfirm({
      title: '回滚当前阶段？',
      message: `确定回滚到「${governanceCurrentStageLabel.value || stageType}」吗？`,
      detail: rollbackDetail,
      confirmLabel: '确认回滚',
      cancelLabel: '先不回滚',
      destructive: true,
    })
    if (!confirmed) return
    try {
      await episodeAPI.rollbackStage(epId.value, stageType)
      toast.success('已回滚当前阶段')
      selectedSb.value = null
      await refresh()
    } catch (error: any) {
      toast.error(error?.message || '回滚失败')
    }
  }

  async function releaseEpisodeQueue() {
    const confirmed = await dialogConfirm({
      title: '释放当前队列？',
      message: '当前剧集会从排队或执行状态中释放。',
      detail: '适合处理卡住的任务；如果任务仍在外部平台运行，本地只会停止继续等待它。',
      confirmLabel: '确认释放',
      cancelLabel: '先不释放',
      destructive: true,
    })
    if (!confirmed) return
    try {
      await episodeAPI.forceReleaseQueue(epId.value, 'Released from episode workbench')
      toast.success('已释放当前队列')
      await refresh()
    } catch (error: any) {
      toast.error(error?.message || '释放失败')
    }
  }

  async function resumeEpisodePipeline() {
    const stageType = governanceCurrentStageKey.value
    const stageLabel = governanceCurrentStageLabel.value || stageType || '当前'
    const confirmed = await dialogConfirm({
      title: '恢复当前剧集？',
      message: `将从「${stageLabel}」阶段继续制作。`,
      detail: '恢复后会重新进入制作队列，后续步骤可能调用外部 AI 服务并消耗 API 额度，请确认不是误点。',
      confirmLabel: '确认恢复',
      cancelLabel: '先不恢复',
      destructive: true,
    })
    if (!confirmed) return

    try {
      await episodeAPI.resume(epId.value)
      toast.success('已恢复当前剧集')
      await refresh()
    } catch (error: any) {
      toast.error(error?.message || '恢复失败')
    }
  }

  async function switchStoryboardVersion(versionNumber: number | null) {
    if (!versionNumber || versionNumber === currentStoryboardVersionNumber.value) return
    cancelPolling?.()
    selectedSb.value = null
    mergeData.value = null
    clearAutoRefreshTimer()
    await router.replace({
      query: {
        ...route.query,
        sv: String(versionNumber),
      },
    })
    await refresh()
  }

  function ensureUsableTextConfig() {
    if (usableTextConfigs.value.length) return true
    toast.error('请先在设置里补全可用的文本 AI 配置（Base URL / API Key / Model）')
    void navigateTo('/settings')
    return false
  }

  async function loadConfigs() {
    try {
      const [textCfgs, imgCfgs, vidCfgs, audCfgs] = await Promise.all([
        aiConfigAPI.list('text'),
        aiConfigAPI.list('image'),
        aiConfigAPI.list('video'),
        aiConfigAPI.list('audio'),
      ])
      textConfigs.value = textCfgs || []
      imageConfigs.value = imgCfgs || []
      videoConfigs.value = vidCfgs || []
      audioConfigs.value = audCfgs || []
    } catch (error) {
      console.error('Failed to load AI configs', error)
    }
  }

  function inferVoiceGender(name: string, desc: string[] = []) {
    const text = `${name} ${Array.isArray(desc) ? desc.join(' ') : ''}`
    if (/[男|青年|大爷|学长|boy|man|male]/i.test(text)) return '男声'
    if (/[女|少女|御姐|奶奶|girl|woman|female]/i.test(text)) return '女声'
    return '中性'
  }

  function mapVoiceProfile(voice: WorkbenchRecord): VoiceProfile {
    const desc = Array.isArray(voice.description) ? voice.description as string[] : []
    return {
      id: String(voice.voice_id || ''),
      label: String(voice.voice_name || voice.voice_id || ''),
      gender: inferVoiceGender(String(voice.voice_name || voice.voice_id || ''), desc),
      traits: desc.length ? desc.slice(0, 2).join('、') : `${voice.language || '多语言'}音色`,
      suitable: desc.length > 2 ? desc.slice(2).join('、') : `${voice.language || '通用'}角色`,
    }
  }

  async function loadVoices() {
    try {
      const provider = lockedAudioProvider.value
      if (!provider) {
        voiceProfiles.value = []
        return
      }
      const rows = await voicesAPI.list(provider)
      voiceProfiles.value = rows?.length ? rows.map(mapVoiceProfile) : []
    } catch (error) {
      console.error('Failed to load voices', error)
      voiceProfiles.value = []
    }
  }

  function toCamel(field: string) {
    return field.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase())
  }

  return {
    textConfigs,
    imageConfigs,
    videoConfigs,
    audioConfigs,
    voiceProfiles,
    storyboardLayout,
    imageAspectRatio,
    imageResolution,
    imageQuality,
    imageConfigOverrideId,
    videoAspectRatio,
    videoResolution,
    extractTextConfigOverrideId,
    storyboardTextConfigOverrideId,
    segmentTextConfigOverrideId,
    shotTextConfigOverrideId,
    segmentVideoConfigOverrideId,
    shotVideoConfigOverrideId,
    segmentVideoAspectRatio,
    segmentVideoResolution,
    shotVideoAspectRatio,
    shotVideoResolution,
    includeStoryboardReference,
    pendingCharImageIds,
    pendingSceneImageIds,
    pendingPropImageIds,
    failedCharImageMessages,
    failedSceneImageMessages,
    failedPropImageMessages,
    pendingShotFrameKeys,
    pendingVideoIds,
    pendingComposeIds,
    failedShotFrameMessages,
    failedVideoMessages,
    failedComposeMessages,
    videoGenerationStates,
    videoReuseHints,
    refreshRunToken,
    epId,
    charsVoiced,
    voiceSampleCount,
    composedCount,
    mergeUrl,
    propImgCount,
    governance,
    usableTextConfigs,
    usableImageConfigs,
    usableVideoConfigs,
    usableAudioConfigs,
    voiceSelectOptions,
    videoConfigSelectOptions,
    textConfigOptions,
    videoConfigOptions,
    storyboardLayoutOptions,
    imageAspectRatioOptions,
    imageQualityOptions,
    videoAspectRatioOptions,
    videoResolutionOptions,
    segmentVideoAspectRatioOptions,
    segmentVideoResolutionOptions,
    shotVideoAspectRatioOptions,
    shotVideoResolutionOptions,
    storyboardDurationMin,
    storyboardDurationMax,
    videoDurationMin,
    videoDurationMax,
    segmentVideoDurationMin,
    segmentVideoDurationMax,
    shotVideoDurationMin,
    shotVideoDurationMax,
    segmentVideoMaxReferenceImages,
    shotVideoMaxReferenceImages,
    shotDurationMin,
    shotDurationMax,
    currentStoryboardVersion,
    currentStoryboardVersionId,
    currentStoryboardVersionNumber,
    latestStoryboardVersionNumber,
    currentStoryboardVersionSourceId,
    currentStoryboardVersionLabel,
    currentStoryboardVersionLocked,
    currentStoryboardVersionLockedAt,
    shouldUseStoryboardRebreakFlow,
    governanceQueueLabel,
    governanceCurrentStageKey,
    governanceCurrentStageLabel,
    isHistoricalGovernanceView,
    canRetryEpisodePipeline,
    canReleaseEpisodeQueue,
    canRollbackCurrentStage,
    canResumeEpisodePipeline,
    hasAdvancedEpisodeActions,
    queuePillClass,
    failedGovernanceStage,
    pendingGenerationSummary,
    failedGenerationSummary,
    workbenchStateNotice,
    storyboardStageRun,
    storyboardStageVersionId,
    isStoryboardStageForCurrentVersion,
    currentStoryboardFailureMessage,
    lockedImageConfigId,
    lockedVideoConfigId,
    lockedAudioConfigId,
    lockedAudioProvider,
    lockedVideoProtocol,
    lockedVideoCapabilities,
    activeImageConfigId,
    activeExtractTextConfigId,
    activeStoryboardTextConfigId,
    activeSegmentTextConfigId,
    activeShotTextConfigId,
    activeSegmentVideoConfigId,
    activeShotVideoConfigId,
    activeSegmentVideoConfig,
    activeShotVideoConfig,
    segmentVideoProtocol,
    shotVideoProtocol,
    segmentVideoCapabilities,
    shotVideoCapabilities,
    imageConfigOptions,
    lockedVideoConfigLabel,
    lockedAudioConfigLabel,
    imageResolutionOptions,
    imageQualityForRequest,
    imageSize,
    isStoryboardBreaking,
    configLabel,
    framePendingKey,
    imageTaskHistory,
    getImageTaskId,
    getImageTaskStatus,
    getImageTaskCreatedAt,
    getImageTaskLabel,
    getImageTaskUrl,
    hasImageTaskLocalFile,
    isPendingCharImage,
    isPendingSceneImage,
    isPendingPropImage,
    assetImageFailureMessage,
    assetImageState,
    assetImageBadgeClass,
    assetImageStatusText,
    assetImageStatusDetail,
    isPendingShotFrame,
    shotFrameFailMessage,
    isPendingVideo,
    videoFailMessage,
    videoTaskState,
    videoTaskLatest,
    videoTaskHistory,
    getVideoTaskId,
    getVideoTaskStatus,
    getVideoTaskError,
    getVideoTaskCreatedAt,
    hasVideoTaskLocalFile,
    formatVideoTaskTime,
    videoTaskStatusText,
    videoTaskStatusClass,
    isPendingCompose,
    composeFailMessage,
    canComposeShot,
    updateEpisodeVideoOutput,
    loadShotFrameFailures,
    loadAssetImageStatuses,
    loadVideoGenerationStatuses,
    refresh,
    retryEpisodePipeline,
    rollbackCurrentStage,
    releaseEpisodeQueue,
    resumeEpisodePipeline,
    switchStoryboardVersion,
    ensureUsableTextConfig,
    loadConfigs,
    loadVoices,
  }
}
