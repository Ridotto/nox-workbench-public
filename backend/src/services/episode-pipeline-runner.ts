import { and, eq, inArray, isNull, lt } from 'drizzle-orm'
import { buildAgentPromptSourceEvidence, createAgent } from '../agents/index.js'
import { db, schema } from '../db/index.js'
import { generateImage, getImageGenerationPollingBudgetMs } from './image-generation.js'
import { generateTTS } from './tts-generation.js'
import { generateVideo, getVideoGenerationPollingBudgetMs, type GenerateVideoParams } from './video-generation.js'
import { composeStoryboard } from './ffmpeg-compose.js'
import { mergeEpisodeVideos } from './ffmpeg-merge.js'
import { getConfigById } from './ai.js'
import {
  buildEpisodeGovernanceSnapshot,
  EpisodeStageType,
  failEpisodeQueue,
  invalidateStoryboardOutputs,
  markEpisodeStageStatus,
  pipelineDubbingSkipReason,
  syncEpisodeStageRuns,
} from './pipeline-governance.js'
import { collectStoryboardReferenceImages } from './storyboard-reference-assets.js'
import {
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
  requireStoryboardsInActiveVersion,
  resolveEpisodeStoryboardVersion,
} from './storyboard-versions.js'
import { buildStoryboardReferenceAssetsByPrompt, getSceneReferenceName } from './asset-reference-names.js'
import { listCanonicalEpisodeAssets, resolveDramaCharacterVoiceStyle } from './asset-library-read-bridge.js'
import { getActiveDrama, getActiveEpisode } from './production-guards.js'
import { getProviderProfile } from './adapters/profiles'
import { normalizeStoryboardDuration } from './video-capabilities.js'
import { runScriptRewriteDirect } from './script-rewrite.js'
import { preparePipelineSegments } from './segment-pipeline-prep.js'
import { assertExtractorVerificationComplete, runExtractorStructured } from './structured-extractor.js'
import {
  assertStoryboardVerificationComplete,
  getStoryboardStructuredFailureDiagnostics,
  runStoryboardStructured,
} from './structured-storyboard.js'
import { buildProductionPrompt } from './production-prompt-actions.js'
import { FRESH_BREAKDOWN_USER_INSTRUCTION } from './storyboard-runtime-contract.js'

const activeDramaProcessors = new Set<number>()
class PipelineTaskStoppedError extends Error {}
export const STUCK_QUEUE_TASK_RECOVERY_MS = 30 * 60 * 1000
const STARTUP_RECOVERY_MESSAGE = '后端重启恢复：任务超过30分钟仍处于运行中，已标记失败；请按需重试。'

const IGNORE_TTS_SPEAKERS = /^(环境音|环境声|音效|效果音|sfx|sound ?effect|bgm|背景音|背景音乐|ambient)$/i
const IGNORE_TTS_TEXT = /^(无|无对白|无台词|无旁白|无需配音|无需对白|none|null|n\/a|na|环境音|环境声|音效|效果音|纯音效|纯环境音|只有环境音|仅环境音|背景音|背景音乐|bgm|sfx|ambient)$/i

function normalizeToolName(entry: any) {
  return entry?.toolName
    || entry?.tool_name
    || entry?.tool?.toolName
    || entry?.tool?.id
    || entry?.toolCall?.toolName
    || entry?.toolCall?.tool_name
    || entry?.name
    || null
}

function collectToolNames(...groups: any[][]) {
  return new Set(groups
    .flat()
    .map(item => String(normalizeToolName(item) || '').trim())
    .filter(Boolean))
}

function assertAgentStagePersistedOutput(options: {
  agentType: 'script_rewriter' | 'extractor' | 'voice_assigner' | 'storyboard_breaker'
  episodeId: number
  toolNames: Set<string>
  extractionVerification?: any
}) {
  if (options.agentType === 'script_rewriter') {
    if (!options.toolNames.has('save_script')) {
      throw new Error('AI 改写没有调用保存剧本工具，请重试')
    }
    const [episode] = db.select().from(schema.episodes)
      .where(eq(schema.episodes.id, options.episodeId))
      .all()
    if (!String(episode?.scriptContent || '').trim()) {
      throw new Error('AI 改写没有写入格式化剧本，请重试')
    }
  }

  if (options.agentType === 'extractor') {
    if (options.extractionVerification) {
      assertExtractorVerificationComplete(options.extractionVerification)
      return
    }
    const saved = ['save_dedup_characters', 'save_dedup_scenes', 'save_dedup_props']
      .some(name => options.toolNames.has(name))
    if (!saved) {
      throw new Error('AI 资产提取没有调用保存角色/场景/道具工具，请重试')
    }
    const total = listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'character' }).length
      + listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'scene' }).length
      + listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'prop' }).length
    if (total <= 0) {
      throw new Error('AI 资产提取没有保存任何角色、场景或道具，请重试')
    }
  }
}

