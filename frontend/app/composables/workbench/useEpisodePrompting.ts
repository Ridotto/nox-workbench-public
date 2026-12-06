import { computed, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { toast } from 'vue-sonner'
import {
  characterAPI,
  imageAPI,
  promptReferenceAPI,
  promptTemplatesAPI,
  propAPI,
  sceneAPI,
  storyboardAPI,
  videoAPI,
  videoPromptCompileAPI,
} from '~/composables/useApi'
import { usePolling } from '~/composables/usePolling'
import type { PollingController } from '~/composables/usePolling'
import type {
  PromptEditorKind,
  PromptEditorState,
  PromptReferenceAsset,
  PromptReferenceState,
  VideoGenerationStateMap,
  VideoReuseHintMap,
  WorkbenchEntity,
  WorkbenchRecord,
} from './types'
import {
  buildPromptReferenceModel,
  applyBackendPromptReferenceValidation,
  extractPromptReferences as extractSharedPromptReferences,
  refreshPromptAssetLinks as refreshSharedPromptAssetLinks,
  replaceLooseReferenceTokens as replaceSharedLooseReferenceTokens,
} from './promptReferences'
import {
  generationFailureMessage,
  isGenerationCompleted,
  isGenerationFailed,
  isGenerationPending,
} from './generationStatus'

interface CharacterLike extends WorkbenchEntity {
  name?: string
  role?: string
  appearance?: string
  description?: string
  personality?: string
  image_prompt?: string
  imagePrompt?: string
  image_url?: string
  imageUrl?: string
  selected_image_gen_id?: number
  selectedImageGenId?: number
  is_global?: boolean
  isGlobal?: boolean
}

interface SceneLike extends WorkbenchEntity {
  location?: string
  time?: string
  prompt?: string
  description?: string
  image_url?: string
  imageUrl?: string
  selected_image_gen_id?: number
  selectedImageGenId?: number
  is_global?: boolean
  isGlobal?: boolean
}

interface PropLike extends WorkbenchEntity {
  name?: string
  type?: string
  description?: string
  prompt?: string
  image_url?: string
  imageUrl?: string
  selected_image_gen_id?: number
  selectedImageGenId?: number
  is_global?: boolean
  isGlobal?: boolean
}

interface CustomReferenceLike extends WorkbenchEntity {
  name?: string
  description?: string
  url?: string
  local_path?: string
  localPath?: string
  image_gen_id?: number
  imageGenId?: number
  kind?: string
  source_type?: string
  sourceType?: string
  episode_id?: number | null
  episodeId?: number | null
  storyboard_id?: number | null
  storyboardId?: number | null
  custom_repair_shot_id?: number | null
  customRepairShotId?: number | null
}

interface StoryboardLike extends WorkbenchEntity {
  title?: string
  description?: string
  action?: string
  result?: string
  atmosphere?: string
  dialogue?: string
  duration?: number
  video_duration?: number
  videoDuration?: number
  image_prompt?: string
  imagePrompt?: string
  video_prompt?: string
  videoPrompt?: string
  scene_id?: number
  sceneId?: number
  character_ids?: number[]
  characterIds?: number[]
  prop_ids?: number[]
  propIds?: number[]
  reference_images?: string
  referenceImages?: string
  composed_image?: string
  composedImage?: string
  firstFrameImage?: string
  video_url?: string
  videoUrl?: string
  selected_image_gen_id?: number
  selectedImageGenId?: number
  selected_video_gen_id?: number
  selectedVideoGenId?: number
  repair_reference_mode?: string
  repairReferenceMode?: string
  repair_first_frame_url?: string
  repairFirstFrameUrl?: string
  repair_last_frame_url?: string
  repairLastFrameUrl?: string
  composed_video_url?: string
  composedVideoUrl?: string
  storyboard_number?: number
  storyboardNumber?: number
}

interface PromptTemplateLike extends WorkbenchRecord {
  template_type?: string
  content?: string
}

interface UseEpisodePromptingOptions {
  dramaId: number
  epId: ComputedRef<number>
  chars: Ref<CharacterLike[]>
  scenes: Ref<SceneLike[]>
  propsList: Ref<PropLike[]>
  sbs: Ref<StoryboardLike[]>
  projectChars: Ref<CharacterLike[]>
  projectScenes: Ref<SceneLike[]>
  projectProps: Ref<PropLike[]>
  projectCustomRefs: Ref<CustomReferenceLike[]>
  customRefs: Ref<CustomReferenceLike[]>
  promptScopedCustomRefs?: Ref<CustomReferenceLike[]>
  imageSize: ComputedRef<string>
  imageQualityForRequest: ComputedRef<string | undefined>
  activeImageConfigId: Ref<number | null> | ComputedRef<number | null>
  activeTextConfigId: Ref<number | null> | ComputedRef<number | null>
  activeVideoConfigId: Ref<number | null> | ComputedRef<number | null>
  lockedVideoProtocol: ComputedRef<string>
  videoMaxReferenceImages: ComputedRef<number>
  videoDurationMin: ComputedRef<number>
  videoDurationMax: ComputedRef<number>
  includeStoryboardReference: Ref<boolean>
  storyboardLayout: Ref<string>
  videoAspectRatio: Ref<string>
  videoResolution: Ref<string>
  pendingCharImageIds: Ref<number[]>
  pendingSceneImageIds: Ref<number[]>
  pendingPropImageIds: Ref<number[]>
  pendingShotFrameKeys: Ref<string[]>
  pendingVideoIds: Ref<number[]>
  failedVideoMessages: Ref<Record<number, string>>
  videoGenerationStates: Ref<VideoGenerationStateMap>
  videoReuseHints: Ref<VideoReuseHintMap>
  refresh: () => Promise<void>
  polling?: PollingController
  confirmExternalAiCall?: (label: string, detail?: string) => Promise<boolean>
}

const VIDEO_PROMPT_FINAL_MARKERS = [
  '镜头标题：',
  '画面描述：',
  '动作：',
  '对白：',
  '角色：',
  '道具：',
  '地点：',
  '时间：',
  '时长：',
]
const PROMPT_EDITOR_DRAFT_PREFIX = 'huobao:prompt-editor-draft:v1'
const PROMPT_EDITOR_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000
type VideoPromptCompileMode = 'from_scratch' | 'optimize'

export function useEpisodePrompting(options: UseEpisodePromptingOptions) {
  const { confirm: dialogConfirm, prompt: dialogPrompt } = useDialog()
  const { isPollingActive, poll, startPolling } = options.polling || usePolling()
  const {
    dramaId,
    epId,
    chars,
    scenes,
    propsList,
    sbs,
    projectChars,
    projectScenes,
    projectProps,
    projectCustomRefs,
    customRefs,
    promptScopedCustomRefs,
    imageSize,
    imageQualityForRequest,
    activeImageConfigId,
    activeTextConfigId,
    activeVideoConfigId,
    lockedVideoProtocol,
    videoMaxReferenceImages,
    videoDurationMin,
    videoDurationMax,
    includeStoryboardReference,
    storyboardLayout,
    videoAspectRatio,
    videoResolution,
    pendingCharImageIds,
    pendingSceneImageIds,
    pendingPropImageIds,
    pendingShotFrameKeys,
    pendingVideoIds,
    failedVideoMessages,
    videoGenerationStates,
    videoReuseHints,
    refresh,
    confirmExternalAiCall,
  } = options

  async function confirmAi(label: string, detail?: string) {
    return confirmExternalAiCall ? await confirmExternalAiCall(label, detail) : true
  }

  function clampShotDuration(value: unknown, fallback = 5) {
    const raw = Number(value ?? fallback)
    const parsed = Number.isFinite(raw) ? Math.round(raw) : fallback
    const min = Number(videoDurationMin.value || 1)
    const max = Number(videoDurationMax.value || 15)
    return Math.max(min, Math.min(parsed, max))
  }

  function storyboardVideoDuration(storyboard?: StoryboardLike | null) {
    return storyboard?.video_duration ?? storyboard?.videoDuration ?? storyboard?.duration
  }

  const promptTemplates = ref<PromptTemplateLike[]>([])
  const promptEditor = ref<PromptEditorState>({
    open: false,
    kind: '',
    title: '',
    prompt: '',
    originalPrompt: '',
    targetId: 0,
    confirmLabel: '重新生成',
    submitting: false,
    saving: false,
    compileStatus: 'idle',
    compileError: '',
    compiledAt: '',
    lastCompiledPrompt: '',
    compileTarget: null,
  })
  const promptEditorBackendReferenceModel = ref<any>(null)
  let promptEditorReferenceValidationTimer: ReturnType<typeof setTimeout> | null = null
  let promptEditorReferenceValidationSeq = 0

  const promptEditorDirty = computed(() => (
    promptEditor.value.open
    && !promptEditor.value.submitting
    && promptEditor.value.prompt !== promptEditor.value.originalPrompt
  ))

  function promptEditorDraftKey(kind = promptEditor.value.kind, targetId = promptEditor.value.targetId) {
    return `${PROMPT_EDITOR_DRAFT_PREFIX}:${dramaId}:${epId.value}:${kind}:${targetId}`
  }

  function readPromptEditorDraft(kind: PromptEditorKind, targetId: number, originalPrompt: string) {
    if (!kind || !targetId || typeof window === 'undefined') return ''
    const key = promptEditorDraftKey(kind, targetId)
    try {
      const raw = window.localStorage.getItem(key)
      if (!raw) return ''
      const draft = JSON.parse(raw)
      const updatedAt = Number(draft?.updatedAt || 0)
      if (!updatedAt || Date.now() - updatedAt > PROMPT_EDITOR_DRAFT_TTL_MS) {
        window.localStorage.removeItem(key)
        return ''
      }
      const savedOriginalPrompt = String(draft?.originalPrompt || '')
      const savedPrompt = String(draft?.prompt || '')
      if (savedOriginalPrompt !== originalPrompt || !savedPrompt || savedPrompt === originalPrompt) return ''
      return savedPrompt
    } catch {
      window.localStorage.removeItem(key)
      return ''
    }
  }

  function savePromptEditorDraft() {
    if (!promptEditorDirty.value || typeof window === 'undefined') return
    try {
      window.localStorage.setItem(promptEditorDraftKey(), JSON.stringify({
        prompt: promptEditor.value.prompt,
        originalPrompt: promptEditor.value.originalPrompt,
        updatedAt: Date.now(),
      }))
    } catch {}
  }

  function clearPromptEditorDraft(kind = promptEditor.value.kind, targetId = promptEditor.value.targetId) {
    if (!kind || !targetId || typeof window === 'undefined') return
    try {
      window.localStorage.removeItem(promptEditorDraftKey(kind, targetId))
    } catch {}
  }

  function clearPromptEditorBackendReferenceModel() {
    promptEditorBackendReferenceModel.value = null
    promptEditorReferenceValidationSeq += 1
    if (promptEditorReferenceValidationTimer) {
      clearTimeout(promptEditorReferenceValidationTimer)
      promptEditorReferenceValidationTimer = null
    }
  }

  watch(
    () => [
      promptEditor.value.open,
      promptEditor.value.kind,
      promptEditor.value.targetId,
      promptEditor.value.prompt,
      promptEditor.value.originalPrompt,
      promptEditor.value.submitting,
    ],
    () => {
      if (promptEditorDirty.value) savePromptEditorDraft()
    },
  )

  const promptEditorTarget = computed(() => {
    if (promptEditor.value.kind === 'video') {
      return sbs.value.find(item => item.id === promptEditor.value.targetId) || null
    }
    return null
  })

  function videoPromptReservedReferenceCount(sb: StoryboardLike | null) {
    if (!sb || lockedVideoProtocol.value !== 'volcengine' || !includeStoryboardReference.value) return 0
    return getStoryboardImage(sb) ? 1 : 0
  }

  function buildVideoPromptReferenceModel(sb: StoryboardLike, prompt: string) {
    const contextPool = buildStoryboardReferencePool(sb)
    return buildPromptReferenceModel({
      prompt,
      recognitionPool: mergeReferencePools(buildProjectReferencePool(), contextPool),
      contextPool,
      maxReferenceImages: videoMaxReferenceImages.value,
      reservedImageCount: videoPromptReservedReferenceCount(sb),
    })
  }

  function buildVideoPromptReferenceSnapshot(model: any, extras: any[] = []) {
    const sendableUrls = new Set(model?.sendableImageUrls || [])
    const rows: any[] = []
    const seen = new Set<string>()
    const push = (item: any) => {
      const imageUrl = compactRefText(item?.imageUrl || item?.image_url || item?.url || '')
      if (!imageUrl || seen.has(imageUrl)) return
      seen.add(imageUrl)
      rows.push({
        sourceType: item?.sourceType || item?.source_type || item?.kind || 'reference_image',
        kind: item?.kind || item?.sourceType || item?.source_type || 'reference_image',
        refName: compactRefText(item?.refName || item?.ref_name || item?.name || item?.label || item?.kind || `参考图${rows.length + 1}`),
        entityId: Number(item?.entityId || item?.entity_id || item?.id || 0) || null,
        imageUrl,
        versionLabel: compactRefText(item?.versionLabel || item?.version_label || ''),
      })
    }
    for (const asset of model?.cards || model?.sendableAssets || []) {
      const imageUrl = compactRefText(asset?.imageUrl || asset?.image_url || '')
      if (imageUrl && sendableUrls.has(imageUrl)) push(asset)
    }
    for (const extra of extras || []) push(extra)
    return rows
  }

  function buildBackendPromptReferenceModel(localModel: any, backendResult: any) {
    return applyBackendPromptReferenceValidation(localModel, backendResult)
  }

  const promptEditorReferenceModel = computed(() => (
    promptEditorTarget.value
      ? buildBackendPromptReferenceModel(
          buildVideoPromptReferenceModel(promptEditorTarget.value, promptEditor.value.prompt),
          promptEditorBackendReferenceModel.value,
        )
      : null
  ))

  const promptEditorReferenceState = computed<PromptReferenceState>(() => (
    promptEditorReferenceModel.value
      ? promptEditorReferenceModel.value.state
      : { matchedAssets: [], matched: [], unknown: [], ambiguous: [], pool: [] }
  ))

  const promptEditorReferenceCards = computed<PromptReferenceAsset[]>(() => (
    promptEditorReferenceModel.value?.cards || []
  ))

  const promptEditorReferencePreview = computed(() => (
    promptEditorReferenceModel.value?.highlightedPrompt || ''
  ))

  const promptEditorReferenceIssue = computed(() => promptEditorReferenceModel.value?.validationMessage || '')
  const promptEditorReferenceLimit = computed(() => videoMaxReferenceImages.value || 6)

  function schedulePromptEditorReferenceValidation() {
    if (promptEditorReferenceValidationTimer) {
      clearTimeout(promptEditorReferenceValidationTimer)
      promptEditorReferenceValidationTimer = null
    }
    const target = promptEditor.value.compileTarget
    const prompt = String(promptEditor.value.prompt || '').trim()
    if (!promptEditor.value.open || promptEditor.value.kind !== 'video' || !target || !prompt) {
      promptEditorBackendReferenceModel.value = null
      return
    }
    const seq = ++promptEditorReferenceValidationSeq
    promptEditorReferenceValidationTimer = setTimeout(async () => {
      try {
        const result = await validateVideoPromptReferences(target, prompt, {
          duration: target.type === 'storyboard'
            ? clampShotDuration(storyboardVideoDuration(promptEditorTarget.value), 5)
            : undefined,
        })
        if (seq === promptEditorReferenceValidationSeq) {
          promptEditorBackendReferenceModel.value = result
        }
      } catch (error: any) {
        if (seq === promptEditorReferenceValidationSeq) {
          promptEditorBackendReferenceModel.value = { error: error?.message || '引用校验失败，请重试' }
        }
      }
    }, 350)
  }

  watch(
    () => [
      promptEditor.value.open,
      promptEditor.value.kind,
      promptEditor.value.targetId,
      promptEditor.value.prompt,
      promptEditor.value.compileTarget?.type,
      promptEditor.value.compileTarget?.id,
    ],
    schedulePromptEditorReferenceValidation,
  )

  function getPromptTemplateContent(templateType: string) {
    return promptTemplates.value.find(item => item.template_type === templateType)?.content || ''
  }

  function renderPromptTemplate(template: string, values: Record<string, string>) {
    return String(template || '')
      .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => String(values?.[key] ?? '').trim())
      .replace(/[；\s]*；+/g, '；')
      .replace(/^；|；$/g, '')
      .trim()
  }

  function compactPromptText(value: string) {
    return String(value || '')
      .trim()
      .replace(/[；\s]*；+/g, '；')
      .replace(/^；|；$/g, '')
      .trim()
  }

  function looksLikeFinalVideoPrompt(value: string) {
    const text = compactPromptText(value)
    if (!text) return false
    if (text.includes('请输出适合')) return true
    return VIDEO_PROMPT_FINAL_MARKERS.reduce((count, marker) => count + (text.includes(marker) ? 1 : 0), 0) >= 3
  }

  function buildCharacterPrompt(char: CharacterLike) {
    const savedPrompt = String(char.image_prompt || char.imagePrompt || '').trim()
    if (savedPrompt) return savedPrompt
    const template = getPromptTemplateContent('character_image')
    if (template) {
      return renderPromptTemplate(template, {
        name: char.name || '',
        appearance: char.appearance || '',
        description: char.description || '',
        personality: char.personality || '',
        style: 'cinematic',
      })
    }
    return [
      `角色：${char.name || ''}`,
      char.appearance || '',
      char.description || '',
      char.personality || '',
      '风格：cinematic',
      '高质量角色立绘，正面，人物完整，consistent art style，no text，no watermark',
    ].filter(Boolean).join('；')
  }

  function buildScenePrompt(scene: SceneLike) {
    const template = getPromptTemplateContent('scene_image')
    if (template) {
      return renderPromptTemplate(template, {
        location: scene.location || '',
        time: scene.time || '',
        prompt: scene.prompt || '',
        style: 'cinematic',
      })
    }
    return [
      `场景：${scene.location || ''}`,
      scene.time ? `时间：${scene.time}` : '',
      scene.prompt || '',
      '风格：cinematic',
      '电影感场景，atmospheric lighting，high quality，consistent art style，no text，no watermark',
    ].filter(Boolean).join('；')
  }

  function buildPropPrompt(prop: PropLike) {
    const template = getPromptTemplateContent('prop_image')
    if (template) {
      return renderPromptTemplate(template, {
        name: prop.name || '',
        type: prop.type || '',
        appearance: prop.type || '',
        description: prop.description || (prop.prompt ? '' : '关键叙事道具'),
        prompt: prop.prompt || '',
        personality: '',
        style: 'product',
      })
    }
    return [
      `道具：${prop.name || ''}`,
      prop.type ? `类型：${prop.type}` : '',
      prop.description || (prop.prompt ? '' : '关键叙事道具'),
      prop.prompt || '',
      '风格：product',
      '高质量道具参考图，清晰主体，材质细节明确，product photography, consistent art style，no text，no watermark',
    ].filter(Boolean).join('；')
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

  function framePendingKey(id: number, frameType: string) {
    return `${id}:${frameType}`
  }

  function isPendingShotFrame(id: number, frameType: string) {
    return pendingShotFrameKeys.value.includes(framePendingKey(id, frameType))
  }

  function isPendingVideo(id: number) {
    return pendingVideoIds.value.includes(id)
  }

  function videoTaskState(id: number) {
    return videoGenerationStates.value[id] || null
  }

  function videoTaskLatest(id: number) {
    return videoTaskState(id)?.latest || null
  }

  function savedStoryboardVideoPrompt(sb: StoryboardLike | null) {
    return String(sb?.video_prompt || sb?.videoPrompt || '').trim()
  }

  function displayableStoryboardVideoPrompt(sb: StoryboardLike | null) {
    const prompt = savedStoryboardVideoPrompt(sb)
    const body = looksLikeLegacyVideoPrompt(prompt) ? normalizeLegacyVideoPrompt(prompt) : prompt
    return normalizeStoryboardVideoPromptReferences(sb, body)
  }

  function patchLocalStoryboard(storyboardId: number, patch: Partial<StoryboardLike>) {
    const index = sbs.value.findIndex(item => Number(item.id) === Number(storyboardId))
    if (index >= 0) sbs.value[index] = { ...sbs.value[index], ...patch }
  }

  async function persistStoryboardVideoPrompt(storyboardId: number, prompt: string) {
    const current = sbs.value.find(item => Number(item.id) === Number(storyboardId)) || null
    const cleanPrompt = normalizeStoryboardVideoPromptReferences(current, prompt)
    if (!storyboardId || !cleanPrompt) return
    if (savedStoryboardVideoPrompt(current) === cleanPrompt) return
    await storyboardAPI.update(storyboardId, {
      video_prompt: cleanPrompt,
      preserve_video_outputs: true,
    })
    patchLocalStoryboard(storyboardId, {
      video_prompt: cleanPrompt,
      videoPrompt: cleanPrompt,
    })
  }

  async function savePromptEditorVideoPrompt() {
    if (promptEditor.value.kind !== 'video') return true
    const target = sbs.value.find(item => item.id === promptEditor.value.targetId) || null
    const prompt = String(promptEditor.value.prompt || '').trim()
    if (!target || !prompt) {
      toast.warning('请先生成或填写视频 Prompt')
      return false
    }
    promptEditor.value.saving = true
    try {
      await persistStoryboardVideoPrompt(target.id, prompt)
      const savedPrompt = normalizeStoryboardVideoPromptReferences(
        sbs.value.find(item => item.id === target.id) || target,
        prompt,
      )
      promptEditor.value.prompt = savedPrompt
      promptEditor.value.originalPrompt = savedPrompt
      promptEditor.value.lastCompiledPrompt = savedPrompt
      clearPromptEditorDraft()
      toast.success('视频 Prompt 已保存')
      return true
    } catch (error: any) {
      toast.error(error?.message || '视频 Prompt 保存失败')
      return false
    } finally {
      promptEditor.value.saving = false
    }
  }

  function getVideoTaskId(task: WorkbenchRecord | null) {
    return Number(task?.id || 0) || 0
  }

  function getVideoTaskStatus(task: WorkbenchRecord | null) {
    return String(task?.status || '').trim()
  }

  function getVideoTaskError(task: WorkbenchRecord | null) {
    return String(task?.error_msg || task?.errorMsg || '').trim()
  }

  function watchAsyncResult(check: () => boolean, attempts = 24, delay = 2500) {
    startPolling(async () => {
      await refresh()
      if (!isPollingActive()) return true
      return check()
    }, { attempts, delay })
  }

  function isAssetImageProcessing(kind: 'character' | 'scene' | 'prop', id: number) {
    if (kind === 'character') return isPendingCharImage(id)
    if (kind === 'scene') return isPendingSceneImage(id)
    return isPendingPropImage(id)
  }

  function watchAssetImageResult(kind: 'character' | 'scene' | 'prop', id: number, attempts = 24) {
    watchAsyncResult(() => !isAssetImageProcessing(kind, id), attempts)
  }

  function watchAssetBatchImageResult(kind: 'character' | 'scene' | 'prop', ids: number[], attempts = 36) {
    watchAsyncResult(() => ids.every(id => !isAssetImageProcessing(kind, id)), attempts)
  }

  async function loadPromptTemplates() {
    try {
      promptTemplates.value = await promptTemplatesAPI.list(dramaId)
    } catch {
      promptTemplates.value = []
    }
  }

  function resetPromptEditorState() {
    promptEditor.value = {
      open: false,
      kind: '',
      title: '',
      prompt: '',
      originalPrompt: '',
      targetId: 0,
      confirmLabel: '重新生成',
      submitting: false,
      saving: false,
      compileStatus: 'idle',
      compileError: '',
      compiledAt: '',
      lastCompiledPrompt: '',
      compileTarget: null,
    }
  }

  async function closePromptEditor(options: { force?: boolean } = {}) {
    if (!options.force && promptEditor.value.kind === 'video' && promptEditorDirty.value) {
      const saved = await savePromptEditorVideoPrompt()
      if (!saved) return false
    } else if (!options.force && promptEditorDirty.value) {
      const confirmed = await dialogConfirm({
        title: '放弃这次 Prompt 修改？',
        message: '关闭后，当前编辑框里的改动会被丢弃。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        destructive: true,
      })
      if (!confirmed) return false
    }

    clearPromptEditorDraft()
    clearPromptEditorBackendReferenceModel()
    resetPromptEditorState()
    return true
  }

  function compactRefText(value: string) {
    return String(value || '').trim()
  }

  function sceneStorageLocation(scene?: SceneLike | null) {
    const location = compactRefText(scene?.location || '')
    const time = compactRefText(scene?.time || '')
    if (!location || !time) return location
    for (const suffix of [`（${time}）`, `(${time})`]) {
      if (location.endsWith(suffix) && location.length > suffix.length) {
        return compactRefText(location.slice(0, -suffix.length))
      }
    }
    return location
  }

  function getSceneReferenceName(scene?: SceneLike | null) {
    const location = sceneStorageLocation(scene)
    const time = compactRefText(scene?.time || '')
    if (!location) return ''
    return time ? `${location}（${time}）` : location
  }

  function getStoryboardCharacterIds(sb: StoryboardLike) {
    return sb?.character_ids || sb?.characterIds || []
  }

  function getStoryboardPropIds(sb: StoryboardLike) {
    return sb?.prop_ids || sb?.propIds || []
  }

  function getAssetImageGenerationId(asset?: WorkbenchRecord | null) {
    return Number(asset?.selected_image_gen_id || asset?.selectedImageGenId || asset?.image_gen_id || asset?.imageGenId || 0) || 0
  }

  function getAssetVersionLabel(asset?: WorkbenchRecord | null) {
    const imageGenId = getAssetImageGenerationId(asset)
    return imageGenId ? `版本 #${imageGenId}` : '当前图'
  }

  function getCustomReferenceImage(ref?: CustomReferenceLike | null) {
    return compactRefText(ref?.local_path || ref?.localPath || ref?.url || '')
  }

  function promptScopedCustomReferenceRows() {
    return promptScopedCustomRefs?.value || []
  }

  function mergeReferencePools(...pools: PromptReferenceAsset[][]) {
    const merged: PromptReferenceAsset[] = []
    const seen = new Set<string>()
    for (const pool of pools) {
      for (const asset of pool || []) {
        const key = `${asset.kind}:${asset.entityId}:${asset.refName}`
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(asset)
      }
    }
    return merged
  }

  function isStoryboardScopedCustomReference(ref: CustomReferenceLike, sb: StoryboardLike) {
    const refCustomRepairShotId = Number(ref?.custom_repair_shot_id || ref?.customRepairShotId || 0) || 0
    if (refCustomRepairShotId) return false
    const refSegmentId = Number(ref?.segment_id || ref?.segmentId || 0) || 0
    if (refSegmentId) return false
    const refStoryboardId = Number(ref?.storyboard_id || ref?.storyboardId || 0) || 0
    if (refStoryboardId) return refStoryboardId === Number(sb.id || 0)
    const refEpisodeId = Number(ref?.episode_id || ref?.episodeId || 0) || 0
    return !refEpisodeId || refEpisodeId === Number(epId.value || 0)
  }

  function buildStoryboardReferencePool(sb: StoryboardLike) {
    const pool: PromptReferenceAsset[] = []
    const seen = new Set<string>()
    const pushAsset = (
      kind: PromptReferenceAsset['kind'],
      refName: string,
      url: string,
      entityId: number,
      versionLabel = '当前图',
    ) => {
      const cleanName = compactRefText(refName)
      const cleanUrl = compactRefText(url)
      if (!cleanName || seen.has(cleanName)) return
      seen.add(cleanName)
      pool.push({
        kind,
        entityId,
        refName: cleanName,
        label: cleanName,
        imageUrl: cleanUrl,
        versionLabel,
      })
    }

    for (const charId of getStoryboardCharacterIds(sb)) {
      const char = chars.value.find(item => item.id === charId)
      pushAsset('character', char?.name || '', char?.image_url || char?.imageUrl || '', Number(char?.id || 0), getAssetVersionLabel(char))
    }
    const sceneId = sb?.scene_id || sb?.sceneId
    const scene = scenes.value.find(item => item.id === sceneId)
    pushAsset('scene', getSceneReferenceName(scene), scene?.image_url || scene?.imageUrl || '', Number(scene?.id || 0), getAssetVersionLabel(scene))
    for (const propId of getStoryboardPropIds(sb)) {
      const prop = propsList.value.find(item => item.id === propId)
      pushAsset('prop', prop?.name || '', prop?.image_url || prop?.imageUrl || '', Number(prop?.id || 0), getAssetVersionLabel(prop))
    }
    for (const ref of [...customRefs.value, ...promptScopedCustomReferenceRows()].filter(item => isStoryboardScopedCustomReference(item, sb))) {
      const kind = String(ref?.kind || ref?.source_type || ref?.sourceType || '') === 'prompt_reference' ? 'prompt_reference' : 'custom_reference'
      pushAsset(kind, ref?.name || '', getCustomReferenceImage(ref), Number(ref?.id || 0), getAssetVersionLabel(ref))
    }

    return pool
  }

  function buildProjectReferencePool() {
    const pool: PromptReferenceAsset[] = []
    const seen = new Set<string>()
    const pushAsset = (
      kind: PromptReferenceAsset['kind'],
      refName: string,
      url: string,
      entityId: number,
      versionLabel = '当前图',
    ) => {
      const cleanName = compactRefText(refName)
      const cleanUrl = compactRefText(url)
      if (!cleanName || seen.has(cleanName)) return
      seen.add(cleanName)
      pool.push({
        kind,
        entityId,
        refName: cleanName,
        label: cleanName,
        imageUrl: cleanUrl,
        versionLabel,
      })
    }

    for (const char of projectChars.value) {
      pushAsset('character', char?.name || '', char?.image_url || char?.imageUrl || '', Number(char?.id || 0), getAssetVersionLabel(char))
    }
    for (const scene of projectScenes.value) {
      pushAsset('scene', getSceneReferenceName(scene), scene?.image_url || scene?.imageUrl || '', Number(scene?.id || 0), getAssetVersionLabel(scene))
    }
    for (const prop of projectProps.value) {
      pushAsset('prop', prop?.name || '', prop?.image_url || prop?.imageUrl || '', Number(prop?.id || 0), getAssetVersionLabel(prop))
    }
    for (const ref of projectCustomRefs.value) {
      pushAsset('custom_reference', ref?.name || '', getCustomReferenceImage(ref), Number(ref?.id || 0), getAssetVersionLabel(ref))
    }
    return pool
  }

  function buildPromptReferenceState(_sb: StoryboardLike, prompt: string) {
    return buildVideoPromptReferenceModel(_sb, prompt).state
  }

  function buildPromptReferenceCards(sb: StoryboardLike, prompt: string) {
    return buildVideoPromptReferenceModel(sb, prompt).cards
  }

  function renderPromptReferencePreview(sb: StoryboardLike, prompt: string) {
    return buildVideoPromptReferenceModel(sb, prompt).highlightedPrompt
  }

  function looksLikeLegacyVideoPrompt(value: string) {
    return /<\/?(location|role|voice)>|<n>/i.test(String(value || ''))
  }

  function normalizeLegacyVideoPrompt(value: string) {
    return String(value || '')
      .replace(/<\s*(location|role|voice)\s*>([\s\S]*?)<\s*\/\s*\1\s*>/gi, (_, _tag, content) => `@${compactRefText(content)}`)
      .replace(/<\s*n\s*>/gi, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  function stripAutoReferenceBlock(prompt: string) {
    const lines = String(prompt || '').split('\n')
    let index = 0
    while (index < lines.length && /^(场景|角色|道具|参考)：/.test(lines[index].trim())) {
      index += 1
    }
    while (index < lines.length && !lines[index].trim()) index += 1
    return lines.slice(index).join('\n').trim()
  }

  function refreshVideoPromptAssetLinks(sb: StoryboardLike, currentPrompt: string) {
    const currentPool = buildStoryboardReferencePool(sb)
    return refreshSharedPromptAssetLinks(
      currentPrompt,
      currentPool,
      (bodyPrompt) => replaceSharedLooseReferenceTokens(
        looksLikeLegacyVideoPrompt(bodyPrompt) ? normalizeLegacyVideoPrompt(bodyPrompt) : bodyPrompt,
        currentPool,
      ),
    )
  }

  function normalizeStoryboardVideoPromptReferences(sb: StoryboardLike | null, prompt: string) {
    if (!sb) return String(prompt || '').trim()
    return replaceSharedLooseReferenceTokens(
      String(prompt || '').trim(),
      buildStoryboardReferencePool(sb),
      { prefixBareReferences: false },
    ).trim()
  }

  function getRefs(sb: StoryboardLike) {
    const raw = sb.reference_images || sb.referenceImages
    if (!raw) return []
    try {
      return JSON.parse(raw) as string[]
    } catch {
      return []
    }
  }

  function getStoryboardImage(sb: StoryboardLike | null) {
    return sb?.composed_image || sb?.composedImage || null
  }

  function getVideoUrl(sb: StoryboardLike | null) {
    return sb?.video_url || sb?.videoUrl || null
  }

  function getComposedVideoUrl(sb: StoryboardLike | null) {
    return sb?.composed_video_url || sb?.composedVideoUrl || null
  }

  function hasStoryboardImage(sb: StoryboardLike | null) {
    return !!getStoryboardImage(sb)
  }

  function hasVid(sb: StoryboardLike | null) {
    return !!getVideoUrl(sb)
  }

  function hasComposed(sb: StoryboardLike | null) {
    return !!getComposedVideoUrl(sb)
  }

  function getStoryboardVideoReferenceMode(sb: StoryboardLike | null) {
    const mode = String(sb?.repair_reference_mode || sb?.repairReferenceMode || '').trim()
    return mode === 'first_last' ? 'first_last' : 'all_in_one'
  }

  function getStoryboardVideoFrameUrl(sb: StoryboardLike | null, field: 'first' | 'last') {
    if (field === 'last') return compactRefText(sb?.repair_last_frame_url || sb?.repairLastFrameUrl || '')
    return compactRefText(sb?.repair_first_frame_url || sb?.repairFirstFrameUrl || '')
  }

  type VideoPromptCompileTarget = { type: 'storyboard' | 'segment' | 'custom_shot_repair'; id: number }

  function buildVideoCompileRequest(target: VideoPromptCompileTarget, extra: Record<string, any> = {}) {
    const base: Record<string, any> = {
      drama_id: dramaId,
      target_type: target.type,
      duration: extra.duration,
      reference_mode: extra.referenceMode ?? extra.reference_mode,
      mode: extra.mode ?? 'from_scratch',
      current_prompt: extra.currentPrompt ?? extra.current_prompt,
      text_config_id: extra.textConfigId ?? extra.text_config_id ?? activeTextConfigId.value ?? undefined,
    }
    if (target.type === 'storyboard') base.storyboard_id = target.id
    if (target.type === 'segment') base.segment_id = target.id
    if (target.type === 'custom_shot_repair') base.custom_repair_shot_id = target.id
    return base
  }

  async function validateVideoPromptReferences(target: VideoPromptCompileTarget, prompt: string, extra: Record<string, any> = {}) {
    return await promptReferenceAPI.validate({
      ...buildVideoCompileRequest(target, extra),
      prompt,
    })
  }

  async function submitVideoGeneration(opts: {
    target: VideoPromptCompileTarget
    prompt: string
    duration: number
    aspectRatio: string
    resolution: string
    referenceMode?: string
    imageUrl?: string
    firstFrameUrl?: string
    lastFrameUrl?: string
    referenceImageUrls?: string[]
    referenceSnapshot?: unknown
    configId?: number | null
    textConfigId?: number | null
  }) {
    const prompt = String(opts.prompt || '').trim()
    if (!prompt) throw new Error('视频 Prompt 不能为空')
    const body: Record<string, any> = {
      prompt,
      duration: opts.duration,
      aspect_ratio: opts.aspectRatio,
      resolution: opts.resolution,
      reference_mode: opts.referenceMode,
      image_url: opts.imageUrl,
      first_frame_url: opts.firstFrameUrl,
      last_frame_url: opts.lastFrameUrl,
      reference_image_urls: opts.referenceImageUrls,
      reference_snapshot: opts.referenceSnapshot,
      config_id: opts.configId ?? activeVideoConfigId.value ?? undefined,
      text_config_id: opts.textConfigId ?? activeTextConfigId.value ?? undefined,
      drama_id: dramaId,
    }
    if (opts.target.type === 'storyboard') body.storyboard_id = opts.target.id
    if (opts.target.type === 'segment') {
      body.segment_id = opts.target.id
      body.target_type = 'segment'
    }
    if (opts.target.type === 'custom_shot_repair') {
      body.custom_repair_shot_id = opts.target.id
      body.target_type = 'custom_shot_repair'
    }
    return videoAPI.generate(body)
  }

  function getPromptMatchedCustomReferenceImages(sb: StoryboardLike, prompt?: string | null) {
    const text = compactRefText(prompt || '')
    if (!text) return []
    const pool = buildStoryboardReferencePool(sb)
      .filter(asset => asset.kind === 'custom_reference' || asset.kind === 'prompt_reference')
      .map(asset => ({
        refName: compactRefText(asset.refName || ''),
        imageUrl: compactRefText(asset.imageUrl || ''),
      }))
      .filter(item => item.refName && item.imageUrl)
    if (!pool.length) return []
    const parsed = extractSharedPromptReferences(text, pool.map(item => item.refName))
    const matchedRefNames = new Set(parsed.matches.map(match => match.refName))
    return pool
      .filter(item => matchedRefNames.has(item.refName))
      .map(item => item.imageUrl)
  }

  function getShotReferenceImages(sb: StoryboardLike, prompt?: string | null) {
    const refs: string[] = []
    const pushRef = (value?: string | null) => {
      if (!value || refs.includes(value) || refs.length >= 6) return
      refs.push(value)
    }
    for (const refImage of getPromptMatchedCustomReferenceImages(sb, prompt)) {
      pushRef(refImage)
    }
    const sceneId = sb?.scene_id || sb?.sceneId
    const scene = scenes.value.find(item => item.id === sceneId)
    pushRef(scene?.image_url || scene?.imageUrl)
    for (const charId of getStoryboardCharacterIds(sb)) {
      const char = chars.value.find(item => item.id === charId)
      pushRef(char?.image_url || char?.imageUrl)
    }
    for (const propId of getStoryboardPropIds(sb)) {
      const prop = propsList.value.find(item => item.id === propId)
      pushRef(prop?.image_url || prop?.imageUrl)
    }
    for (const refImage of getRefs(sb)) {
      pushRef(refImage)
    }
    return refs.filter(Boolean).slice(0, 6)
  }

  function getStoryboardEditReferenceImages(sb: StoryboardLike, prompt?: string | null) {
    const currentStoryboardImage = getStoryboardImage(sb)
    return [currentStoryboardImage, ...getShotReferenceImages(sb, prompt)]
      .filter((item, index, list) => !!item && list.indexOf(item) === index)
      .slice(0, 6) as string[]
  }

  async function genCharImg(id: number) {
    if (!await confirmAi('生成角色图片')) return
    try {
      if (!isPendingCharImage(id)) pendingCharImageIds.value.push(id)
      await characterAPI.generateImage(id, epId.value, undefined, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
      toast.success('角色图片生成中')
      await refresh()
      watchAssetImageResult('character', id)
    } catch (error: any) {
      pendingCharImageIds.value = pendingCharImageIds.value.filter(item => item !== id)
      toast.error(error?.message || '角色图片生成失败')
    }
  }

  async function genCharImgWithPrompt(id: number, prompt: string) {
    if (!await confirmAi('按 Prompt 生成角色图片')) return
    try {
      if (!isPendingCharImage(id)) pendingCharImageIds.value.push(id)
      await characterAPI.generateImage(id, epId.value, prompt, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
      toast.success('角色图片生成中')
      await closePromptEditor({ force: true })
      await refresh()
      watchAssetImageResult('character', id)
    } catch (error: any) {
      pendingCharImageIds.value = pendingCharImageIds.value.filter(item => item !== id)
      toast.error(error?.message || '角色图片生成失败')
    }
  }

  async function batchCharImages() {
    const ids = chars.value.filter(item => !(item.image_url || item.imageUrl)).map(item => item.id)
    if (!ids.length) {
      toast.info('所有角色图片已生成')
      return
    }
    if (!await confirmAi('批量生成角色图片', `将提交 ${ids.length} 个角色图片生成任务。`)) return
    pendingCharImageIds.value = [...new Set([...pendingCharImageIds.value, ...ids])]
    characterAPI.batchImages(ids, epId.value, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value).then(async () => {
      toast.success('角色图片批量生成中')
      await refresh()
      watchAssetBatchImageResult('character', ids)
    }).catch((error: any) => {
      pendingCharImageIds.value = pendingCharImageIds.value.filter(item => !ids.includes(item))
      toast.error(error?.message || '角色图片批量生成失败')
    })
  }

  async function genSceneImg(id: number) {
    if (!await confirmAi('生成场景图片')) return
    try {
      if (!isPendingSceneImage(id)) pendingSceneImageIds.value.push(id)
      await sceneAPI.generateImage(id, epId.value, undefined, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
      toast.success('场景图片生成中')
      await refresh()
      watchAssetImageResult('scene', id)
    } catch (error: any) {
      pendingSceneImageIds.value = pendingSceneImageIds.value.filter(item => item !== id)
      toast.error(error?.message || '场景图片生成失败')
    }
  }

  async function genSceneImgWithPrompt(id: number, prompt: string) {
    if (!await confirmAi('按 Prompt 生成场景图片')) return
    try {
      if (!isPendingSceneImage(id)) pendingSceneImageIds.value.push(id)
      await sceneAPI.generateImage(id, epId.value, prompt, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
      toast.success('场景图片生成中')
      await closePromptEditor({ force: true })
      await refresh()
      watchAssetImageResult('scene', id)
    } catch (error: any) {
      pendingSceneImageIds.value = pendingSceneImageIds.value.filter(item => item !== id)
      toast.error(error?.message || '场景图片生成失败')
    }
  }

  async function batchSceneImages() {
    const ids = scenes.value.filter(item => !(item.image_url || item.imageUrl)).map(item => item.id)
    if (!ids.length) {
      toast.info('所有场景图片已生成')
      return
    }
    if (!await confirmAi('批量生成场景图片', `将提交 ${ids.length} 个场景图片生成任务。`)) return
    pendingSceneImageIds.value = [...new Set([...pendingSceneImageIds.value, ...ids])]
    sceneAPI.batchImages(ids, epId.value, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value).then(async () => {
      toast.success('场景图片批量生成中')
      await refresh()
      watchAssetBatchImageResult('scene', ids)
    }).catch((error: any) => {
      pendingSceneImageIds.value = pendingSceneImageIds.value.filter(item => !ids.includes(item))
      toast.error(error?.message || '场景图片批量生成失败')
    })
  }

  async function genPropImg(id: number) {
    if (!await confirmAi('生成道具图片')) return
    try {
      if (!isPendingPropImage(id)) pendingPropImageIds.value.push(id)
      await propAPI.generateImage(id, epId.value, undefined, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
      toast.success('道具图片生成中')
      await refresh()
      watchAssetImageResult('prop', id)
    } catch (error: any) {
      pendingPropImageIds.value = pendingPropImageIds.value.filter(item => item !== id)
      toast.error(error?.message || '道具图片生成失败')
    }
  }

  async function genPropImgWithPrompt(id: number, prompt: string) {
    if (!await confirmAi('按 Prompt 生成道具图片')) return
    try {
      if (!isPendingPropImage(id)) pendingPropImageIds.value.push(id)
      await propAPI.generateImage(id, epId.value, prompt, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
      toast.success('道具图片生成中')
      await closePromptEditor({ force: true })
      await refresh()
      watchAssetImageResult('prop', id)
    } catch (error: any) {
      pendingPropImageIds.value = pendingPropImageIds.value.filter(item => item !== id)
      toast.error(error?.message || '道具图片生成失败')
    }
  }

  async function batchPropImages() {
    const ids = propsList.value.filter(item => !(item.image_url || item.imageUrl)).map(item => item.id)
    if (!ids.length) {
      toast.info('所有道具图片已生成')
      return
    }
    if (!await confirmAi('批量生成道具图片', `将提交 ${ids.length} 个道具图片生成任务。`)) return
    pendingPropImageIds.value = [...new Set([...pendingPropImageIds.value, ...ids])]
    propAPI.batchImages(ids, epId.value, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value).then(async () => {
      toast.success('道具图片批量生成中')
      await refresh()
      watchAssetBatchImageResult('prop', ids)
    }).catch((error: any) => {
      pendingPropImageIds.value = pendingPropImageIds.value.filter(item => !ids.includes(item))
      toast.error(error?.message || '道具图片批量生成失败')
    })
  }

  async function genStoryboardImage(sb: StoryboardLike) {
    if (!await confirmAi('生成故事板图')) return
    const key = framePendingKey(sb.id, 'storyboard')
    try {
      if (!pendingShotFrameKeys.value.includes(key)) pendingShotFrameKeys.value.push(key)
      await imageAPI.generate({
        storyboard_id: sb.id,
        drama_id: dramaId,
        production_action: 'storyboard_image',
        size: imageSize.value,
        quality: imageQualityForRequest.value,
        config_id: activeImageConfigId.value,
        frame_type: `storyboard_${storyboardLayout.value}`,
      })
      toast.success('故事板图生成中')
      await refresh()
      watchAsyncResult(() => {
        const target = sbs.value.find(item => item.id === sb.id)
        const done = !!getStoryboardImage(target || null)
        if (done) pendingShotFrameKeys.value = pendingShotFrameKeys.value.filter(item => item !== key)
        return done
      })
    } catch (error: any) {
      pendingShotFrameKeys.value = pendingShotFrameKeys.value.filter(item => item !== key)
      toast.error(error?.message || '故事板图生成失败')
    }
  }

  async function editStoryboardImage(sb: StoryboardLike) {
    const currentImage = getStoryboardImage(sb)
    if (!currentImage) {
      toast.warning('请先生成故事板图')
      return
    }
    const instruction = await dialogPrompt({
      title: '微调故事板图',
      message: '写下你希望 AI 如何修改这张故事板图。',
      placeholder: '例如：保留人物姿势，但把背景改成雨夜街巷，整体更压抑。',
      confirmLabel: '开始重绘',
      cancelLabel: '取消',
    })
    if (!instruction?.trim()) return
    if (!await confirmAi('重绘故事板图')) return

    const key = framePendingKey(sb.id, 'storyboard')
    try {
      const prompt = String(instruction || '').trim()
      if (!pendingShotFrameKeys.value.includes(key)) pendingShotFrameKeys.value.push(key)
      await imageAPI.generate({
        storyboard_id: sb.id,
        drama_id: dramaId,
        image_type: 'edit',
        production_action: 'storyboard_image',
        prompt,
        size: imageSize.value,
        quality: imageQualityForRequest.value,
        config_id: activeImageConfigId.value,
        frame_type: `storyboard_${storyboardLayout.value}`,
        reference_images: getStoryboardEditReferenceImages(sb, prompt),
      })
      toast.success('故事板图编辑重绘中')
      await refresh()
      watchAsyncResult(() => {
        const target = sbs.value.find(item => item.id === sb.id)
        const done = !!getStoryboardImage(target || null)
        if (done) pendingShotFrameKeys.value = pendingShotFrameKeys.value.filter(item => item !== key)
        return done
      })
    } catch (error: any) {
      pendingShotFrameKeys.value = pendingShotFrameKeys.value.filter(item => item !== key)
      toast.error(error?.message || '故事板图编辑失败')
    }
  }

  async function genVidWithPrompt(sb: StoryboardLike, generatedPrompt?: string) {
    const userPrompt = String(generatedPrompt || '').trim()
    if (!userPrompt) {
      toast.warning('请先生成或填写视频 Prompt')
      return
    }
    const target: VideoPromptCompileTarget = { type: 'storyboard', id: sb.id }
    let backendReferenceResult: any = null
    try {
      backendReferenceResult = await validateVideoPromptReferences(target, userPrompt, {
        duration: clampShotDuration(storyboardVideoDuration(sb), 5),
      })
    } catch (error: any) {
      toast.error(error?.message || '引用校验失败，请重试')
      return
    }
    const promptModel = userPrompt
      ? buildBackendPromptReferenceModel(buildVideoPromptReferenceModel(sb, userPrompt), backendReferenceResult)
      : null
    if (promptModel?.validationMessage) {
      toast.error(promptModel.validationMessage)
      return
    }
    const referenceMode = getStoryboardVideoReferenceMode(sb)
    const firstFrameUrl = getStoryboardVideoFrameUrl(sb, 'first')
    const lastFrameUrl = getStoryboardVideoFrameUrl(sb, 'last')
    if (referenceMode === 'first_last' && (!firstFrameUrl || !lastFrameUrl)) {
      toast.warning('首尾帧模式需要先上传首帧和尾帧')
      return
    }
    try {
      await persistStoryboardVideoPrompt(sb.id, userPrompt)
    } catch (error: any) {
      toast.error(error?.message || '视频 Prompt 保存失败')
      return
    }
    const videoOptions: {
      target: VideoPromptCompileTarget
      prompt: string
      duration: number
      aspectRatio: string
      resolution: string
      referenceMode?: string
      imageUrl?: string
      firstFrameUrl?: string
      lastFrameUrl?: string
      referenceImageUrls?: string[]
      referenceSnapshot?: unknown
    } = {
      target,
      prompt: userPrompt,
      duration: clampShotDuration(storyboardVideoDuration(sb), 5),
      aspectRatio: videoAspectRatio.value,
      resolution: videoResolution.value,
      referenceMode,
      configId: activeVideoConfigId.value,
      textConfigId: activeTextConfigId.value,
    }
    if (referenceMode === 'first_last') {
      Object.assign(videoOptions, {
        firstFrameUrl,
        lastFrameUrl,
        referenceSnapshot: buildVideoPromptReferenceSnapshot(promptModel, [
          { kind: 'first_frame', refName: '首帧', imageUrl: firstFrameUrl },
          { kind: 'last_frame', refName: '尾帧', imageUrl: lastFrameUrl },
        ]),
      })
    } else {
      const storyboardImage = includeStoryboardReference.value ? getStoryboardImage(sb) : null
      const storyboardSnapshot = storyboardImage
        ? [{ kind: 'storyboard_image', refName: '单镜头故事板', imageUrl: storyboardImage }]
        : []
      if (storyboardImage) {
        Object.assign(videoOptions, {
          referenceMode: 'all_in_one',
          imageUrl: storyboardImage,
          referenceImageUrls: [storyboardImage],
        })
      }
      Object.assign(videoOptions, {
        referenceSnapshot: buildVideoPromptReferenceSnapshot(promptModel, storyboardSnapshot),
      })
    }

    if (!await confirmAi('生成视频', `将提交镜头 #${String(sb.storyboard_number || sb.storyboardNumber || sb.id)} 的视频生成任务。`)) return

    try {
      delete failedVideoMessages.value[sb.id]
      if (!isPendingVideo(sb.id)) pendingVideoIds.value.push(sb.id)
      const generation = await submitVideoGeneration(videoOptions)
      const generationId = Number(generation?.id || 0) || 0
      if (videoReuseHints.value[sb.id]) {
        const nextHints = { ...videoReuseHints.value }
        delete nextHints[sb.id]
        videoReuseHints.value = nextHints
      }
      toast.success(generationId ? `已创建视频任务 #${generationId}` : '视频生成中')
      await closePromptEditor({ force: true })
      await refresh()
      await pollVideoGeneration(generationId || generation?.id, sb.id)
    } catch (error: any) {
      pendingVideoIds.value = pendingVideoIds.value.filter(item => item !== sb.id)
      toast.error(error?.message || '视频生成失败')
    }
  }

  async function genVid(sb: StoryboardLike) {
    openPromptEditor('video', sb)
  }

  function videoPromptEditorTitle(target: StoryboardLike) {
    const currentIndex = sbs.value.findIndex(item => item.id === target.id)
    const number = currentIndex >= 0
      ? currentIndex + 1
      : Number(target.storyboard_number || target.storyboardNumber || target.id || 0)
    const title = String(target.title || '').trim() || '未命名分镜'
    return `镜头 #${String(number || 0).padStart(2, '0')} · ${title} 视频 Prompt`
  }

  function applyPromptEditorCompileResult(result: any, options: { markSaved?: boolean } = {}) {
    const prompt = String(result?.prompt || result?.result?.prompt || '').trim()
    if (!prompt) return ''
    promptEditor.value.prompt = prompt
    if (options.markSaved) promptEditor.value.originalPrompt = prompt
    promptEditor.value.lastCompiledPrompt = prompt
    promptEditor.value.compileStatus = 'completed'
    promptEditor.value.compileError = ''
    promptEditor.value.compiledAt = String(result?.evidence?.compile_timestamp || result?.result?.evidence?.compile_timestamp || new Date().toISOString())
    if (options.markSaved) clearPromptEditorDraft()
    return prompt
  }

  async function pollVideoCompileLatest(target: VideoPromptCompileTarget, request: Record<string, any>, attempts = 60) {
    for (let index = 0; index < attempts; index += 1) {
      if (!promptEditor.value.open || promptEditor.value.compileTarget?.type !== target.type || promptEditor.value.compileTarget?.id !== target.id) return
      try {
        const latest: any = await videoPromptCompileAPI.latest(request)
        if (isGenerationCompleted(latest?.status)) {
          const prompt = applyPromptEditorCompileResult(latest.result)
          if (prompt) {
            await persistStoryboardVideoPrompt(target.id, prompt)
            const savedPrompt = normalizeStoryboardVideoPromptReferences(
              sbs.value.find(item => item.id === target.id) || promptEditorTarget.value,
              prompt,
            )
            promptEditor.value.prompt = savedPrompt
            promptEditor.value.originalPrompt = savedPrompt
            promptEditor.value.lastCompiledPrompt = savedPrompt
            clearPromptEditorDraft()
          }
          return
        }
        if (isGenerationFailed(latest?.status)) {
          promptEditor.value.compileStatus = 'failed'
          promptEditor.value.compileError = latest.message || latest.errorCode || '视频 Prompt 生成失败'
          return
        }
        promptEditor.value.compileStatus = isGenerationPending(latest?.status) ? 'pending' : 'idle'
        await new Promise(resolve => setTimeout(resolve, 1000))
      } catch (error: any) {
        promptEditor.value.compileStatus = 'failed'
        promptEditor.value.compileError = error?.message || '读取最近视频 Prompt 失败'
        return
      }
    }
    if (promptEditor.value.open) {
      promptEditor.value.compileStatus = 'failed'
      promptEditor.value.compileError = '视频 Prompt 生成超时'
    }
  }

  async function loadLatestVideoCompile(target: VideoPromptCompileTarget, request: Record<string, any>) {
    try {
      const latest: any = await videoPromptCompileAPI.latest(request)
      if (isGenerationCompleted(latest?.status)) {
        const prompt = applyPromptEditorCompileResult(latest.result)
        if (prompt) {
          await persistStoryboardVideoPrompt(target.id, prompt)
          const savedPrompt = normalizeStoryboardVideoPromptReferences(
            sbs.value.find(item => item.id === target.id) || promptEditorTarget.value,
            prompt,
          )
          promptEditor.value.prompt = savedPrompt
          promptEditor.value.originalPrompt = savedPrompt
          promptEditor.value.lastCompiledPrompt = savedPrompt
          clearPromptEditorDraft()
        }
        return
      }
      if (isGenerationPending(latest?.status)) {
        promptEditor.value.compileStatus = 'pending'
        void pollVideoCompileLatest(target, request)
        return
      }
      if (isGenerationFailed(latest?.status)) {
        promptEditor.value.compileStatus = 'failed'
        promptEditor.value.compileError = latest.message || latest.errorCode || '视频 Prompt 生成失败'
        return
      }
      promptEditor.value.compileStatus = 'idle'
    } catch (error: any) {
      promptEditor.value.compileStatus = 'failed'
      promptEditor.value.compileError = error?.message || '读取最近视频 Prompt 失败'
    }
  }

  async function compilePromptEditorVideoPrompt(mode: VideoPromptCompileMode) {
    const target = promptEditor.value.compileTarget
    if (!target) return
    const request = buildVideoCompileRequest(target, {
      mode,
      currentPrompt: mode === 'optimize' ? promptEditor.value.prompt : undefined,
      duration: target.type === 'storyboard'
        ? clampShotDuration(storyboardVideoDuration(promptEditorTarget.value), 5)
        : undefined,
    })
    if (mode === 'from_scratch'
      && String(promptEditor.value.prompt || '').trim()
      && String(promptEditor.value.prompt || '').trim() !== String(promptEditor.value.lastCompiledPrompt || '').trim()) {
      const confirmed = await dialogConfirm({
        title: '覆盖当前 Prompt？',
        message: '生成新的 Prompt 会替换编辑框里的当前内容。',
        confirmLabel: '覆盖并生成',
        cancelLabel: '继续编辑',
        destructive: true,
      })
      if (!confirmed) return
    }
    if (mode === 'optimize' && !String(promptEditor.value.prompt || '').trim()) {
      toast.warning('请先填写或生成一个 Prompt，再执行优化。')
      return
    }
    promptEditor.value.compileStatus = 'pending'
    promptEditor.value.compileError = ''
    try {
      const result = await videoPromptCompileAPI.compile(request)
      const prompt = applyPromptEditorCompileResult(result)
      if (!prompt) return
      try {
        await persistStoryboardVideoPrompt(target.id, prompt)
        const savedPrompt = normalizeStoryboardVideoPromptReferences(
          sbs.value.find(item => item.id === target.id) || promptEditorTarget.value,
          prompt,
        )
        promptEditor.value.prompt = savedPrompt
        promptEditor.value.originalPrompt = savedPrompt
        promptEditor.value.lastCompiledPrompt = savedPrompt
        clearPromptEditorDraft()
        toast.success(mode === 'optimize' ? '视频 Prompt 已优化并保存' : '视频 Prompt 已生成并保存')
      } catch (saveError: any) {
        toast.error(saveError?.message || '视频 Prompt 已生成，但保存失败')
      }
    } catch (error: any) {
      if (error?.message === 'compile_cancelled') {
        promptEditor.value.compileStatus = 'idle'
        promptEditor.value.compileError = ''
        return
      }
      promptEditor.value.compileStatus = 'failed'
      promptEditor.value.compileError = error?.message || '视频 Prompt 生成失败'
      toast.error(String(promptEditor.value.compileError || '视频 Prompt 生成失败'))
    }
  }

  async function generatePromptEditorVideoPrompt() {
    return compilePromptEditorVideoPrompt('from_scratch')
  }

  async function optimizePromptEditorVideoPrompt() {
    return compilePromptEditorVideoPrompt('optimize')
  }

  async function cancelPromptEditorVideoCompile() {
    const target = promptEditor.value.compileTarget
    if (!target) return
    try {
      await videoPromptCompileAPI.cancel(buildVideoCompileRequest(target, {
        mode: 'from_scratch',
        duration: target.type === 'storyboard'
          ? clampShotDuration(storyboardVideoDuration(promptEditorTarget.value), 5)
          : undefined,
      }))
      promptEditor.value.compileStatus = 'idle'
      promptEditor.value.compileError = ''
    } catch (error: any) {
      toast.error(error?.message || '取消视频 Prompt 生成失败')
    }
  }

  function openPromptEditor(kind: PromptEditorKind, target: CharacterLike | SceneLike | PropLike | StoryboardLike) {
    clearPromptEditorBackendReferenceModel()
    const rawPrompt = kind === 'character'
      ? buildCharacterPrompt(target as CharacterLike)
      : kind === 'scene'
        ? buildScenePrompt(target as SceneLike)
        : kind === 'prop'
          ? buildPropPrompt(target as PropLike)
          : ''
    const prompt = kind === 'video'
      ? displayableStoryboardVideoPrompt(target as StoryboardLike)
      : rawPrompt

    const title = kind === 'character'
      ? `${(target as CharacterLike).name || '角色'} 角色图 Prompt`
      : kind === 'scene'
        ? `${(target as SceneLike).location || '场景'} 场景图 Prompt`
        : kind === 'prop'
          ? `${(target as PropLike).name || '道具'} 道具图 Prompt`
          : videoPromptEditorTitle(target as StoryboardLike)

    const originalPrompt = prompt
    const draftPrompt = readPromptEditorDraft(kind, target.id, originalPrompt)
    const compileTarget = kind === 'video'
      ? { type: 'storyboard' as const, id: target.id }
      : null
    promptEditor.value = {
      open: true,
      kind,
      title,
      prompt: draftPrompt || prompt,
      originalPrompt,
      targetId: target.id,
      confirmLabel: kind === 'video' ? '按此 Prompt 生成视频' : '按此 Prompt 重新生成',
      submitting: false,
      saving: false,
      compileStatus: kind === 'video' ? 'idle' : undefined,
      compileError: '',
      compiledAt: '',
      lastCompiledPrompt: kind === 'video' ? prompt : '',
      compileTarget,
    }
    if (draftPrompt) toast.info('已恢复上次未提交的 Prompt 草稿')
    if (kind === 'video' && compileTarget && prompt) {
      void persistStoryboardVideoPrompt(compileTarget.id, prompt).catch(() => {})
    }
  }

  function resetPromptEditor() {
    if (!promptEditor.value.open) return
    clearPromptEditorDraft()
    if (promptEditor.value.kind === 'character') {
      const target = chars.value.find(item => item.id === promptEditor.value.targetId)
      if (target) promptEditor.value.prompt = buildCharacterPrompt(target)
      return
    }
    if (promptEditor.value.kind === 'scene') {
      const target = scenes.value.find(item => item.id === promptEditor.value.targetId)
      if (target) promptEditor.value.prompt = buildScenePrompt(target)
      return
    }
    if (promptEditor.value.kind === 'prop') {
      const target = propsList.value.find(item => item.id === promptEditor.value.targetId)
      if (target) promptEditor.value.prompt = buildPropPrompt(target)
      return
    }
    if (promptEditor.value.kind === 'video') {
      promptEditor.value.prompt = promptEditor.value.originalPrompt
    }
  }

  function undoPromptEditor() {
    if (!promptEditor.value.open) return
    clearPromptEditorDraft()
    promptEditor.value.prompt = promptEditor.value.originalPrompt
  }

  async function selectImageHistory(generation: WorkbenchRecord) {
    const id = Number(generation?.id || 0)
    if (!id) return
    try {
      await imageAPI.select(id)
      toast.success(`已切换图片版本 #${id}`)
      await refresh()
    } catch (error: any) {
      toast.error(error?.message || '切换图片版本失败')
      await refresh()
    }
  }

  async function selectVideoHistory(generation: WorkbenchRecord, storyboardId: number) {
    const id = Number(generation?.id || 0)
    if (!id) return
    try {
      await videoAPI.select(id)
      pendingVideoIds.value = pendingVideoIds.value.filter(item => item !== storyboardId)
      delete failedVideoMessages.value[storyboardId]
      toast.success(`已切换视频版本 #${id}`)
      await refresh()
    } catch (error: any) {
      toast.error(error?.message || '切换视频版本失败')
    }
  }

  async function submitPromptEditor() {
    const directPrompt = String(promptEditor.value.prompt || '').trim()
    if (!directPrompt) return
    if (promptEditor.value.kind === 'video' && isPendingVideo(promptEditor.value.targetId)) {
      toast.info('这个单镜头视频正在生成中；当前 Prompt 可保存为下一次生成使用。')
      return
    }
    promptEditor.value.submitting = true
    try {
      if (promptEditor.value.kind === 'character') {
        await genCharImgWithPrompt(promptEditor.value.targetId, directPrompt)
        return
      }
      if (promptEditor.value.kind === 'scene') {
        await genSceneImgWithPrompt(promptEditor.value.targetId, directPrompt)
        return
      }
      if (promptEditor.value.kind === 'prop') {
        await genPropImgWithPrompt(promptEditor.value.targetId, directPrompt)
        return
      }
      if (promptEditor.value.kind === 'video') {
        const target = sbs.value.find(item => item.id === promptEditor.value.targetId)
        if (target) {
          await genVidWithPrompt(target, directPrompt)
        }
      }
    } finally {
      promptEditor.value.submitting = false
    }
  }

  async function pollVideoGeneration(generationId: number, storyboardId: number) {
    if (!generationId) {
      watchAsyncResult(() => {
        const target = sbs.value.find(item => item.id === storyboardId)
        const done = !!(target?.video_url || target?.videoUrl)
        if (done) pendingVideoIds.value = pendingVideoIds.value.filter(item => item !== storyboardId)
        return done
      }, 60, 4000)
      return
    }
    const pollResult = await poll(async () => {
      try {
        const result = await videoAPI.get(generationId)
        await refresh()
        if (!isPollingActive()) return true
        if (isGenerationCompleted(result?.status)) {
          pendingVideoIds.value = pendingVideoIds.value.filter(item => item !== storyboardId)
          delete failedVideoMessages.value[storyboardId]
          toast.success('视频生成完成')
          return true
        }
        if (isGenerationFailed(result?.status)) {
          pendingVideoIds.value = pendingVideoIds.value.filter(item => item !== storyboardId)
          failedVideoMessages.value = {
            ...failedVideoMessages.value,
            [storyboardId]: generationFailureMessage(result, '视频生成失败'),
          }
          toast.error(failedVideoMessages.value[storyboardId])
          return true
        }
      } catch {
        // Continue polling.
      }
      return false
    }, { attempts: 120, delay: 4000 })

    if (pollResult === 'cancelled') return
    if (pollResult === 'completed') return
    await refresh()
    const latest = videoTaskLatest(storyboardId)
    const latestStatus = getVideoTaskStatus(latest)
    const latestError = getVideoTaskError(latest)
    if (isGenerationPending(latestStatus)) {
      pendingVideoIds.value = [...new Set([...pendingVideoIds.value, storyboardId])]
      return
    }
    pendingVideoIds.value = pendingVideoIds.value.filter(item => item !== storyboardId)
    if (isGenerationCompleted(latestStatus)) return
    if (isGenerationFailed(latestStatus)) {
      const message = latestError || '视频生成失败'
      failedVideoMessages.value = {
        ...failedVideoMessages.value,
        [storyboardId]: message,
      }
      toast.error(message)
      return
    }
    failedVideoMessages.value = {
      ...failedVideoMessages.value,
      [storyboardId]: '视频生成超时',
    }
    toast.error('视频生成超时')
  }

  function batchVideos() {
    const pendingIds = sbs.value.filter(item => !hasVid(item)).map(item => item.id)
    if (pendingIds.length) {
      const first = sbs.value.find(item => item.id === pendingIds[0])
      if (first) openPromptEditor('video', first)
      toast.info('请先确认每个视频 Prompt，再逐个提交生成。')
    }
  }

  return {
    promptTemplates,
    promptEditor,
    promptEditorTarget,
    promptEditorReferenceState,
    promptEditorReferenceCards,
    promptEditorReferencePreview,
    promptEditorReferenceIssue,
    promptEditorReferenceLimit,
    looksLikeFinalVideoPrompt,
    isPendingCharImage,
    isPendingSceneImage,
    isPendingPropImage,
    isPendingShotFrame,
    isPendingVideo,
    loadPromptTemplates,
    closePromptEditor,
    buildCharacterPrompt,
    buildScenePrompt,
    buildPropPrompt,
    buildStoryboardReferencePool,
    buildPromptReferenceState,
    renderPromptReferencePreview,
    getStoryboardImage,
    getVideoUrl,
    getComposedVideoUrl,
    hasStoryboardImage,
    hasVid,
    hasComposed,
    genCharImg,
    batchCharImages,
    genSceneImg,
    batchSceneImages,
    genPropImg,
    batchPropImages,
    genStoryboardImage,
    editStoryboardImage,
    genVid,
    genVidWithPrompt,
    batchVideos,
    openPromptEditor,
    resetPromptEditor,
    undoPromptEditor,
    generatePromptEditorVideoPrompt,
    optimizePromptEditorVideoPrompt,
    cancelPromptEditorVideoCompile,
    savePromptEditorVideoPrompt,
    submitVideoGeneration,
    buildVideoCompileRequest,
    selectImageHistory,
    selectVideoHistory,
    submitPromptEditor,
  }
}
