import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { listCanonicalEpisodeAssets } from './asset-library-read-bridge.js'
import { refreshAssetLibraryOccurrencesAfterLegacyWrite } from './asset-library-sync.js'
import { resolveEpisodeStoryboardVersion } from './storyboard-versions.js'
import { archiveEpisodeVideoMerges } from './video-artifacts.js'
import { getActiveDrama, getActiveEpisode } from './production-guards.js'
import { clearCanonicalCharacterVoice } from './canonical-asset-service.js'
import { getAudioConfigById } from './ai.js'
import { markEpisodeStoryboardVersionSegmentsOutdated } from './segment-arrangement-validity.js'

export const EPISODE_STAGE_ORDER = [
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

export type EpisodeStageType = typeof EPISODE_STAGE_ORDER[number]
export type EpisodeStageStatus = 'pending' | 'processing' | 'verifying' | 'completed' | 'failed' | 'skipped'
export type QueueTaskStatus = 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled'

type StageSnapshot = Record<string, unknown> | null | undefined

const STAGE_LABELS: Record<EpisodeStageType, string> = {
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
export const AUDIO_PROVIDER_UNAVAILABLE_MESSAGE = '音频 provider 未启用，批量流水线已跳过配音阶段'

type QueueTaskRow = typeof schema.episodeQueueTasks.$inferSelect
type StageRunRow = typeof schema.episodeStageRuns.$inferSelect
type StageViewRow = {
  id: number
  stageType: string
  status: EpisodeStageStatus
  retryCount: number
  errorMessage: string | null
  verificationStatus: string | null
  verificationReport: any
  inputSnapshot: any
  outputSnapshot: any
  startedAt: string | null
  completedAt: string | null
}

type StageSummaryRow = Pick<
  StageViewRow,
  'id' | 'stageType' | 'status' | 'retryCount' | 'errorMessage' | 'verificationStatus' | 'startedAt' | 'completedAt'
>

function encodeSnapshot(value: StageSnapshot) {
  if (value == null) return null
  return JSON.stringify(value)
}

function decodeSnapshot(value?: string | null) {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return { raw: value }
  }
}

function parseDialogueForTTSNeed(dialogue?: string | null) {
  const raw = dialogue?.trim() || ''
  if (!raw) return false
  const speakerMatch = raw.match(/^(.+?)[:：]/)
  const speaker = speakerMatch ? speakerMatch[1].replace(/[（(].+?[)）]/g, '').trim() : ''
  const pureText = raw.replace(/^.+?[:：]\s*/, '').replace(/[（(].+?[)）]/g, '').trim()
  if (!!speaker && /^(环境音|环境声|音效|效果音|sfx|sound ?effect|bgm|背景音|背景音乐|ambient)$/i.test(speaker)) return false
  return !!pureText && !/^(无|无对白|无台词|无旁白|无需配音|无需对白|none|null|n\/a|na|环境音|环境声|音效|效果音|纯音效|纯环境音|只有环境音|仅环境音|背景音|背景音乐|bgm|sfx|ambient)$/i.test(pureText)
}

function hasUsableAudioConfig(configId?: number | null) {
  try {
    const config = getAudioConfigById(configId)
    return Boolean(config.apiKey && config.baseUrl && config.model && config.protocol)
  } catch {
    return false
  }
}

export function pipelineDubbingSkipReason(episodeId: number, requestedStoryboardVersionId?: number | null) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) return ''
  const stageRuns = listEpisodeStageRuns(episodeId)
  const storyboardVersionId = resolveGovernanceStoryboardVersionId(episodeId, stageRuns, requestedStoryboardVersionId)
  const storyboards = getEpisodeStoryboards(episodeId, storyboardVersionId)
  const needsAudio = storyboards.some(item => parseDialogueForTTSNeed(item.dialogue) && !item.ttsAudioUrl)
  if (!needsAudio) return ''
  return hasUsableAudioConfig(episode.audioConfigId || null) ? '' : AUDIO_PROVIDER_UNAVAILABLE_MESSAGE
}

export function pipelineScriptRewriteSkipReason(episodeId: number, requestedStoryboardVersionId?: number | null) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) return ''
  if ((episode.scriptContent || '').trim()) return ''
  if (!(episode.content || '').trim()) return ''
  const stageRuns = listEpisodeStageRuns(episodeId)
  const storyboardVersionId = resolveGovernanceStoryboardVersionId(episodeId, stageRuns, requestedStoryboardVersionId)
  const storyboards = getEpisodeStoryboards(episodeId, storyboardVersionId)
  return storyboards.length > 0 ? '已直接使用原始剧本完成分镜，AI 改写阶段跳过。' : ''
}

function extractSnapshotStoryboardVersionId(snapshot: any) {
  const parsed = Number(snapshot?.storyboard_version_id || 0)
  return parsed || null
}

