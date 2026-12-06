import { computed, nextTick, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import { toast } from 'vue-sonner'
import { episodeAPI } from '~/composables/useApi'
import type { RebreakDialogState, WorkbenchEntity, WorkbenchRecord } from './types'

interface EpisodeLike extends WorkbenchRecord {
  id?: number
  content?: string
  script_content?: string
  scriptContent?: string
}

interface VideoConfigLike extends WorkbenchRecord {
  id?: number
  name?: string
  provider?: string
}

interface UseEpisodeScriptWorkflowOptions {
  dramaId: number
  panel: Ref<string>
  episode: Ref<EpisodeLike | null>
  chars: Ref<WorkbenchEntity[]>
  scenes: Ref<WorkbenchEntity[]>
  propsList: Ref<WorkbenchEntity[]>
  sbs: Ref<WorkbenchEntity[]>
  segments?: Ref<WorkbenchRecord[]>
  customRepairShots?: Ref<WorkbenchRecord[]>
  videoConfigs: Ref<VideoConfigLike[]>
  lockedVideoConfigId: ComputedRef<number | null>
  activeExtractTextConfigId: ComputedRef<number | null>
  activeStoryboardTextConfigId: ComputedRef<number | null>
  currentStoryboardVersionId: ComputedRef<number | null>
  shouldUseStoryboardRebreakFlow: ComputedRef<boolean>
  isStoryboardBreaking: ComputedRef<boolean>
  isReadOnlyStoryboardView?: ComputedRef<boolean>
  route: RouteLocationNormalizedLoaded
  router: Router
  runAgent: (...args: any[]) => Promise<unknown> | unknown
  refresh: () => Promise<void>
  ensureUsableTextConfig: () => boolean
  openAssetWorkspace: () => void
  openContinueStage: () => void
  openVideoWorkspace?: () => void
  resetStoryboardFocus?: () => void
  confirmExternalAiCall?: (label: string, detail?: string) => Promise<boolean>
}

export function useEpisodeScriptWorkflow(options: UseEpisodeScriptWorkflowOptions) {
  const { confirm: dialogConfirm, prompt: dialogPrompt } = useDialog()
  const {
    dramaId,
    panel,
    episode,
    chars,
    scenes,
    propsList,
    sbs,
    segments,
    customRepairShots,
    videoConfigs,
    lockedVideoConfigId,
    activeExtractTextConfigId,
    activeStoryboardTextConfigId,
    currentStoryboardVersionId,
    shouldUseStoryboardRebreakFlow,
    isStoryboardBreaking,
    isReadOnlyStoryboardView,
    route,
    router,
    runAgent,
    refresh,
    ensureUsableTextConfig,
    openAssetWorkspace,
    openContinueStage,
    openVideoWorkspace,
    resetStoryboardFocus,
    confirmExternalAiCall,
  } = options

  const scriptStep = ref(0)
  const scriptStepPinned = ref(false)
  const localRaw = ref('')
  const localScript = ref('')
  const savingDraftField = ref<'content' | 'script_content' | null>(null)
  const rebreakDialog = ref<RebreakDialogState>({
    open: false,
    instruction: '',
    submitting: false,
    mode: 'optimize_from_version',
  })
  const rebreakOriginalInstruction = ref('')

  const rawContent = computed(() => String(episode.value?.content || ''))
  const scriptContent = computed(() => String(episode.value?.script_content || episode.value?.scriptContent || ''))
  const hasUsableScriptSource = computed(() => !!(scriptContent.value || rawContent.value))
  const assetCount = computed(() => chars.value.length + scenes.value.length + propsList.value.length)
  const storyboardCount = computed(() => sbs.value.length)
  const rawDraftDirty = computed(() => localRaw.value !== rawContent.value)
  const scriptDraftDirty = computed(() => localScript.value !== scriptContent.value)
  const hasUnsavedScriptDraft = computed(() => panel.value === 'script'
    && (savingDraftField.value !== null || rawDraftDirty.value || scriptDraftDirty.value))
  const epId = computed(() => Number(episode.value?.id || 0) || 0)
  const isSavingRaw = computed(() => savingDraftField.value === 'content')
  const isSavingScript = computed(() => savingDraftField.value === 'script_content')
  const rawLen = computed(() => localRaw.value.replace(/\s/g, '').length || 0)
  const scriptLen = computed(() => localScript.value.replace(/\s/g, '').length || 0)
  const storyboardTargetDurationDefault = 82
  const storyboardTargetDurationMin = 60
  const storyboardTargetDurationMax = 90

  function canMutateLiveEpisode() {
    if (!isReadOnlyStoryboardView?.value) return true
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return false
  }

  async function confirmAi(label: string, detail?: string) {
    return confirmExternalAiCall ? await confirmExternalAiCall(label, detail) : true
  }

  async function askStoryboardTargetDuration() {
    const value = await dialogPrompt({
      title: '预计分镜总时长',
      message: '这次分镜大概按多少秒来拆？',
      detail: `推荐 ${storyboardTargetDurationMin}-${storyboardTargetDurationMax}s。留空或直接确定会使用 ${storyboardTargetDurationDefault}s。`,
      placeholder: `${storyboardTargetDurationDefault}`,
      defaultValue: String(storyboardTargetDurationDefault),
      confirmLabel: '继续',
      cancelLabel: '取消',
    })
    if (value == null) return null
    const trimmed = String(value || '').trim()
    const parsed = trimmed ? Number(trimmed) : storyboardTargetDurationDefault
    if (!Number.isFinite(parsed)) {
      toast.warning('请输入数字秒数')
      return null
    }
    const rounded = Math.round(parsed)
    if (rounded < storyboardTargetDurationMin || rounded > storyboardTargetDurationMax) {
      toast.warning(`分镜总时长请控制在 ${storyboardTargetDurationMin}-${storyboardTargetDurationMax}s`)
      return null
    }
    return rounded
  }

  const prevStepLabel = computed(() => {
    if (scriptStep.value === 1) return '原始内容'
    if (scriptStep.value === 2) return 'AI 改写'
    if (scriptStep.value === 3) return '提取资产'
    if (scriptStep.value === 4) return '提取资产'
    return ''
  })

  const nextStepLabel = computed(() => {
    if (scriptStep.value === 0) return 'AI 改写'
    if (scriptStep.value === 1) return '提取资产'
    if (scriptStep.value === 2) return '进入资产制作'
    if (scriptStep.value === 3) return '进入分镜'
    if (scriptStep.value === 4) return '进入视频'
    return ''
  })

  const canGoNext = computed(() => {
    if (scriptStep.value === 0) return !!localRaw.value.trim()
    if (scriptStep.value === 1) return !!localScript.value.trim() || !!scriptContent.value
    if (scriptStep.value === 2) return chars.value.length > 0 || scenes.value.length > 0 || propsList.value.length > 0
    if (scriptStep.value === 3) return true
    if (scriptStep.value === 4) return sbs.value.length > 0
    return false
  })

  watch(rawContent, (value, previous) => {
    if (savingDraftField.value === 'content') return
    if (previous === undefined || localRaw.value === previous || localRaw.value === value) {
      localRaw.value = value
    }
  }, { immediate: true })

  watch(scriptContent, (value, previous) => {
    if (savingDraftField.value === 'script_content') return
    if (previous === undefined || localScript.value === previous || localScript.value === value) {
      localScript.value = value
    }
  }, { immediate: true })

  watch(panel, value => {
    if (value !== 'script') scriptStepPinned.value = false
  })

  watch(
    [rawContent, scriptContent, assetCount, storyboardCount, isStoryboardBreaking, panel],
    () => {
      if (hasUnsavedScriptDraft.value) return
      if (panel.value === 'script' && scriptStepPinned.value) return
      setScriptStepAutomatically(resolveScriptStepFromEpisodeState({
        hasContent: !!rawContent.value,
        hasScript: !!scriptContent.value,
        hasAssets: assetCount.value > 0,
        hasStoryboards: storyboardCount.value > 0,
      }))
    },
    { immediate: true },
  )

  function setScriptStepAutomatically(step: number) {
    scriptStepPinned.value = false
    scriptStep.value = step
  }

  function setScriptStepManually(step: number) {
    scriptStepPinned.value = panel.value === 'script'
    scriptStep.value = step
  }

  function syncEpisodeDraftField(field: 'content' | 'script_content', value: string) {
    if (!episode.value) return
    if (field === 'content') {
      episode.value.content = value
      return
    }
    episode.value.script_content = value
    episode.value.scriptContent = value
  }

  async function persistEpisodeDraft(
    field: 'content' | 'script_content',
    value: string,
    saveOptions: { successMessage?: string, stayOnCurrentStep?: boolean } = {},
  ) {
    const currentValue = field === 'content'
      ? String(episode.value?.content || '')
      : String(episode.value?.script_content || episode.value?.scriptContent || '')

    if (currentValue === value) {
      if (saveOptions.successMessage) toast.success(saveOptions.successMessage)
      return true
    }

    const hasVersionScopedProductionData = currentStoryboardVersionId.value
      && (
        sbs.value.length
        || (segments?.value?.length || 0)
        || (customRepairShots?.value?.length || 0)
      )
    if ((field === 'content' || field === 'script_content') && hasVersionScopedProductionData) {
      const confirmed = await dialogConfirm({
        title: '保存后将作废当前分镜版本',
        message: '编辑剧本将作废当前分镜和片段，需要重新拆分镜。',
        confirmLabel: '继续保存',
        cancelLabel: '先不保存',
        destructive: true,
      })
      if (!confirmed) return false
    }

    savingDraftField.value = field
    const currentStepBeforeSave = scriptStep.value
    try {
      const result = await episodeAPI.update(epId.value, { [field]: value })
      syncEpisodeDraftField(field, value)
      const nextVersion = result?.storyboard_version || result?.storyboardVersion || null
      if (result?.invalidated_storyboard_version && nextVersion) {
        resetStoryboardFocus?.()
        await router.replace({
          query: {
            ...route.query,
            sv: String(nextVersion.version_number || nextVersion.versionNumber),
          },
        })
        await refresh()
      }
      await nextTick()
      if (saveOptions.stayOnCurrentStep && panel.value === 'script') {
        setScriptStepManually(currentStepBeforeSave)
      }
      if (saveOptions.successMessage) toast.success(saveOptions.successMessage)
      return true
    } catch (error: any) {
      toast.error(error?.message || '保存失败')
      return false
    } finally {
      if (savingDraftField.value === field) savingDraftField.value = null
    }
  }

  function resolveScriptStepFromEpisodeState(options: {
    hasContent: boolean
    hasScript: boolean
    hasAssets: boolean
    hasStoryboards: boolean
  }) {
    const {
      hasContent,
      hasScript,
      hasAssets,
      hasStoryboards,
    } = options

    if (isStoryboardBreaking.value || hasStoryboards) return 4

    const canStayOnManualScriptStep = panel.value === 'script'
      && hasScript
      && hasAssets
      && (scriptStep.value === 3 || scriptStep.value === 4)

    if (canStayOnManualScriptStep) return scriptStep.value
    if (hasScript && hasAssets) return 2
    if (hasScript || hasContent) return 1
    return 0
  }

  function closeRebreakDialog() {
    rebreakDialog.value = {
      open: false,
      instruction: '',
      submitting: false,
      mode: 'optimize_from_version',
    }
    rebreakOriginalInstruction.value = ''
  }

  function undoRebreakInstruction() {
    rebreakDialog.value.instruction = rebreakOriginalInstruction.value
  }

  function openRebreakDialog(mode: RebreakDialogState['mode'] = 'optimize_from_version') {
    rebreakOriginalInstruction.value = rebreakDialog.value.instruction
    rebreakDialog.value = {
      ...rebreakDialog.value,
      open: true,
      mode,
    }
  }

  async function saveRaw(saveOptions: { successMessage?: string } = {}) {
    if (!canMutateLiveEpisode()) return false
    return persistEpisodeDraft('content', localRaw.value, saveOptions)
  }

  async function saveScr(saveOptions: { successMessage?: string } = {}) {
    if (!canMutateLiveEpisode()) return false
    return persistEpisodeDraft('script_content', localScript.value, saveOptions)
  }

  function goPrevStep() {
    if (scriptStep.value === 4 || scriptStep.value === 3) {
      setScriptStepManually(2)
      return
    }
    if (scriptStep.value > 0) setScriptStepManually(scriptStep.value - 1)
  }

  async function goNextStep() {
    if (scriptStep.value === 0 && localRaw.value.trim()) {
      const saved = await saveRaw()
      if (!saved) return
    }
    if (scriptStep.value === 1 && localScript.value.trim()) {
      const saved = await saveScr()
      if (!saved) return
    }
    if (scriptStep.value === 4) {
      if (openVideoWorkspace) {
        openVideoWorkspace()
      } else {
        openContinueStage()
      }
      return
    }
    if (!canGoNext.value) return
    if (scriptStep.value === 2) {
      openAssetWorkspace()
      return
    }
    if (scriptStep.value === 3) {
      setScriptStepManually(4)
      return
    }
    setScriptStepManually(scriptStep.value + 1)
  }

  async function doRewrite() {
    if (!canMutateLiveEpisode()) return
    const saved = await saveRaw()
    if (!saved) return
    if (!await confirmAi('AI 改写剧本')) return
    await runAgent(
      'script_rewriter',
      '请读取剧本并改写为格式化剧本，然后保存',
      dramaId,
      epId.value,
      refresh,
    )
  }

  async function skipRewrite() {
    if (!canMutateLiveEpisode()) return
    const raw = (localRaw.value || rawContent.value || '').trim()
    if (!raw) {
      toast.warning('请先填写原始内容')
      return
    }
    localScript.value = raw
    const saved = await saveScr()
    if (!saved) return
    toast.success('已跳过 AI 改写，当前将直接使用原始内容')
    setScriptStepManually(2)
  }

  async function doExtract() {
    if (!canMutateLiveEpisode()) return
    if (!ensureUsableTextConfig()) return
    const saved = await saveScr()
    if (!saved) return
    if (!await confirmAi('AI 提取角色/场景/道具')) return
    await runAgent(
      'extractor',
      '请从剧本中提取所有角色、场景和道具信息；同名/已确认别名且形象状态不冲突时复用，冲突时记录待处理',
      dramaId,
      epId.value,
      async () => {
        await refresh()
        if (chars.value.length > 0 || scenes.value.length > 0 || propsList.value.length > 0) {
          openAssetWorkspace()
        }
      },
      {
        payload: activeExtractTextConfigId.value
          ? { text_config_id: activeExtractTextConfigId.value }
          : undefined,
      },
    )
  }

  async function doVoice() {
    if (!canMutateLiveEpisode()) return
    if (!ensureUsableTextConfig()) return
    if (!await confirmAi('AI 分配角色音色')) return
    void runAgent('voice_assigner', '请为所有角色分配合适的音色', dramaId, epId.value, refresh)
  }

  function skipVoiceStep() {
    toast.info('已跳过音色分配，你可以先继续做分镜和视频，之后再回来补配音。')
    setScriptStepManually(4)
  }

  async function doBreakdown() {
    if (!canMutateLiveEpisode()) return
    if (!ensureUsableTextConfig()) return
    if (shouldUseStoryboardRebreakFlow.value) {
      openRebreakDialog('optimize_from_version')
      return
    }
    const config = videoConfigs.value.find(item => item.id === lockedVideoConfigId.value)
    const label = config ? `${config.name || '未命名配置'} (${config.provider || 'unknown'})` : '默认'
    const storyboardTargetDurationSeconds = await askStoryboardTargetDuration()
    if (!storyboardTargetDurationSeconds) return
    if (!await confirmAi('AI 拆解分镜', `将调用文本模型生成整集分镜。当前视频模型配置：${label}。目标约 ${storyboardTargetDurationSeconds}s。`)) return
    void runAgent(
      'storyboard_breaker',
      '请根据当前剧本、角色、场景和道具生成整集分镜。只输出导演 shotlist 需要的分镜字段，不要生成最终视频 Prompt。',
      dramaId,
      epId.value,
      refresh,
      {
        background: true,
        successMessage: '已开始后台拆解分镜，可离开此页，结果会自动刷新',
        payload: {
          ...(currentStoryboardVersionId.value ? { storyboard_version_id: currentStoryboardVersionId.value } : {}),
          storyboard_target_duration_seconds: storyboardTargetDurationSeconds,
          ...(activeStoryboardTextConfigId.value ? { text_config_id: activeStoryboardTextConfigId.value } : {}),
        },
      },
    )
  }

  async function submitRebreak() {
    if (!ensureUsableTextConfig()) return
    if (!currentStoryboardVersionId.value) {
      toast.error('请先完成当前版本分镜拆解')
      return
    }
    const mode = rebreakDialog.value.mode || 'optimize_from_version'
    const instruction = rebreakDialog.value.instruction.trim()
    if (mode === 'optimize_from_version' && !instruction) {
      toast.error('请先写清楚希望 AI 怎么优化这一版')
      return
    }
    const isFullRebreak = mode === 'full_rebreak_from_script'
    const storyboardTargetDurationSeconds = isFullRebreak ? await askStoryboardTargetDuration() : null
    if (isFullRebreak && !storyboardTargetDurationSeconds) return
    if (!await confirmAi(
      isFullRebreak ? '从剧本重新拆一版' : 'AI 优化这版分镜',
      isFullRebreak
        ? `将创建一个新版本，只基于剧本和资产重新拆，不参考当前镜头结构。目标约 ${storyboardTargetDurationSeconds}s。`
        : '将创建一个新版本，参考当前分镜并按你的要求优化。',
    )) return
    rebreakDialog.value.submitting = true
    try {
      const result = await episodeAPI.rebreakStoryboards(epId.value, {
        instruction,
        mode,
        source_storyboard_version_id: currentStoryboardVersionId.value,
        ...(isFullRebreak && storyboardTargetDurationSeconds ? { storyboard_target_duration_seconds: storyboardTargetDurationSeconds } : {}),
        text_config_id: activeStoryboardTextConfigId.value || undefined,
      })
      const nextVersion = result?.storyboard_version || result?.storyboardVersion || null
      closeRebreakDialog()
      resetStoryboardFocus?.()
      if (nextVersion) {
        await router.replace({
          query: {
            ...route.query,
            sv: String(nextVersion.version_number || nextVersion.versionNumber),
          },
        })
      }
      toast.success('已创建新分镜版本，后台开始重拆')
      await refresh()
    } catch (error: any) {
      toast.error(error?.message || '重新拆解失败')
    } finally {
      rebreakDialog.value.submitting = false
    }
  }

  return {
    scriptStep,
    localRaw,
    localScript,
    savingDraftField,
    rebreakDialog,
    rebreakOriginalInstruction,
    epId,
    rawContent,
    scriptContent,
    hasUsableScriptSource,
    isSavingRaw,
    isSavingScript,
    rawLen,
    scriptLen,
    prevStepLabel,
    nextStepLabel,
    canGoNext,
    resolveScriptStepFromEpisodeState,
    setScriptStepManually,
    closeRebreakDialog,
    openRebreakDialog,
    undoRebreakInstruction,
    saveRaw,
    saveScr,
    goPrevStep,
    goNextStep,
    doRewrite,
    skipRewrite,
    doExtract,
    doVoice,
    skipVoiceStep,
    doBreakdown,
    submitRebreak,
  }
}