function shouldRecordPromptSourceEvidence(agentType: string) {
  return agentType === 'script_rewriter'
    || agentType === 'extractor'
    || agentType === 'storyboard_breaker'
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function getRunningQueueTask(dramaId: number) {
  if (!getActiveDrama(dramaId)) return null
  const episodeIds = db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .all()
    .map(item => item.id)
  if (!episodeIds.length) return null
  return db.select().from(schema.episodeQueueTasks)
    .where(and(
      eq(schema.episodeQueueTasks.dramaId, dramaId),
      eq(schema.episodeQueueTasks.status, 'running'),
      inArray(schema.episodeQueueTasks.episodeId, episodeIds),
    ))
    .all()
    .sort((a, b) => a.id - b.id)[0] || null
}

function getQueueTaskById(taskId: number) {
  const [task] = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.id, taskId))
    .all()
  return task || null
}

function assertPipelineTaskStillRunning(taskId: number | null | undefined, episodeId: number, dramaId: number) {
  if (!taskId) return
  const task = getQueueTaskById(taskId)
  if (
    !task
    || task.status !== 'running'
    || task.episodeId !== episodeId
    || task.dramaId !== dramaId
    || task.currentStage !== 'video_generation'
  ) {
    throw new PipelineTaskStoppedError('pipeline task stopped')
  }
}