function extractSnapshotStoryboardVersionIdFromText(value?: string | null) {
  if (!value) return null
  const match = value.match(/["']storyboard_version_id["']\s*:\s*(\d+)/)
    || value.match(/["']storyboardVersionId["']\s*:\s*(\d+)/)
  if (match) {
    const parsed = Number(match[1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  if (value.length > 4096) return null
  return extractSnapshotStoryboardVersionId(decodeSnapshot(value))
}

function extractRunStoryboardVersionId(run?: StageRunRow | null) {
  if (!run) return null
  return extractSnapshotStoryboardVersionIdFromText(run.inputSnapshot)
    || extractSnapshotStoryboardVersionIdFromText(run.outputSnapshot)
    || null
}

function listActiveEpisodeIdsForDrama(dramaId: number) {
  if (!getActiveDrama(dramaId)) return []
  return db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .all()
    .map(item => item.id)
}

function isStoryboardScopedStage(stageType: EpisodeStageType) {
  return stageType === 'storyboard'
    || stageType === 'shot_frames'
    || stageType === 'video_generation'
    || stageType === 'compose'
    || stageType === 'merge'
}

function isAgentExecutionStage(stageType: EpisodeStageType) {
  return stageType === 'script_rewrite'
    || stageType === 'extract_assets'
    || stageType === 'voice_assignment'
    || stageType === 'storyboard'
}

const MEDIA_PRODUCTION_PREREQUISITE_STAGES: EpisodeStageType[] = [
  'raw_content',
  'script_rewrite',
  'extract_assets',
  'storyboard',
]

function stageLabel(stageType?: string | null) {
  return STAGE_LABELS[stageType as EpisodeStageType] || String(stageType || '前置阶段')
}

function failedPrerequisiteForStage(stageType: EpisodeStageType, stageRuns: StageRunRow[]) {
  const stageIndex = EPISODE_STAGE_ORDER.indexOf(stageType)
  if (stageIndex <= 0) return null
  return stageRuns.find((run) => {
    const runStage = run.stageType as EpisodeStageType
    const runIndex = EPISODE_STAGE_ORDER.indexOf(runStage)
    return runIndex >= 0 && runIndex < stageIndex && run.status === 'failed'
  }) || null
}

export function getEpisodeMediaProductionBlocker(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return null
  const stageRuns = ensureEpisodeStageRuns(episodeId)
  return stageRuns.find((run) => (
    MEDIA_PRODUCTION_PREREQUISITE_STAGES.includes(run.stageType as EpisodeStageType)
    && (run.status === 'failed' || run.status === 'processing' || run.status === 'verifying')
  )) || null
}

export function mediaProductionBlockMessage(blocker?: { stageType?: string | null; status?: string | null } | null) {
  const label = stageLabel(blocker?.stageType)
  const status = String(blocker?.status || '').trim()
  if (status === 'processing' || status === 'verifying') {
    return `${label}仍在处理中，不能继续媒体生产，请等待完成后再操作。`
  }
  return `${label}失败，不能继续媒体生产，请先修复或重试${label}。`
}

export function assertEpisodeMediaProductionAllowed(episodeId?: number | null) {
  if (!episodeId) return
  const blocker = getEpisodeMediaProductionBlocker(episodeId)
  if (blocker) throw new Error(mediaProductionBlockMessage(blocker))
}

function shouldInferStageCompleted(
  stageType: EpisodeStageType,
  run: StageRunRow,
  stageRuns: StageRunRow[],
  completionMap: Record<EpisodeStageType, boolean>,
) {
  if (!completionMap[stageType]) return false
  // Existing DB artifacts can still prove readiness for imported/manual data.
  // The one thing we must not do is hide an explicit agent failure behind
  // downstream/manual artifacts.
  if (isAgentExecutionStage(stageType) && run.status === 'failed') return false
  if (failedPrerequisiteForStage(stageType, stageRuns)) return false
  return true
}

function isInternalInvalidationMessage(message?: string | null) {
  return /downstream outputs invalidated/i.test(String(message || '').trim())
}

function isFailureOnlyOutputSnapshot(snapshot: any) {
  if (!snapshot || typeof snapshot !== 'object') return false
  const hasFailureMessage = !!String(snapshot.message || snapshot.error || '').trim()
  const hasSuccessPayload = !!snapshot.text
    || Array.isArray(snapshot.tool_calls)
    || Array.isArray(snapshot.tool_results)
    || snapshot.merge_id != null
    || snapshot.merged_url
    || snapshot.count != null
    || snapshot.duration != null
  return hasFailureMessage && !hasSuccessPayload
}

function isFailureOnlyOutputSnapshotText(value?: string | null) {
  if (!value) return false
  if (value.length > 4096) return false
  return isFailureOnlyOutputSnapshot(decodeSnapshot(value))
}

function buildInferredReadinessSnapshot(
  stageType: EpisodeStageType,
  episodeId: number,
  stageRuns: StageRunRow[],
  storyboardVersionId?: number | null,
) {
  return {
    stage_type: stageType,
    episode_id: episodeId,
    inferred_readiness: true,
    artifact_readiness_source: 'existing_artifacts',
    current_run_attempted: false,
    current_run_succeeded: false,
    storyboard_version_id: isStoryboardScopedStage(stageType)
      ? resolveGovernanceStoryboardVersionId(episodeId, stageRuns, storyboardVersionId)
      : undefined,
  }
}

export function resolveGovernanceStoryboardVersionId(
  episodeId: number,
  stageRuns: StageRunRow[],
  requestedStoryboardVersionId?: number | null,
) {
  if (requestedStoryboardVersionId != null) {
    return resolveEpisodeStoryboardVersion(episodeId, requestedStoryboardVersionId)?.id || null
  }

  const storyboardStageRun = stageRuns.find(item => item.stageType === 'storyboard') || null
  const stageStoryboardVersionId = extractRunStoryboardVersionId(storyboardStageRun)
  return resolveEpisodeStoryboardVersion(episodeId, stageStoryboardVersionId)?.id || null
}

function latestQueueTaskForEpisode(episodeId: number) {
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId)).all()
  if (!episode || episode.deletedAt) return null
  if (!getActiveDrama(episode.dramaId)) return null
  return db.select().from(schema.episodeQueueTasks)
    .where(and(
      eq(schema.episodeQueueTasks.episodeId, episodeId),
      eq(schema.episodeQueueTasks.dramaId, episode.dramaId),
    ))
    .orderBy(desc(schema.episodeQueueTasks.id))
    .all()[0] || null
}

function latestActiveQueueTaskForEpisode(episodeId: number) {
  const task = latestQueueTaskForEpisode(episodeId)
  if (!task) return null
  if (task.status === 'waiting' || task.status === 'running') return task
  return null
}

function runningQueueTaskForDrama(dramaId: number) {
  const episodeIds = listActiveEpisodeIdsForDrama(dramaId)
  if (!episodeIds.length) return null
  return db.select().from(schema.episodeQueueTasks)
    .where(and(
      eq(schema.episodeQueueTasks.dramaId, dramaId),
      eq(schema.episodeQueueTasks.status, 'running'),
      inArray(schema.episodeQueueTasks.episodeId, episodeIds),
    ))
    .orderBy(schema.episodeQueueTasks.createdAt)
    .all()[0] || null
}

function waitingQueueTasksForDrama(dramaId: number) {
  const episodeIds = listActiveEpisodeIdsForDrama(dramaId)
  if (!episodeIds.length) return []
  return db.select().from(schema.episodeQueueTasks)
    .where(and(
      eq(schema.episodeQueueTasks.dramaId, dramaId),
      eq(schema.episodeQueueTasks.status, 'waiting'),
      inArray(schema.episodeQueueTasks.episodeId, episodeIds),
    ))
    .orderBy(schema.episodeQueueTasks.createdAt)
    .all()
}

function queuePositionForTask(task: QueueTaskRow | null) {
  if (!task || task.status !== 'waiting') return null
  const waiting = waitingQueueTasksForDrama(task.dramaId)
  const index = waiting.findIndex(item => item.id === task.id)
  return index >= 0 ? index + 1 : null
}

export function ensureEpisodeStageRuns(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return []
  const ts = now()
  const existing = db.select().from(schema.episodeStageRuns)
    .where(eq(schema.episodeStageRuns.episodeId, episodeId))
    .all()
  const existingStageTypes = new Set(existing.map(item => item.stageType))
  for (const stageType of EPISODE_STAGE_ORDER) {
    if (existingStageTypes.has(stageType)) continue
    db.insert(schema.episodeStageRuns).values({
      episodeId,
      stageType,
      status: 'pending',
      verificationStatus: 'pending',
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }
  return listEpisodeStageRuns(episodeId)
}

export function listEpisodeStageRuns(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return []
  return db.select().from(schema.episodeStageRuns)
    .where(eq(schema.episodeStageRuns.episodeId, episodeId))
    .all()
    .sort((a, b) => EPISODE_STAGE_ORDER.indexOf(a.stageType as EpisodeStageType) - EPISODE_STAGE_ORDER.indexOf(b.stageType as EpisodeStageType))
}

function getEpisodeScopedLegacyCharacters(episodeId: number) {
  const canonicalCharacters = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
  const canonicalIds = canonicalCharacters.map(item => item.id)
  if (!canonicalIds.length) return []

  const linkedIdentityIds = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      inArray(schema.assetLegacyLinks.legacyId, canonicalIds),
    ))
    .all()
    .map(item => item.assetIdentityId)
  const uniqueIdentityIds = [...new Set(linkedIdentityIds)]
  const linkedCharacterIds = uniqueIdentityIds.length
    ? db.select().from(schema.assetLegacyLinks)
      .where(and(
        eq(schema.assetLegacyLinks.legacyKind, 'character'),
        inArray(schema.assetLegacyLinks.assetIdentityId, uniqueIdentityIds),
      ))
      .all()
      .map(item => item.legacyId)
    : []
  const ids = [...new Set(linkedCharacterIds.length ? linkedCharacterIds : canonicalIds)]
  return db.select().from(schema.characters)
    .where(and(
      inArray(schema.characters.id, ids),
      isNull(schema.characters.deletedAt),
    ))
    .all()
}

function getEpisodeStoryboards(episodeId: number, storyboardVersionId?: number | null) {
  const conditions = [
    eq(schema.storyboards.episodeId, episodeId),
    isNull(schema.storyboards.deletedAt),
  ]
  if (storyboardVersionId != null) {
    conditions.push(eq(schema.storyboards.storyboardVersionId, storyboardVersionId))
  }
  return db.select().from(schema.storyboards)
    .where(and(...conditions))
    .all()
}

function inferStageCompletionMap(
  episodeId: number,
  stageRuns: StageRunRow[],
  requestedStoryboardVersionId?: number | null,
) {
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  if (!episode) return null

  const chars = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
  const scenes = listCanonicalEpisodeAssets({ episodeId, kind: 'scene' })
  const props = listCanonicalEpisodeAssets({ episodeId, kind: 'prop' })
  const storyboardVersionId = resolveGovernanceStoryboardVersionId(episodeId, stageRuns, requestedStoryboardVersionId)
  const targetStoryboards = getEpisodeStoryboards(episodeId, storyboardVersionId)
  const merges = db.select().from(schema.videoMerges)
    .where(and(
      eq(schema.videoMerges.episodeId, episodeId),
      isNull(schema.videoMerges.deletedAt),
      or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, episode.dramaId))!,
      ...(storyboardVersionId == null ? [] : [eq(schema.videoMerges.storyboardVersionId, storyboardVersionId)]),
    ))
    .all()
  const latestMerge = merges[merges.length - 1] || null

  const allVoiced = chars.length === 0 || chars.every(item => !!item.voiceStyle)
  const ttsEligible = targetStoryboards.filter(item => {
    const dialogue = (item.dialogue || '').trim()
    return dialogue.length > 0
  })
  const allDubbed = ttsEligible.length === 0 || ttsEligible.every(item => !!item.ttsAudioUrl)
  const allFramed = targetStoryboards.length > 0 && targetStoryboards.every(item => !!(item.firstFrameImage || item.lastFrameImage || item.composedImage))
  const allVideoReady = targetStoryboards.length > 0 && targetStoryboards.every(item => !!item.videoUrl)
  const allComposed = targetStoryboards.length > 0 && targetStoryboards.every(item => !!item.composedVideoUrl)
  const hasRawContent = !!(episode.content || '').trim()
  const hasFormattedScript = !!(episode.scriptContent || '').trim()
  const hasExtractedAssets = chars.length > 0 || scenes.length > 0 || props.length > 0
  const scriptRewriteComplete = hasFormattedScript || (hasRawContent && targetStoryboards.length > 0)
  const storyboardComplete = (hasFormattedScript || hasRawContent) && targetStoryboards.length > 0
  // 音色 / 配音 已允许跳过；一旦进入分镜或后续视频阶段，这两步就不再阻塞治理状态。
  const voiceAssignmentComplete = hasExtractedAssets && (allVoiced || storyboardComplete)
  const dubbingComplete = storyboardComplete
  const shotFramesComplete = storyboardComplete && allFramed
  const videoComplete = shotFramesComplete && allVideoReady
  const composeComplete = videoComplete && allComposed

  return {
    raw_content: hasRawContent,
    script_rewrite: scriptRewriteComplete,
    extract_assets: hasExtractedAssets,
    voice_assignment: voiceAssignmentComplete,
    storyboard: storyboardComplete,
    dubbing: dubbingComplete,
    shot_frames: shotFramesComplete,
    video_generation: videoComplete,
    compose: composeComplete,
    merge: composeComplete && latestMerge?.status === 'completed',
  } satisfies Record<EpisodeStageType, boolean>
}

export function syncEpisodeStageRuns(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return []
  const stageRuns = ensureEpisodeStageRuns(episodeId)
  const completionMap = inferStageCompletionMap(episodeId, stageRuns)
  if (!completionMap) return []

  const ts = now()
  for (const run of stageRuns) {
    const stageType = run.stageType as EpisodeStageType
    const completed = shouldInferStageCompleted(stageType, run, stageRuns, completionMap)
    if (completed) {
      const skipReason = stageType === 'dubbing'
        ? pipelineDubbingSkipReason(episodeId)
        : (stageType === 'script_rewrite' ? pipelineScriptRewriteSkipReason(episodeId) : '')
      const outputSnapshotIsFailureOnly = isFailureOnlyOutputSnapshotText(run.outputSnapshot)
      const inferredOutputSnapshot = encodeSnapshot(buildInferredReadinessSnapshot(stageType, episodeId, stageRuns))
      db.update(schema.episodeStageRuns).set({
        status: skipReason ? 'skipped' : 'completed',
        verificationStatus: run.verificationStatus === 'failed' ? 'pending' : run.verificationStatus,
        errorMessage: null,
        outputSnapshot: skipReason
          ? encodeSnapshot({
            storyboard_version_id: resolveGovernanceStoryboardVersionId(episodeId, stageRuns),
            count: 0,
            skipped: true,
            reason: skipReason,
          })
          : (!outputSnapshotIsFailureOnly && run.outputSnapshot ? run.outputSnapshot : inferredOutputSnapshot),
        completedAt: run.completedAt || ts,
        updatedAt: ts,
      }).where(eq(schema.episodeStageRuns.id, run.id)).run()
      continue
    }

    if (run.status === 'failed' && isInternalInvalidationMessage(run.errorMessage) && isStoryboardScopedStage(stageType)) {
      db.update(schema.episodeStageRuns).set({
        status: 'pending',
        errorMessage: null,
        outputSnapshot: null,
        completedAt: null,
        updatedAt: ts,
      }).where(eq(schema.episodeStageRuns.id, run.id)).run()
      continue
    }

    if (run.status === 'processing' || run.status === 'verifying' || run.status === 'failed') {
      db.update(schema.episodeStageRuns).set({
        updatedAt: ts,
      }).where(eq(schema.episodeStageRuns.id, run.id)).run()
      continue
    }

    db.update(schema.episodeStageRuns).set({
      status: 'pending',
      completedAt: null,
      updatedAt: ts,
    }).where(eq(schema.episodeStageRuns.id, run.id)).run()
  }

  return listEpisodeStageRuns(episodeId)
}

export function markEpisodeStageStatus(
  episodeId: number,
  stageType: EpisodeStageType,
  status: EpisodeStageStatus,
  options?: {
    inputSnapshot?: StageSnapshot
    outputSnapshot?: StageSnapshot
    errorMessage?: string | null
    verificationStatus?: string
    verificationReport?: StageSnapshot
    incrementRetry?: boolean
  },
) {
  if (!getActiveEpisode(episodeId)) return null
  const ts = now()
  ensureEpisodeStageRuns(episodeId)
  const run = listEpisodeStageRuns(episodeId).find(item => item.stageType === stageType)
  if (!run) return null

  const updates: Partial<typeof schema.episodeStageRuns.$inferInsert> = {
    status,
    updatedAt: ts,
  }
  if (status === 'pending') {
    updates.startedAt = null
    updates.completedAt = null
  }
  if (status === 'processing') {
    updates.startedAt = ts
    updates.completedAt = null
  }
  if (status === 'completed' || status === 'failed' || status === 'skipped') updates.completedAt = ts
  if (options?.inputSnapshot !== undefined) updates.inputSnapshot = encodeSnapshot(options.inputSnapshot)
  if (options?.outputSnapshot !== undefined) {
    updates.outputSnapshot = encodeSnapshot(options.outputSnapshot)
  } else if ((status === 'pending' || status === 'processing') && isFailureOnlyOutputSnapshotText(run.outputSnapshot)) {
    updates.outputSnapshot = null
  } else if (status === 'completed' && (run.status === 'failed' || isFailureOnlyOutputSnapshotText(run.outputSnapshot))) {
    updates.outputSnapshot = null
  }
  if (options?.errorMessage !== undefined) updates.errorMessage = options.errorMessage
  else if (status === 'completed' || status === 'pending' || status === 'processing') updates.errorMessage = null
  if (options?.verificationStatus !== undefined) updates.verificationStatus = options.verificationStatus
  else if (status === 'pending' || status === 'processing') updates.verificationStatus = 'pending'
  if (options?.verificationReport !== undefined) updates.verificationReport = encodeSnapshot(options.verificationReport)
  else if (status === 'pending' || status === 'processing') updates.verificationReport = null
  if (options?.incrementRetry) updates.retryCount = (run.retryCount || 0) + 1

  db.update(schema.episodeStageRuns).set(updates)
    .where(eq(schema.episodeStageRuns.id, run.id))
    .run()

  const refreshed = listEpisodeStageRuns(episodeId).find(item => item.id === run.id) || null
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  if (status === 'failed' && episode) {
    failEpisodeQueue(episodeId, options?.errorMessage || `${stageType} failed`)
  }
  if (status === 'completed' && stageType === 'merge') {
    completeEpisodeQueue(episodeId)
  }
  return refreshed
}

function resetQueueTask(task: QueueTaskRow, status: QueueTaskStatus, errorMessage?: string | null) {
  const ts = now()
  db.update(schema.episodeQueueTasks).set({
    status,
    errorMessage: errorMessage ?? null,
    completedAt: ts,
  }).where(eq(schema.episodeQueueTasks.id, task.id)).run()
}

function currentStageKey(stageRuns: Array<Pick<StageRunRow, 'stageType' | 'status'>>) {
  const active = stageRuns.find(item => item.status === 'processing' || item.status === 'verifying')
  if (active) return active.stageType as EpisodeStageType
  const current = stageRuns.find(item => item.status !== 'completed' && item.status !== 'skipped')
  return (current?.stageType as EpisodeStageType | undefined) || null
}

function currentStageLabel(stageRuns: Array<Pick<StageRunRow, 'stageType' | 'status'>>) {
  const stageKey = currentStageKey(stageRuns)
  return stageKey ? STAGE_LABELS[stageKey] : ''
}

function buildStageViews(
  episodeId: number,
  stageRuns: StageRunRow[],
  requestedStoryboardVersionId?: number | null,
) {
  const completionMap = inferStageCompletionMap(episodeId, stageRuns, requestedStoryboardVersionId)
  if (!completionMap) return { completionMap: null, stageViews: [], activeStoryboardVersionId: null, targetStoryboardVersionId: null, isHistoricalView: false }

  const activeStoryboardVersionId = resolveGovernanceStoryboardVersionId(episodeId, stageRuns, null)
  const targetStoryboardVersionId = resolveGovernanceStoryboardVersionId(episodeId, stageRuns, requestedStoryboardVersionId)
  const isHistoricalView = targetStoryboardVersionId != null
    && activeStoryboardVersionId != null
    && targetStoryboardVersionId !== activeStoryboardVersionId

  const stageViews: StageViewRow[] = stageRuns.map((run) => {
    const stageType = run.stageType as EpisodeStageType
    const inputSnapshot = decodeSnapshot(run.inputSnapshot)
    const outputSnapshot = decodeSnapshot(run.outputSnapshot)

    let status = run.status as EpisodeStageStatus
    let errorMessage = run.errorMessage
    let startedAt = run.startedAt
    let completedAt = run.completedAt
    let responseOutputSnapshot = outputSnapshot

    if (shouldInferStageCompleted(stageType, run, stageRuns, completionMap)) {
      const skipReason = stageType === 'dubbing'
        ? pipelineDubbingSkipReason(episodeId, requestedStoryboardVersionId)
        : (stageType === 'script_rewrite'
          ? pipelineScriptRewriteSkipReason(episodeId, requestedStoryboardVersionId)
          : '')
      status = skipReason ? 'skipped' : 'completed'
      errorMessage = null
      if (skipReason) {
        responseOutputSnapshot = {
          storyboard_version_id: targetStoryboardVersionId,
          count: 0,
          skipped: true,
          reason: skipReason,
        }
      } else if (run.status === 'failed' || isFailureOnlyOutputSnapshot(outputSnapshot)) {
        responseOutputSnapshot = buildInferredReadinessSnapshot(stageType, episodeId, stageRuns, requestedStoryboardVersionId)
      } else if (!responseOutputSnapshot) {
        responseOutputSnapshot = buildInferredReadinessSnapshot(stageType, episodeId, stageRuns, requestedStoryboardVersionId)
      }
    } else if (isHistoricalView && isStoryboardScopedStage(stageType)) {
      status = 'pending'
      errorMessage = null
      startedAt = null
      completedAt = null
      responseOutputSnapshot = null
    } else if (status === 'failed' && isInternalInvalidationMessage(errorMessage) && isStoryboardScopedStage(stageType)) {
      status = 'pending'
      errorMessage = null
      startedAt = null
      completedAt = null
      responseOutputSnapshot = null
    }

    return {
      id: run.id,
      stageType: run.stageType,
      status,
      retryCount: run.retryCount,
      errorMessage,
      verificationStatus: run.verificationStatus,
      verificationReport: decodeSnapshot(run.verificationReport),
      inputSnapshot,
      outputSnapshot: responseOutputSnapshot,
      startedAt,
      completedAt,
    }
  })

  return {
    completionMap,
    stageViews,
    activeStoryboardVersionId,
    targetStoryboardVersionId,
    isHistoricalView,
  }
}

function resolveEffectiveEpisodeStatus(
  episode: typeof schema.episodes.$inferSelect,
  stageViews: Array<Pick<StageViewRow, 'status'>>,
  latestTask: QueueTaskRow | null,
  isHistoricalView: boolean,
) {
  if (stageViews.every(item => item.status === 'completed' || item.status === 'skipped')) return 'completed'
  if (episode.status === 'paused') return 'paused'
  if (!isHistoricalView && latestTask?.status === 'waiting') return 'queued'
  if (!isHistoricalView && latestTask?.status === 'running') return 'processing'
  if (stageViews.some(item => item.status === 'processing' || item.status === 'verifying')) {
    return isHistoricalView ? 'draft' : 'processing'
  }
  if (stageViews.some(item => item.status === 'failed')) return 'failed'
  if (!isHistoricalView && (episode.status === 'failed' || latestTask?.status === 'failed')) {
    return stageViews.some(item => item.status === 'completed') ? 'draft' : 'failed'
  }
  return 'draft'
}

export function enqueueEpisodePipeline(episodeId: number, incrementRetry = false) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) throw new Error('Episode not found')

  const existing = latestQueueTaskForEpisode(episodeId)
  if (existing && (existing.status === 'waiting' || existing.status === 'running')) {
    return buildEpisodeGovernanceSnapshot(episodeId)
  }

  const stageRuns = syncEpisodeStageRuns(episodeId)
  const stageKey = currentStageKey(stageRuns)
  if (!stageKey) return buildEpisodeGovernanceSnapshot(episodeId)
  const ts = now()
  const hasRunningTask = !!runningQueueTaskForDrama(episode.dramaId)
  db.insert(schema.episodeQueueTasks).values({
    dramaId: episode.dramaId,
    episodeId,
    taskType: 'pipeline',
    status: hasRunningTask ? 'waiting' : 'running',
    currentStage: stageKey,
    createdAt: ts,
    startedAt: hasRunningTask ? null : ts,
  }).run()
  db.update(schema.episodes).set({
    status: hasRunningTask ? 'queued' : 'processing',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()
  if (incrementRetry) {
    markEpisodeStageStatus(episodeId, stageKey, 'pending', { incrementRetry: true })
  }
  return buildEpisodeGovernanceSnapshot(episodeId)
}

export function promoteNextQueuedEpisode(dramaId: number) {
  if (runningQueueTaskForDrama(dramaId)) return null
  const next = waitingQueueTasksForDrama(dramaId)[0]
  if (!next) return null
  const ts = now()
  db.update(schema.episodeQueueTasks).set({
    status: 'running',
    startedAt: ts,
    errorMessage: null,
  }).where(eq(schema.episodeQueueTasks.id, next.id)).run()
  db.update(schema.episodes).set({
    status: 'processing',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, next.episodeId)).run()
  return buildEpisodeGovernanceSnapshot(next.episodeId)
}

export function retryEpisodePipeline(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return null
  const activeTask = latestActiveQueueTaskForEpisode(episodeId)
  if (activeTask) return buildEpisodeGovernanceSnapshot(episodeId)

  const stageRuns = syncEpisodeStageRuns(episodeId)
  const stageKey = currentStageKey(stageRuns)
  if (!stageKey) return buildEpisodeGovernanceSnapshot(episodeId)
  enqueueEpisodePipeline(episodeId)
  markEpisodeStageStatus(episodeId, stageKey, 'pending', { incrementRetry: true })
  return buildEpisodeGovernanceSnapshot(episodeId)
}

export function pauseEpisodeQueue(episodeId: number) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) throw new Error('Episode not found')
  const activeTask = latestQueueTaskForEpisode(episodeId)
  if (activeTask && (activeTask.status === 'waiting' || activeTask.status === 'running')) {
    resetQueueTask(activeTask, 'cancelled', 'Paused by user')
    if (activeTask.status === 'running') promoteNextQueuedEpisode(episode.dramaId)
  }
  db.update(schema.episodes).set({ status: 'paused', updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
  return buildEpisodeGovernanceSnapshot(episodeId)
}

export function resumeEpisodeQueue(episodeId: number) {
  return enqueueEpisodePipeline(episodeId)
}

export function stopDramaPipeline(dramaId: number, reason = 'Stopped by user') {
  const runningTask = runningQueueTaskForDrama(dramaId)
  const waitingTasks = waitingQueueTasksForDrama(dramaId)
  const allTasks = [...(runningTask ? [runningTask] : []), ...waitingTasks]
  const affectedEpisodeIds = Array.from(new Set(allTasks.map(task => task.episodeId)))

  for (const task of allTasks) {
    resetQueueTask(task, 'cancelled', reason)
  }

  if (affectedEpisodeIds.length) {
    db.update(schema.episodes).set({
      status: 'paused',
      updatedAt: now(),
    }).where(inArray(schema.episodes.id, affectedEpisodeIds)).run()
  }

  return {
    drama_id: dramaId,
    cancelled_count: allTasks.length,
    released_episode_id: runningTask?.episodeId || null,
    affected_episode_ids: affectedEpisodeIds,
  }
}

export function forceReleaseEpisodeQueue(episodeId: number, reason = 'Released by user') {
  const episode = getActiveEpisode(episodeId)
  if (!episode) throw new Error('Episode not found')
  const activeTask = latestQueueTaskForEpisode(episodeId)
  if (!activeTask || (activeTask.status !== 'waiting' && activeTask.status !== 'running')) {
    return buildEpisodeGovernanceSnapshot(episodeId)
  }

  resetQueueTask(activeTask, 'cancelled', reason)
  if (activeTask.status === 'running') promoteNextQueuedEpisode(episode.dramaId)
  db.update(schema.episodes).set({ status: 'paused', updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
  return buildEpisodeGovernanceSnapshot(episodeId)
}

function releaseEpisodeQueueInternal(episodeId: number, reason: string) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) return null
  const activeTask = latestActiveQueueTaskForEpisode(episodeId)
  if (activeTask) {
    resetQueueTask(activeTask, 'cancelled', reason)
    if (activeTask.status === 'running') promoteNextQueuedEpisode(episode.dramaId)
  }
  return activeTask
}

export function failEpisodeQueue(episodeId: number, reason: string) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) return null
  const activeTask = latestQueueTaskForEpisode(episodeId)
  if (activeTask && (activeTask.status === 'waiting' || activeTask.status === 'running')) {
    resetQueueTask(activeTask, 'failed', reason)
    if (activeTask.status === 'running') promoteNextQueuedEpisode(episode.dramaId)
  }
  db.update(schema.episodes).set({ status: 'failed', updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
  return buildEpisodeGovernanceSnapshot(episodeId)
}

export function completeEpisodeQueue(episodeId: number) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) return null
  const activeTask = latestQueueTaskForEpisode(episodeId)
  if (activeTask && activeTask.status === 'running') {
    resetQueueTask(activeTask, 'completed')
    promoteNextQueuedEpisode(episode.dramaId)
  }
  db.update(schema.episodes).set({ status: 'completed', updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
  return buildEpisodeGovernanceSnapshot(episodeId)
}

export function deleteEpisodeAndCleanup(episodeId: number) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) throw new Error('Episode not found')

  releaseEpisodeQueueInternal(episodeId, 'Episode deleted')
  deleteStoryboardsAndArtifacts(episodeId)
  db.delete(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, episodeId)).run()
  db.delete(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, episodeId)).run()
  db.delete(schema.episodeProps).where(eq(schema.episodeProps.episodeId, episodeId)).run()
  db.delete(schema.episodeStageRuns).where(eq(schema.episodeStageRuns.episodeId, episodeId)).run()
  db.delete(schema.episodeQueueTasks).where(eq(schema.episodeQueueTasks.episodeId, episodeId)).run()
  db.update(schema.episodes).set({
    deletedAt: now(),
    status: 'deleted',
    updatedAt: now(),
  }).where(eq(schema.episodes.id, episodeId)).run()
  refreshAssetLibraryOccurrencesAfterLegacyWrite({ dramaId: episode.dramaId })

  return {
    episode_id: episodeId,
    drama_id: episode.dramaId,
  }
}