function cancelDeletedProjectTask(dramaId: number, episodeId: number) {
  const ts = new Date().toISOString()
  db.update(schema.episodeQueueTasks)
    .set({
      status: 'cancelled',
      errorMessage: 'Project deleted',
      completedAt: ts,
    })
    .where(and(
      eq(schema.episodeQueueTasks.dramaId, dramaId),
      eq(schema.episodeQueueTasks.episodeId, episodeId),
      inArray(schema.episodeQueueTasks.status, ['waiting', 'running']),
    ))
    .run()
  db.update(schema.episodes)
    .set({ status: 'paused', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
}

function parseDialogueForTTS(dialogue?: string | null) {
  const raw = dialogue?.trim() || ''
  if (!raw) return { speaker: '', pureText: '', ignorable: true }
  const speakerMatch = raw.match(/^(.+?)[:：]/)
  const speaker = speakerMatch ? speakerMatch[1].replace(/[（(].+?[)）]/g, '').trim() : ''
  const pureText = raw.replace(/^.+?[:：]\s*/, '').replace(/[（(].+?[)）]/g, '').trim()
  const ignorable = (!!speaker && IGNORE_TTS_SPEAKERS.test(speaker)) || !pureText || IGNORE_TTS_TEXT.test(pureText)
  return { speaker, pureText, ignorable }
}

async function waitForCondition(check: () => boolean, attempts = 90, delayMs = 2000) {
  for (let i = 0; i < attempts; i++) {
    if (check()) return true
    await sleep(delayMs)
  }
  return false
}

function resolveWaitAttemptsForBudget(timeoutMs: number, delayMs: number) {
  return Math.max(1, Math.ceil(timeoutMs / delayMs) + 1)
}

export function __getShotFramesStageWaitAttempts_FOR_TESTS() {
  return resolveWaitAttemptsForBudget(getImageGenerationPollingBudgetMs(), 3000)
}

export function __getVideoStageWaitAttempts_FOR_TESTS() {
  return resolveWaitAttemptsForBudget(getVideoGenerationPollingBudgetMs(), 4000)
}

function resolvePipelineStoryboardVersionId(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return null
  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const storyboardStage = snapshot?.stages?.find((item: any) => item.stage_type === 'storyboard') || null
  const rawVersionId = Number(
    storyboardStage?.input_snapshot?.storyboard_version_id
      || storyboardStage?.output_snapshot?.storyboard_version_id
      || 0,
  )
  return resolveEpisodeStoryboardVersion(episodeId, rawVersionId || null)?.id || null
}

function listPipelineStoryboards(episodeId: number) {
  if (!getActiveEpisode(episodeId)) {
    return { storyboardVersionId: null, storyboards: [] }
  }
  const storyboardVersionId = resolvePipelineStoryboardVersionId(episodeId)
  const conditions = [
    eq(schema.storyboards.episodeId, episodeId),
    isNull(schema.storyboards.deletedAt),
  ]
  if (storyboardVersionId != null) {
    conditions.push(eq(schema.storyboards.storyboardVersionId, storyboardVersionId))
  }
  return {
    storyboardVersionId,
    storyboards: db.select().from(schema.storyboards)
      .where(and(...conditions))
      .orderBy(schema.storyboards.storyboardNumber)
      .all()
  }
}

export function buildPipelineAgentStageContext(
  episodeId: number,
  agentType: 'script_rewriter' | 'extractor' | 'voice_assigner' | 'storyboard_breaker',
) {
  const context: {
    inputSnapshot: Record<string, unknown>
    agentOptions?: { storyboardVersionId?: number | null }
    storyboardVersionId?: number | null
  } = {
    inputSnapshot: { agent_type: agentType },
    storyboardVersionId: null,
  }
  const activeEpisode = getActiveEpisode(episodeId)
  if (activeEpisode && shouldRecordPromptSourceEvidence(agentType)) {
    context.inputSnapshot.prompt_source_evidence = buildAgentPromptSourceEvidence(
      agentType,
      episodeId,
      activeEpisode.dramaId,
    )
  }

  if (agentType === 'storyboard_breaker') {
    if (!activeEpisode) return context
    const storyboardVersion = ensureEpisodeStoryboardVersion(episodeId)
    context.storyboardVersionId = storyboardVersion.id
    context.agentOptions = { storyboardVersionId: storyboardVersion.id }
    context.inputSnapshot.storyboard_version_id = storyboardVersion.id
  }

  return context
}

async function runAgentStage(episodeId: number, dramaId: number, stageType: EpisodeStageType, agentType: 'script_rewriter' | 'extractor' | 'voice_assigner' | 'storyboard_breaker') {
  const activeEpisode = getActiveEpisode(episodeId)
  if (!activeEpisode || activeEpisode.dramaId !== dramaId) throw new Error('Episode not found')
  const stageContext = buildPipelineAgentStageContext(episodeId, agentType)
  if (agentType === 'script_rewriter') {
    const instructions = '请读取剧本并改写为格式化剧本，然后保存'
    stageContext.inputSnapshot.prompt_source_evidence = buildAgentPromptSourceEvidence(agentType, episodeId, dramaId, {
      userInstruction: instructions,
    })
    markEpisodeStageStatus(episodeId, stageType, 'processing', { inputSnapshot: stageContext.inputSnapshot })
    const result = await runScriptRewriteDirect({
      episodeId,
      dramaId,
      instructions,
    })
    const toolNames = collectToolNames(result.toolCalls || [], result.toolResults || [])
    assertAgentStagePersistedOutput({ agentType, episodeId, toolNames })
    markEpisodeStageStatus(episodeId, stageType, 'completed', {
      verificationStatus: 'passed',
      verificationReport: {
        prompt_source_evidence: result.promptSourceEvidence,
        current_run_attempted: true,
        current_run_succeeded: true,
      },
      outputSnapshot: {
        text: result.text || '',
        prompt_source_evidence: result.promptSourceEvidence,
        agent_execution: {
          agent_type: agentType,
          current_run_attempted: true,
          current_run_succeeded: true,
          artifact_readiness_source: 'current_agent_run',
        },
      },
    })
    return
  }

  if (agentType === 'extractor') {
    const instructions = '请从剧本中提取所有角色、场景和道具信息；同名/已确认别名且形象状态不冲突时复用，冲突时记录待处理'
    stageContext.inputSnapshot.prompt_source_evidence = buildAgentPromptSourceEvidence(agentType, episodeId, dramaId, {
      userInstruction: instructions,
    })
    markEpisodeStageStatus(episodeId, stageType, 'processing', { inputSnapshot: stageContext.inputSnapshot })
    const result = await runExtractorStructured({
      episodeId,
      dramaId,
      instructions,
    })
    const toolNames = collectToolNames(result.toolCalls || [], result.toolResults || [])
    assertAgentStagePersistedOutput({
      agentType,
      episodeId,
      toolNames,
      extractionVerification: result.extractorVerification,
    })
    markEpisodeStageStatus(episodeId, stageType, 'completed', {
      verificationStatus: 'passed',
      verificationReport: {
        prompt_source_evidence: result.promptSourceEvidence,
        current_run_attempted: true,
        current_run_succeeded: true,
      },
      outputSnapshot: {
        text: result.text || '',
        tool_calls: result.toolCalls || [],
        tool_results: result.toolResults || [],
        prompt_source_evidence: result.promptSourceEvidence,
        agent_execution: {
          agent_type: agentType,
          current_run_attempted: true,
          current_run_succeeded: true,
          artifact_readiness_source: 'current_agent_run',
        },
        extractor_verification: result.extractorVerification,
      },
    })
    return
  }

  if (agentType === 'storyboard_breaker') {
    const instructions = FRESH_BREAKDOWN_USER_INSTRUCTION
    stageContext.inputSnapshot.prompt_source_evidence = buildAgentPromptSourceEvidence(agentType, episodeId, dramaId, {
      userInstruction: instructions,
    })
    markEpisodeStageStatus(episodeId, stageType, 'processing', { inputSnapshot: stageContext.inputSnapshot })
    const result = await runStoryboardStructured({
      episodeId,
      dramaId,
      storyboardVersionId: stageContext.storyboardVersionId,
      instructions,
    })
    assertStoryboardVerificationComplete(result.storyboardVerification)
    markEpisodeStageStatus(episodeId, stageType, 'completed', {
      verificationStatus: 'passed',
      verificationReport: {
        prompt_source_evidence: result.promptSourceEvidence,
        current_run_attempted: true,
        current_run_succeeded: true,
        storyboard_verification: result.storyboardVerification,
      },
      outputSnapshot: {
        text: result.text || '',
        tool_calls: result.toolCalls || [],
        tool_results: result.toolResults || [],
        prompt_source_evidence: result.promptSourceEvidence,
        agent_execution: {
          agent_type: agentType,
          current_run_attempted: true,
          current_run_succeeded: true,
          artifact_readiness_source: 'current_agent_run',
        },
        storyboard_version_id: result.storyboardVersionId || stageContext.storyboardVersionId,
        storyboard_verification: result.storyboardVerification,
      },
    })
    return
  }

  const agent = createAgent(agentType, episodeId, dramaId, stageContext.agentOptions)
  if (!agent) throw new Error(`Agent not found: ${agentType}`)
  let message = ''
  if (agentType === 'voice_assigner') message = '请为所有角色分配合适的音色'
  const promptSourceEvidence = shouldRecordPromptSourceEvidence(agentType)
    ? buildAgentPromptSourceEvidence(agentType, episodeId, dramaId, { userInstruction: message })
    : null
  if (promptSourceEvidence) {
    stageContext.inputSnapshot.prompt_source_evidence = promptSourceEvidence
  }
  markEpisodeStageStatus(episodeId, stageType, 'processing', { inputSnapshot: stageContext.inputSnapshot })
  const stepToolCalls: any[] = []
  const stepToolResults: any[] = []
  const result = await agent.generate([{ role: 'user', content: message }], {
    maxSteps: 20,
    onStepFinish: ({ toolCalls, toolResults }: any) => {
      if (Array.isArray(toolCalls)) stepToolCalls.push(...toolCalls)
      if (Array.isArray(toolResults)) stepToolResults.push(...toolResults)
    },
  })
  const toolNames = collectToolNames(result.toolCalls || [], result.toolResults || [], stepToolCalls, stepToolResults)
  assertAgentStagePersistedOutput({ agentType, episodeId, toolNames })
  const outputSnapshot: Record<string, unknown> = { text: result.text || '' }
  if (promptSourceEvidence) {
    outputSnapshot.prompt_source_evidence = promptSourceEvidence
  }
  outputSnapshot.agent_execution = {
    agent_type: agentType,
    current_run_attempted: true,
    current_run_succeeded: true,
    artifact_readiness_source: 'current_agent_run',
  }
  if (stageContext.storyboardVersionId != null) {
    outputSnapshot.storyboard_version_id = stageContext.storyboardVersionId
  }
  markEpisodeStageStatus(episodeId, stageType, 'completed', {
    ...(promptSourceEvidence ? {
      verificationStatus: 'passed',
      verificationReport: {
        prompt_source_evidence: promptSourceEvidence,
        current_run_attempted: true,
        current_run_succeeded: true,
      },
    } : {}),
    outputSnapshot,
  })
}

async function runDubbingStage(episodeId: number, dramaId: number) {
  const activeEpisode = getActiveEpisode(episodeId)
  if (!activeEpisode || activeEpisode.dramaId !== dramaId) throw new Error('Episode not found')
  const { storyboardVersionId, storyboards } = listPipelineStoryboards(episodeId)
  markEpisodeStageStatus(episodeId, 'dubbing', 'processing', {
    inputSnapshot: { storyboard_version_id: storyboardVersionId },
  })
  const needsAudio = storyboards.some((storyboard) => {
    const parsed = parseDialogueForTTS(storyboard.dialogue)
    return !parsed.ignorable && !storyboard.ttsAudioUrl
  })
  const skipReason = needsAudio ? pipelineDubbingSkipReason(episodeId) : ''
  if (skipReason) {
    markEpisodeStageStatus(episodeId, 'dubbing', 'completed', {
      outputSnapshot: {
        storyboard_version_id: storyboardVersionId,
        count: 0,
        skipped: true,
        reason: skipReason,
      },
    })
    return
  }
  for (const storyboard of storyboards) {
    const currentEpisode = getActiveEpisode(episodeId)
    if (!currentEpisode || currentEpisode.dramaId !== dramaId) throw new Error('Episode not found')
    const parsed = parseDialogueForTTS(storyboard.dialogue)
    if (parsed.ignorable || storyboard.ttsAudioUrl) continue
    let voiceId = 'alloy'
    if (parsed.speaker && !/^(旁白|画外音|narrator)$/i.test(parsed.speaker)) {
      const resolvedVoiceStyle = resolveDramaCharacterVoiceStyle({
        dramaId,
        speaker: parsed.speaker,
      })
      if (resolvedVoiceStyle) voiceId = resolvedVoiceStyle
    }
    const ttsPath = await generateTTS({ text: parsed.pureText, voice: voiceId, configId: currentEpisode.audioConfigId || null })
    requireStoryboardsInActiveVersion([storyboard.id])
    db.update(schema.storyboards).set({ ttsAudioUrl: ttsPath }).where(eq(schema.storyboards.id, storyboard.id)).run()
    invalidateStoryboardOutputs(storyboard.id, {
      resetCompose: true,
      reason: `Storyboard ${storyboard.id} TTS generated by pipeline; composed and merged outputs invalidated`,
    })
  }
  markEpisodeStageStatus(episodeId, 'dubbing', 'completed', {
    outputSnapshot: { storyboard_version_id: storyboardVersionId, count: storyboards.length },
  })
}

async function runPipelineSegmentPrep(episodeId: number, dramaId: number) {
  const activeEpisode = getActiveEpisode(episodeId)
  if (!activeEpisode || activeEpisode.dramaId !== dramaId) throw new Error('Episode not found')
  const storyboardVersionId = resolvePipelineStoryboardVersionId(episodeId)
  if (!storyboardVersionId) throw new Error('请先完成镜头拆解')
  const lockedVersion = lockEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  return preparePipelineSegments({
    episodeId,
    storyboardVersionId: lockedVersion.id,
  })
}

export async function __runSegmentPrepStage_FOR_TESTS(episodeId: number, dramaId: number) {
  return runPipelineSegmentPrep(episodeId, dramaId)
}

async function runShotFramesStage(episodeId: number, dramaId: number) {
  const activeEpisode = getActiveEpisode(episodeId)
  if (!activeEpisode || activeEpisode.dramaId !== dramaId) throw new Error('Episode not found')
  const segmentPrep = await runPipelineSegmentPrep(episodeId, dramaId)
  const { storyboardVersionId, storyboards } = listPipelineStoryboards(episodeId)
  markEpisodeStageStatus(episodeId, 'shot_frames', 'processing', {
    inputSnapshot: {
      storyboard_version_id: storyboardVersionId,
      segment_prep: segmentPrep,
    },
  })
  const targetIds = storyboards.filter(item => !item.composedImage).map(item => item.id)
  for (const storyboardId of targetIds) {
    const currentEpisode = getActiveEpisode(episodeId)
    if (!currentEpisode || currentEpisode.dramaId !== dramaId) throw new Error('Episode not found')
    const imageConfig = currentEpisode.imageConfigId != null ? getConfigById(currentEpisode.imageConfigId) : null
    const promptResult = buildProductionPrompt({
      action: 'storyboard_image',
      dramaId,
      provider: imageConfig?.provider || null,
      input: { storyboardId, frameType: 'storyboard_3x3' },
    })
    const prompt = promptResult.finalPrompt
    await generateImage({
      storyboardId,
      dramaId,
      episodeId,
      prompt,
      promptSourceEvidence: promptResult.promptSourceEvidence,
      frameType: 'storyboard_3x3',
      referenceImages: collectStoryboardReferenceImages(storyboardId, prompt),
      configId: currentEpisode.imageConfigId ?? undefined,
    })
  }

  for (let i = 0; i < __getShotFramesStageWaitAttempts_FOR_TESTS(); i++) {
    const currentEpisode = getActiveEpisode(episodeId)
    if (!currentEpisode || currentEpisode.dramaId !== dramaId) throw new Error('Episode not found')
    await sleep(3000)
    const rows = listPipelineStoryboards(episodeId).storyboards
    if (rows.length > 0 && rows.every(item => !!item.composedImage)) {
      markEpisodeStageStatus(episodeId, 'shot_frames', 'completed', {
        outputSnapshot: { storyboard_version_id: storyboardVersionId, count: targetIds.length },
      })
      return
    }

    const failedRows = db.select().from(schema.imageGenerations)
      .where(and(
        eq(schema.imageGenerations.status, 'failed'),
        inArray(schema.imageGenerations.storyboardId, targetIds),
      ))
      .all()
      .sort((a, b) => b.id - a.id)

    if (failedRows.length) {
      const latestFailureByStoryboard = new Map<number, typeof failedRows[number]>()
      for (const row of failedRows) {
        if (!row.storyboardId || latestFailureByStoryboard.has(row.storyboardId)) continue
        latestFailureByStoryboard.set(row.storyboardId, row)
      }
      const blockedStoryboard = rows.find(item => !item.composedImage && latestFailureByStoryboard.has(item.id))
      if (blockedStoryboard) {
        const failure = latestFailureByStoryboard.get(blockedStoryboard.id)
        throw new Error(`镜头 #${blockedStoryboard.storyboardNumber} 故事板图生成失败：${failure?.errorMsg || 'unknown error'}`)
      }
    }
  }

  throw new Error('storyboard image stage timeout')
}

async function runVideoStage(episodeId: number, dramaId: number) {
  const activeEpisode = getActiveEpisode(episodeId)
  if (!activeEpisode || activeEpisode.dramaId !== dramaId) throw new Error('Episode not found')
  const { storyboardVersionId, storyboards } = listPipelineStoryboards(episodeId)
  const runningTask = getRunningQueueTask(dramaId)
  const pipelineQueueTaskId = runningTask?.episodeId === episodeId ? runningTask.id : null
  markEpisodeStageStatus(episodeId, 'video_generation', 'processing', {
    inputSnapshot: { storyboard_version_id: storyboardVersionId },
  })
  const videoConfig = activeEpisode.videoConfigId != null ? getConfigById(activeEpisode.videoConfigId) : null
  const videoDefaults = getProviderProfile(videoConfig?.protocol || videoConfig?.provider)?.videoDefaults
  const targetIds = storyboards.filter(item => !item.videoUrl).map(item => item.id)
  const generationIds: number[] = []
  for (const storyboardId of targetIds) {
    assertPipelineTaskStillRunning(pipelineQueueTaskId, episodeId, dramaId)
    const currentEpisode = getActiveEpisode(episodeId)
    if (!currentEpisode || currentEpisode.dramaId !== dramaId) throw new Error('Episode not found')
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    const promptResult = buildProductionPrompt({
      action: 'video_prompt',
      dramaId,
      provider: videoConfig?.provider || null,
      model: videoConfig?.model || null,
      input: { storyboardId },
    })
    const prompt = promptResult.finalPrompt
    const referenceState = buildStoryboardReferenceAssetsByPrompt(storyboardId, prompt)
    const params: GenerateVideoParams = {
      storyboardId,
      storyboardVersionId,
      pipelineQueueTaskId,
      dramaId,
      episodeId,
      prompt,
      promptSourceEvidence: promptResult.promptSourceEvidence,
      duration: normalizeStoryboardDuration(episodeId, storyboard.videoDuration || storyboard.duration, 5),
      aspectRatio: currentEpisode.videoAspectRatio || undefined,
      resolution: currentEpisode.videoResolution || undefined,
      configId: currentEpisode.videoConfigId ?? undefined,
    }
    if (videoDefaults?.referenceMode === 'all_in_one') {
      const allImageRefs = [
        ...referenceState.assets.map((asset) => asset.imageUrl),
        storyboard?.composedImage || '',
      ].filter((item, index, list) => !!item && list.indexOf(item) === index)
      Object.assign(params, {
        referenceMode: 'all_in_one',
        referenceImageUrls: allImageRefs,
      })
    } else {
      Object.assign(params, {
        referenceMode: referenceState.assets.length === 1 ? 'single' : (referenceState.assets.length ? 'multiple' : 'none'),
        referenceImageUrls: referenceState.assets.map((asset) => asset.imageUrl),
        imageUrl: referenceState.assets[0]?.imageUrl || undefined,
      })
    }
    generationIds.push(await generateVideo(params))
  }
  if (!generationIds.length) {
    assertPipelineTaskStillRunning(pipelineQueueTaskId, episodeId, dramaId)
    markEpisodeStageStatus(episodeId, 'video_generation', 'completed', {
      outputSnapshot: { storyboard_version_id: storyboardVersionId, count: 0 },
    })
    return
  }
  const completed = await waitForCondition(() => {
    assertPipelineTaskStillRunning(pipelineQueueTaskId, episodeId, dramaId)
    const currentEpisode = getActiveEpisode(episodeId)
    if (!currentEpisode || currentEpisode.dramaId !== dramaId) return false
    const rows = db.select().from(schema.videoGenerations)
      .where(inArray(schema.videoGenerations.id, generationIds))
      .all()
    return rows.length === generationIds.length
      && rows.every(item => item.status === 'completed' || item.status === 'failed')
  }, __getVideoStageWaitAttempts_FOR_TESTS(), 4000)
  if (!completed) throw new Error('video_generation stage timeout')
  const finishedRows = db.select().from(schema.videoGenerations)
    .where(inArray(schema.videoGenerations.id, generationIds))
    .all()
  const failedRows = finishedRows.filter(item => item.status === 'failed')
  if (failedRows.length) {
    throw new Error(failedRows[0].errorMsg || 'video_generation stage failed')
  }
  const unappliedRows = finishedRows.filter(item => item.status === 'completed' && String(item.errorMsg || '').trim())
  if (unappliedRows.length) {
    throw new Error(unappliedRows[0].errorMsg || 'video_generation stage kept history without applying current targets')
  }
  assertPipelineTaskStillRunning(pipelineQueueTaskId, episodeId, dramaId)
  markEpisodeStageStatus(episodeId, 'video_generation', 'completed', {
    outputSnapshot: { storyboard_version_id: storyboardVersionId, count: targetIds.length },
  })
}

async function runComposeStage(episodeId: number) {
  if (!getActiveEpisode(episodeId)) throw new Error('Episode not found')
  const { storyboardVersionId, storyboards } = listPipelineStoryboards(episodeId)
  markEpisodeStageStatus(episodeId, 'compose', 'processing', {
    inputSnapshot: { storyboard_version_id: storyboardVersionId },
  })
  for (const storyboard of storyboards) {
    if (!getActiveEpisode(episodeId)) throw new Error('Episode not found')
    if (!storyboard.videoUrl || storyboard.composedVideoUrl) continue
    await composeStoryboard(storyboard.id)
  }
  markEpisodeStageStatus(episodeId, 'compose', 'completed', {
    outputSnapshot: { storyboard_version_id: storyboardVersionId, count: storyboards.length },
  })
}

async function runMergeStage(episodeId: number, dramaId: number) {
  const activeEpisode = getActiveEpisode(episodeId)
  if (!activeEpisode || activeEpisode.dramaId !== dramaId) throw new Error('Episode not found')
  const storyboardVersionId = resolvePipelineStoryboardVersionId(episodeId)
  markEpisodeStageStatus(episodeId, 'merge', 'processing', {
    inputSnapshot: { storyboard_version_id: storyboardVersionId },
  })
  const mergeId = await mergeEpisodeVideos(episodeId, dramaId, storyboardVersionId)
  const completed = await waitForCondition(() => {
    const currentEpisode = getActiveEpisode(episodeId)
    if (!currentEpisode || currentEpisode.dramaId !== dramaId) return false
    const rows = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id, mergeId)).all()
    const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
    return rows[0]?.status === 'completed'
      && !!rows[0]?.mergedUrl
      && episode?.videoUrl === rows[0].mergedUrl
  }, 120, 3000)
  if (!completed) {
    const rows = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id, mergeId)).all()
    if (rows[0]?.status === 'completed' && rows[0]?.mergedUrl) {
      throw new Error('整集拼接结果已过期，已保留历史但未写回当前集')
    }
  }
  if (!completed) throw new Error('merge stage timeout')
}

async function processRunningEpisode(dramaId: number, episodeId: number) {
  while (true) {
    if (!getActiveDrama(dramaId)) {
      cancelDeletedProjectTask(dramaId, episodeId)
      return
    }
    const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
    if (!snapshot) return
    if (snapshot.episode_status === 'completed' || snapshot.episode_status === 'failed' || snapshot.episode_status === 'paused') return
    const stage = snapshot.current_stage as EpisodeStageType
    const episode = getActiveEpisode(episodeId)
    if (!episode) return

    try {
      if (stage === 'raw_content') {
        failEpisodeQueue(episodeId, 'Episode missing raw content')
        return
      }
      if (stage === 'script_rewrite') await runAgentStage(episodeId, episode.dramaId, 'script_rewrite', 'script_rewriter')
      else if (stage === 'extract_assets') await runAgentStage(episodeId, episode.dramaId, 'extract_assets', 'extractor')
      else if (stage === 'voice_assignment') await runAgentStage(episodeId, episode.dramaId, 'voice_assignment', 'voice_assigner')
      else if (stage === 'storyboard') await runAgentStage(episodeId, episode.dramaId, 'storyboard', 'storyboard_breaker')
      else if (stage === 'dubbing') await runDubbingStage(episodeId, episode.dramaId)
      else if (stage === 'shot_frames') await runShotFramesStage(episodeId, episode.dramaId)
      else if (stage === 'video_generation') await runVideoStage(episodeId, episode.dramaId)
      else if (stage === 'compose') await runComposeStage(episodeId)
      else if (stage === 'merge') {
        await runMergeStage(episodeId, episode.dramaId)
        return
      } else {
        return
      }
	    } catch (error: any) {
	      if (error instanceof PipelineTaskStoppedError) return
	      failEpisodeQueue(episodeId, error?.message || `${stage} failed`)
      const storyboardDiagnostics = stage === 'storyboard'
        ? getStoryboardStructuredFailureDiagnostics(error)
        : []
      markEpisodeStageStatus(episodeId, stage, 'failed', {
        errorMessage: error?.message || `${stage} failed`,
        outputSnapshot: {
          message: error?.message || `${stage} failed`,
          ...(storyboardDiagnostics.length ? { storyboard_structured_failures: storyboardDiagnostics } : {}),
        },
      })
      return
    }
  }
}