function deleteStoryboardsAndArtifacts(episodeId: number, options: { preserveGenerationHistory?: boolean } = {}) {
  const storyboards = getEpisodeStoryboards(episodeId)
  const storyboardIds = storyboards.map(item => item.id)
  const storyboardVersionIds = [...new Set(storyboards
    .map(item => Number(item.storyboardVersionId || 0))
    .filter(id => id > 0))]
  if (!storyboardIds.length) {
    archiveEpisodeVideoMerges(episodeId)
    db.update(schema.episodes).set({ videoUrl: null, updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
    return
  }

  for (const storyboardVersionId of storyboardVersionIds) {
    markEpisodeStoryboardVersionSegmentsOutdated({ episodeId, storyboardVersionId })
  }
  db.delete(schema.storyboardCharacters).where(inArray(schema.storyboardCharacters.storyboardId, storyboardIds)).run()
  db.delete(schema.storyboardProps).where(inArray(schema.storyboardProps.storyboardId, storyboardIds)).run()
  db.delete(schema.storyboards).where(inArray(schema.storyboards.id, storyboardIds)).run()
  archiveEpisodeVideoMerges(episodeId)
  db.update(schema.episodes).set({ videoUrl: null, updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
}

function clearDubbingArtifacts(episodeId: number) {
  const storyboards = getEpisodeStoryboards(episodeId)
  const storyboardIds = storyboards.map(item => item.id)
  if (storyboardIds.length) {
    db.update(schema.storyboards).set({
      ttsAudioUrl: null,
      subtitleUrl: null,
      composedVideoUrl: null,
      updatedAt: now(),
    }).where(inArray(schema.storyboards.id, storyboardIds)).run()
  }
  archiveEpisodeVideoMerges(episodeId)
  db.update(schema.episodes).set({ videoUrl: null, updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
}

function clearFrameArtifacts(episodeId: number) {
  const storyboards = getEpisodeStoryboards(episodeId)
  const storyboardIds = storyboards.map(item => item.id)
  if (!storyboardIds.length) return
  db.update(schema.storyboards).set({
    firstFrameImage: null,
    lastFrameImage: null,
    composedImage: null,
    referenceImages: null,
    videoUrl: null,
    selectedImageGenId: null,
    selectedVideoGenId: null,
    composedVideoUrl: null,
    ttsAudioUrl: null,
    subtitleUrl: null,
    updatedAt: now(),
  }).where(inArray(schema.storyboards.id, storyboardIds)).run()
  archiveEpisodeVideoMerges(episodeId)
  db.update(schema.episodes).set({ videoUrl: null, updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
}

function clearVideoArtifacts(episodeId: number) {
  const storyboards = getEpisodeStoryboards(episodeId)
  const storyboardIds = storyboards.map(item => item.id)
  if (!storyboardIds.length) return
  db.update(schema.storyboards).set({
    videoUrl: null,
    selectedVideoGenId: null,
    composedVideoUrl: null,
    updatedAt: now(),
  }).where(inArray(schema.storyboards.id, storyboardIds)).run()
  archiveEpisodeVideoMerges(episodeId)
  db.update(schema.episodes).set({ videoUrl: null, updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
}

function clearComposeArtifacts(episodeId: number) {
  const storyboards = getEpisodeStoryboards(episodeId)
  const storyboardIds = storyboards.map(item => item.id)
  if (!storyboardIds.length) return
  db.update(schema.storyboards).set({
    composedVideoUrl: null,
    status: 'pending',
    updatedAt: now(),
  }).where(inArray(schema.storyboards.id, storyboardIds)).run()
  archiveEpisodeVideoMerges(episodeId)
  db.update(schema.episodes).set({ videoUrl: null, updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
}

function clearMergeArtifacts(episodeId: number) {
  archiveEpisodeVideoMerges(episodeId)
  db.update(schema.episodes).set({ videoUrl: null, updatedAt: now() }).where(eq(schema.episodes.id, episodeId)).run()
}

export function rollbackEpisodeStage(episodeId: number, stageType: EpisodeStageType) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) throw new Error('Episode not found')

  releaseEpisodeQueueInternal(episodeId, `Rollback to ${stageType}`)

  if (stageType === 'raw_content') {
    db.update(schema.episodes).set({
      content: null,
      scriptContent: null,
      updatedAt: now(),
    }).where(eq(schema.episodes.id, episodeId)).run()
    db.delete(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, episodeId)).run()
    db.delete(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, episodeId)).run()
    db.delete(schema.episodeProps).where(eq(schema.episodeProps.episodeId, episodeId)).run()
    deleteStoryboardsAndArtifacts(episodeId, { preserveGenerationHistory: true })
  } else if (stageType === 'script_rewrite') {
    db.update(schema.episodes).set({
      scriptContent: null,
      updatedAt: now(),
    }).where(eq(schema.episodes.id, episodeId)).run()
    db.delete(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, episodeId)).run()
    db.delete(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, episodeId)).run()
    db.delete(schema.episodeProps).where(eq(schema.episodeProps.episodeId, episodeId)).run()
    deleteStoryboardsAndArtifacts(episodeId, { preserveGenerationHistory: true })
  } else if (stageType === 'extract_assets' || stageType === 'voice_assignment' || stageType === 'storyboard') {
    if (stageType === 'extract_assets') {
      db.delete(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, episodeId)).run()
      db.delete(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, episodeId)).run()
      db.delete(schema.episodeProps).where(eq(schema.episodeProps.episodeId, episodeId)).run()
    }
    if (stageType === 'voice_assignment') {
      const chars = getEpisodeScopedLegacyCharacters(episodeId)
      const ids = chars.map(item => item.id)
      for (const id of ids) {
        clearCanonicalCharacterVoice({
          characterId: id,
          source: 'voice_assignment_rollback',
        })
      }
    }
    deleteStoryboardsAndArtifacts(episodeId, { preserveGenerationHistory: true })
  } else if (stageType === 'dubbing') {
    clearDubbingArtifacts(episodeId)
  } else if (stageType === 'shot_frames') {
    clearFrameArtifacts(episodeId)
  } else if (stageType === 'video_generation') {
    clearVideoArtifacts(episodeId)
  } else if (stageType === 'compose') {
    clearComposeArtifacts(episodeId)
  } else if (stageType === 'merge') {
    clearMergeArtifacts(episodeId)
  }

  const ts = now()
  const stageRuns = ensureEpisodeStageRuns(episodeId)
  const startIndex = EPISODE_STAGE_ORDER.indexOf(stageType)
  for (const run of stageRuns) {
    const runStage = run.stageType as EpisodeStageType
    if (EPISODE_STAGE_ORDER.indexOf(runStage) < startIndex) continue
    db.update(schema.episodeStageRuns).set({
      status: 'pending',
      inputSnapshot: null,
      outputSnapshot: null,
      errorMessage: null,
      verificationStatus: 'pending',
      verificationReport: null,
      startedAt: null,
      completedAt: null,
      updatedAt: ts,
    }).where(eq(schema.episodeStageRuns.id, run.id)).run()
  }
  db.update(schema.episodes).set({ status: 'draft', updatedAt: ts }).where(eq(schema.episodes.id, episodeId)).run()
  if (['raw_content', 'script_rewrite', 'extract_assets', 'voice_assignment', 'storyboard'].includes(stageType)) {
    refreshAssetLibraryOccurrencesAfterLegacyWrite({ dramaId: episode.dramaId })
  }
  return buildEpisodeGovernanceSnapshot(episodeId)
}

export function invalidateEpisodeStagesFrom(episodeId: number, stageType: EpisodeStageType, reason: string) {
  if (!getActiveEpisode(episodeId)) return null
  const stageRuns = ensureEpisodeStageRuns(episodeId)
  const startIndex = EPISODE_STAGE_ORDER.indexOf(stageType)
  if (startIndex < 0) return buildEpisodeGovernanceSnapshot(episodeId)
  const ts = now()
  for (const run of stageRuns) {
    const runStage = run.stageType as EpisodeStageType
    if (EPISODE_STAGE_ORDER.indexOf(runStage) < startIndex) continue
    db.update(schema.episodeStageRuns).set({
      status: 'pending',
      errorMessage: reason,
      verificationStatus: 'pending',
      verificationReport: null,
      completedAt: null,
      updatedAt: ts,
    }).where(eq(schema.episodeStageRuns.id, run.id)).run()
  }
  db.update(schema.episodes).set({ status: 'draft', updatedAt: ts }).where(eq(schema.episodes.id, episodeId)).run()
  releaseEpisodeQueueInternal(episodeId, reason)
  return buildEpisodeGovernanceSnapshot(episodeId)
}

export function invalidateStoryboardOutputs(
  storyboardId: number,
  options: { resetDubbing?: boolean; resetFrames?: boolean; resetVideos?: boolean; resetCompose?: boolean; reason: string },
) {
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt || !getActiveEpisode(storyboard.episodeId)) return null
  const ts = now()
  const updates: Record<string, any> = { updatedAt: ts }

  if (options.resetDubbing) {
    updates.ttsAudioUrl = null
    updates.subtitleUrl = null
  }
  if (options.resetFrames) {
    updates.firstFrameImage = null
    updates.lastFrameImage = null
    updates.composedImage = null
    updates.referenceImages = null
    updates.selectedImageGenId = null
  }
  if (options.resetVideos) {
    updates.videoUrl = null
    updates.composedVideoUrl = null
    updates.selectedVideoGenId = null
  }
  if (options.resetDubbing || options.resetVideos || options.resetCompose) {
    updates.composedVideoUrl = null
  }

  db.update(schema.storyboards).set(updates).where(eq(schema.storyboards.id, storyboardId)).run()

  if (options.resetVideos || options.resetDubbing || options.resetCompose) {
    archiveEpisodeVideoMerges(storyboard.episodeId)
    db.update(schema.episodes).set({ videoUrl: null, updatedAt: ts }).where(eq(schema.episodes.id, storyboard.episodeId)).run()
  }

  if (options.resetFrames) {
    return invalidateEpisodeStagesFrom(storyboard.episodeId, 'shot_frames', options.reason)
  }
  if (options.resetVideos) {
    return invalidateEpisodeStagesFrom(storyboard.episodeId, 'video_generation', options.reason)
  }
  if (options.resetCompose) {
    return invalidateEpisodeStagesFrom(storyboard.episodeId, 'compose', options.reason)
  }
  if (options.resetDubbing) {
    return invalidateEpisodeStagesFrom(storyboard.episodeId, 'dubbing', options.reason)
  }
  return buildEpisodeGovernanceSnapshot(storyboard.episodeId)
}

export function buildEpisodeGovernanceSummary(episodeId: number, requestedStoryboardVersionId?: number | null) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) return null

  const stageRuns = syncEpisodeStageRuns(episodeId)
  const activeStoryboardVersionId = resolveGovernanceStoryboardVersionId(episodeId, stageRuns, null)
  const targetStoryboardVersionId = resolveGovernanceStoryboardVersionId(episodeId, stageRuns, requestedStoryboardVersionId)
  const isHistoricalView = targetStoryboardVersionId != null
    && activeStoryboardVersionId != null
    && targetStoryboardVersionId !== activeStoryboardVersionId

  const stageSummaries: StageSummaryRow[] = stageRuns.map((run) => {
    const stageType = run.stageType as EpisodeStageType
    let status = run.status as EpisodeStageStatus
    let errorMessage = run.errorMessage
    let startedAt = run.startedAt
    let completedAt = run.completedAt

    if (isHistoricalView && isStoryboardScopedStage(stageType)) {
      status = 'pending'
      errorMessage = null
      startedAt = null
      completedAt = null
    } else if (status === 'failed' && isInternalInvalidationMessage(errorMessage) && isStoryboardScopedStage(stageType)) {
      status = 'pending'
      errorMessage = null
      startedAt = null
      completedAt = null
    }

    return {
      id: run.id,
      stageType: run.stageType,
      status,
      retryCount: run.retryCount,
      errorMessage,
      verificationStatus: run.verificationStatus,
      startedAt,
      completedAt,
    }
  })
  const currentStage = currentStageKey(stageSummaries)
  let latestTask = latestQueueTaskForEpisode(episodeId)
  if (!isHistoricalView && latestTask && (latestTask.status === 'waiting' || latestTask.status === 'running') && !currentStage) {
    db.update(schema.episodeQueueTasks).set({
      status: 'completed',
      currentStage: null,
      errorMessage: null,
      completedAt: now(),
    }).where(eq(schema.episodeQueueTasks.id, latestTask.id)).run()
    if (latestTask.status === 'running') promoteNextQueuedEpisode(episode.dramaId)
    latestTask = latestQueueTaskForEpisode(episodeId)
  }
  if (!isHistoricalView && latestTask && (latestTask.status === 'waiting' || latestTask.status === 'running') && latestTask.currentStage !== currentStage) {
    db.update(schema.episodeQueueTasks).set({ currentStage, errorMessage: latestTask.errorMessage })
      .where(eq(schema.episodeQueueTasks.id, latestTask.id))
      .run()
    latestTask = latestQueueTaskForEpisode(episodeId)
  }
  const queuePosition = !isHistoricalView ? queuePositionForTask(latestTask) : null
  const effectiveEpisodeStatus = resolveEffectiveEpisodeStatus(episode, stageSummaries, latestTask, isHistoricalView)
  const visibleQueueStage = latestTask
    ? ((latestTask.currentStage as EpisodeStageType | null) || currentStage)
    : currentStage

  if (!isHistoricalView && episode.status !== 'deleted' && episode.status !== effectiveEpisodeStatus) {
    db.update(schema.episodes).set({
      status: effectiveEpisodeStatus,
      updatedAt: now(),
    }).where(eq(schema.episodes.id, episodeId)).run()
  }
  const visibleQueue = !isHistoricalView && latestTask && (
    latestTask.status === 'waiting'
      || latestTask.status === 'running'
      || latestTask.status === 'cancelled'
      || (latestTask.status === 'failed' && effectiveEpisodeStatus === 'failed')
  )
    ? latestTask
    : null

  return {
    episode_id: episodeId,
    drama_id: episode.dramaId,
    active_storyboard_version_id: activeStoryboardVersionId,
    target_storyboard_version_id: targetStoryboardVersionId,
    is_historical_view: isHistoricalView,
    episode_status: effectiveEpisodeStatus,
    queue: visibleQueue ? {
      id: visibleQueue.id,
      status: visibleQueue.status,
      task_type: visibleQueue.taskType,
      current_stage: visibleQueueStage,
      current_stage_label: visibleQueueStage ? STAGE_LABELS[visibleQueueStage] : '',
      queue_position: queuePosition,
      error_message: visibleQueue.errorMessage,
      created_at: visibleQueue.createdAt,
      started_at: visibleQueue.startedAt,
      completed_at: visibleQueue.completedAt,
    } : null,
    current_stage: currentStage,
    current_stage_label: currentStageLabel(stageSummaries),
    stages: stageSummaries.map(item => ({
      id: item.id,
      stage_type: item.stageType,
      stage_label: STAGE_LABELS[item.stageType as EpisodeStageType],
      status: item.status,
      retry_count: item.retryCount,
      error_message: item.errorMessage,
      verification_status: item.verificationStatus,
      started_at: item.startedAt,
      completed_at: item.completedAt,
    })),
  }
}

export function buildEpisodeGovernanceSnapshot(episodeId: number, requestedStoryboardVersionId?: number | null) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) return null

  const stageRuns = syncEpisodeStageRuns(episodeId)
  const {
    stageViews,
    activeStoryboardVersionId,
    targetStoryboardVersionId,
    isHistoricalView,
  } = buildStageViews(episodeId, stageRuns, requestedStoryboardVersionId)
  const currentStage = currentStageKey(stageViews)
  let latestTask = latestQueueTaskForEpisode(episodeId)
  if (!isHistoricalView && latestTask && (latestTask.status === 'waiting' || latestTask.status === 'running') && !currentStage) {
    db.update(schema.episodeQueueTasks).set({
      status: 'completed',
      currentStage: null,
      errorMessage: null,
      completedAt: now(),
    }).where(eq(schema.episodeQueueTasks.id, latestTask.id)).run()
    if (latestTask.status === 'running') promoteNextQueuedEpisode(episode.dramaId)
    latestTask = latestQueueTaskForEpisode(episodeId)
  }
  if (!isHistoricalView && latestTask && (latestTask.status === 'waiting' || latestTask.status === 'running') && latestTask.currentStage !== currentStage) {
    db.update(schema.episodeQueueTasks).set({ currentStage, errorMessage: latestTask.errorMessage })
      .where(eq(schema.episodeQueueTasks.id, latestTask.id))
      .run()
    latestTask = latestQueueTaskForEpisode(episodeId)
  }
  const queuePosition = !isHistoricalView ? queuePositionForTask(latestTask) : null
  const effectiveEpisodeStatus = resolveEffectiveEpisodeStatus(episode, stageViews, latestTask, isHistoricalView)
  const visibleQueueStage = latestTask
    ? ((latestTask.currentStage as EpisodeStageType | null) || currentStage)
    : currentStage

  if (!isHistoricalView && episode.status !== 'deleted' && episode.status !== effectiveEpisodeStatus) {
    db.update(schema.episodes).set({
      status: effectiveEpisodeStatus,
      updatedAt: now(),
    }).where(eq(schema.episodes.id, episodeId)).run()
  }
  const visibleQueue = !isHistoricalView && latestTask && (
    latestTask.status === 'waiting'
      || latestTask.status === 'running'
      || latestTask.status === 'cancelled'
      || (latestTask.status === 'failed' && effectiveEpisodeStatus === 'failed')
  )
    ? latestTask
    : null

  return {
    episode_id: episodeId,
    drama_id: episode.dramaId,
    active_storyboard_version_id: activeStoryboardVersionId,
    target_storyboard_version_id: targetStoryboardVersionId,
    is_historical_view: isHistoricalView,
    episode_status: effectiveEpisodeStatus,
    queue: visibleQueue ? {
      id: visibleQueue.id,
      status: visibleQueue.status,
      task_type: visibleQueue.taskType,
      current_stage: visibleQueueStage,
      current_stage_label: visibleQueueStage ? STAGE_LABELS[visibleQueueStage] : '',
      queue_position: queuePosition,
      error_message: visibleQueue.errorMessage,
      created_at: visibleQueue.createdAt,
      started_at: visibleQueue.startedAt,
      completed_at: visibleQueue.completedAt,
    } : null,
    current_stage: currentStage,
    current_stage_label: currentStageLabel(stageViews),
    stages: stageViews.map(item => ({
      id: item.id,
      stage_type: item.stageType,
      stage_label: STAGE_LABELS[item.stageType as EpisodeStageType],
      status: item.status,
      retry_count: item.retryCount,
      error_message: item.errorMessage,
      verification_status: item.verificationStatus,
      verification_report: item.verificationReport,
      input_snapshot: item.inputSnapshot,
      output_snapshot: item.outputSnapshot,
      started_at: item.startedAt,
      completed_at: item.completedAt,
    })),
  }
}