export function kickDramaQueueProcessor(dramaId: number) {
  if (activeDramaProcessors.has(dramaId)) return
  activeDramaProcessors.add(dramaId)
  void (async () => {
    try {
      while (true) {
        const runningTask = getRunningQueueTask(dramaId)
        if (!runningTask) break
        await processRunningEpisode(dramaId, runningTask.episodeId)
        const nextTask = getRunningQueueTask(dramaId)
        if (!nextTask || nextTask.episodeId === runningTask.episodeId) break
      }
    } finally {
      activeDramaProcessors.delete(dramaId)
      const nextTask = getRunningQueueTask(dramaId)
      if (nextTask) kickDramaQueueProcessor(dramaId)
    }
  })()
}

export function recoverStuckEpisodePipelineTasks(options: { olderThanMs?: number } = {}) {
  const olderThanMs = Number(options.olderThanMs ?? STUCK_QUEUE_TASK_RECOVERY_MS)
  const cutoff = new Date(Date.now() - olderThanMs).toISOString()
  const cutoffMs = Date.parse(cutoff)
  const ts = new Date().toISOString()
  const rows = db.select().from(schema.episodeQueueTasks)
    .where(and(
      eq(schema.episodeQueueTasks.status, 'running'),
      lt(schema.episodeQueueTasks.startedAt, cutoff),
    ))
    .all()

  for (const task of rows) {
    db.update(schema.episodeQueueTasks)
      .set({
        status: 'failed',
        errorMessage: STARTUP_RECOVERY_MESSAGE,
        completedAt: ts,
      })
      .where(eq(schema.episodeQueueTasks.id, task.id))
      .run()
    db.update(schema.episodes)
      .set({ status: 'failed', updatedAt: ts })
      .where(eq(schema.episodes.id, task.episodeId))
      .run()
    if (task.currentStage) {
      db.update(schema.episodeStageRuns)
        .set({
          status: 'failed',
          errorMessage: STARTUP_RECOVERY_MESSAGE,
          outputSnapshot: JSON.stringify({ message: STARTUP_RECOVERY_MESSAGE, queue_task_id: task.id }),
          updatedAt: ts,
          completedAt: ts,
        })
        .where(and(
          eq(schema.episodeStageRuns.episodeId, task.episodeId),
          eq(schema.episodeStageRuns.stageType, task.currentStage),
          eq(schema.episodeStageRuns.status, 'processing'),
        ))
        .run()
    }
  }

  const activeQueueTasks = db.select().from(schema.episodeQueueTasks)
    .where(inArray(schema.episodeQueueTasks.status, ['waiting', 'running']))
    .all()
  const activeQueueEpisodeIds = new Set(activeQueueTasks.map(task => task.episodeId))

  const staleStageCandidates = db.select().from(schema.episodeStageRuns)
    .where(inArray(schema.episodeStageRuns.status, ['processing', 'verifying']))
    .all()
    .filter((run) => {
      if (activeQueueEpisodeIds.has(run.episodeId)) return false
      const startedAtMs = Date.parse(String(run.startedAt || run.updatedAt || ''))
      return Number.isFinite(startedAtMs) && startedAtMs < cutoffMs
    })

  for (const episodeId of new Set(staleStageCandidates.map(run => run.episodeId))) {
    syncEpisodeStageRuns(episodeId)
  }

  const stageRows = staleStageCandidates.length
    ? db.select().from(schema.episodeStageRuns)
      .where(inArray(schema.episodeStageRuns.id, staleStageCandidates.map(run => run.id)))
      .all()
      .filter(run => run.status === 'processing' || run.status === 'verifying')
    : []

  for (const run of stageRows) {
    db.update(schema.episodeStageRuns)
      .set({
        status: 'failed',
        errorMessage: STARTUP_RECOVERY_MESSAGE,
        outputSnapshot: JSON.stringify({
          message: STARTUP_RECOVERY_MESSAGE,
          stage_run_id: run.id,
          standalone_stage_recovery: true,
        }),
        updatedAt: ts,
        completedAt: ts,
      })
      .where(eq(schema.episodeStageRuns.id, run.id))
      .run()
    db.update(schema.episodes)
      .set({ status: 'failed', updatedAt: ts })
      .where(eq(schema.episodes.id, run.episodeId))
      .run()
  }

  return {
    recovered: rows.length + stageRows.length,
    ids: rows.map(item => item.id),
    stageRunIds: stageRows.map(item => item.id),
  }
}
