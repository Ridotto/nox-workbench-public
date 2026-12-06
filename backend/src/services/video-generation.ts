import { db, schema } from '../db/index.js'
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm'
import { ensureConfigRuntimeSupport, getActiveConfig, getConfigByIdForService } from './ai.js'
import { now } from '../utils/response.js'
import { downloadFile, readImageAsCompressedDataUrl } from '../utils/storage.js'
import { getVideoAdapter } from './adapters/registry'
import type { AIConfig } from './adapters/types'
import { logTaskError, logTaskPayload, logTaskProgress, logTaskStart, logTaskSuccess, logTaskWarn, redactUrl } from '../utils/task-logger.js'
import {
  normalizeVideoAspectRatioForConfig,
  normalizeVideoDurationForConfig,
  normalizeVideoReferenceImagesForConfig,
  normalizeVideoResolutionForConfig,
} from './video-capabilities.js'
import {
  applyVideoGenerationToTarget,
  isStaleGenerationTargetError,
} from './generation-history.js'
import { getVideoGenerationTargetError } from './generation-target-guards.js'
import { assertEpisodeMediaProductionAllowed } from './pipeline-governance.js'
import { getProviderProfile } from './adapters/profiles'
import { normalizeVideoGenerationTargetType } from './video-target-types.js'

export interface GenerateVideoParams {
  storyboardId?: number
  storyboardVersionId?: number | null
  segmentId?: number
  customRepairShotId?: number
  pipelineQueueTaskId?: number | null
  targetType?: string
  dramaId?: number
  episodeId?: number | null
  prompt: string
  model?: string
  referenceMode?: string
  imageUrl?: string
  firstFrameUrl?: string
  lastFrameUrl?: string
  referenceImageUrls?: string[]
  referenceSnapshot?: unknown
  promptSourceEvidence?: unknown
  referenceVideoUrls?: string[]
  referenceAudioUrls?: string[]
  duration?: number
  aspectRatio?: string
  resolution?: string
  configId?: number
  startDelayMs?: number
}

type VideoGenerationHookEvent = 'after-reference-normalize'
let videoGenerationHookForTests: ((event: VideoGenerationHookEvent, id: number) => void | Promise<void>) | null = null
const DEFAULT_VIDEO_POLL_INTERVAL_MS = 10_000
const DEFAULT_VIDEO_POLL_FETCH_TIMEOUT_MS = 60_000
const DEFAULT_VIDEO_POLL_MAX_ATTEMPTS = 300
const DEFAULT_VIDEO_SUBMIT_FETCH_TIMEOUT_MS = 120_000
let videoPollIntervalMs = DEFAULT_VIDEO_POLL_INTERVAL_MS
let videoPollFetchTimeoutMs = DEFAULT_VIDEO_POLL_FETCH_TIMEOUT_MS
let videoPollMaxAttempts = DEFAULT_VIDEO_POLL_MAX_ATTEMPTS
let videoSubmitFetchTimeoutMs = DEFAULT_VIDEO_SUBMIT_FETCH_TIMEOUT_MS
export const STUCK_VIDEO_TASK_RECOVERY_MS = 30 * 60 * 1000
export const INTERRUPTED_VIDEO_SUBMIT_RECOVERY_MS = 2 * 60 * 1000
const SUPERSEDED_VIDEO_TASK_MESSAGE = '已有更新的视频生成任务，本任务结果只保留历史'
const ASYNC_SUBMIT_RECOVERY_PROVIDERS = ['cool', 'sd2', 'rw_sd', 'deepwl-seedance', 'deepwl', '多元探索']
const ASYNC_SUBMIT_RECOVERY_MODELS = [
  'seedance_2_fast',
  'seedance_2',
  'r_sd2',
  'seedance_1_5_pro_audio',
  'seedance_1_5_pro_silent',
  'doubao-seedance-2-0-260128',
  'doubao-seedance-2-0-fast-260128',
]

export function __setVideoGenerationHook_FOR_TESTS(
  hook?: ((event: VideoGenerationHookEvent, id: number) => void | Promise<void>) | null,
) {
  videoGenerationHookForTests = hook || null
}

export function __setVideoGenerationTiming_FOR_TESTS(options?: {
  pollIntervalMs?: number
  pollFetchTimeoutMs?: number
  pollMaxAttempts?: number
  submitFetchTimeoutMs?: number
} | null) {
  videoPollIntervalMs = options?.pollIntervalMs ?? DEFAULT_VIDEO_POLL_INTERVAL_MS
  videoPollFetchTimeoutMs = options?.pollFetchTimeoutMs ?? DEFAULT_VIDEO_POLL_FETCH_TIMEOUT_MS
  videoPollMaxAttempts = options?.pollMaxAttempts ?? DEFAULT_VIDEO_POLL_MAX_ATTEMPTS
  videoSubmitFetchTimeoutMs = options?.submitFetchTimeoutMs ?? DEFAULT_VIDEO_SUBMIT_FETCH_TIMEOUT_MS
}

export function getVideoGenerationPollingBudgetMs() {
  return Math.max(videoPollIntervalMs * videoPollMaxAttempts, videoPollFetchTimeoutMs)
}

function mergeVolcengineAllInOneReferences(params: GenerateVideoParams) {
  return Array.from(new Set([
    params.imageUrl,
    params.firstFrameUrl,
    params.lastFrameUrl,
    ...(params.referenceImageUrls || []),
  ].map((item) => String(item || '').trim()).filter(Boolean)))
}

function getVideoProfile(protocol: unknown) {
  return getProviderProfile(protocol)
}

function normalizeTextReference(value?: string) {
  return String(value || '').trim() || undefined
}

function normalizeProviderError(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object') {
    try {
      return JSON.stringify(error)
    } catch {}
  }
  return String(error || 'unknown error')
}

function normalizeTargetApplyError(error: unknown) {
  const message = normalizeProviderError(error)
  return isStaleGenerationTargetError(error)
    ? message
    : `视频已生成并保存，但写回目标失败：${message}`
}

function resolveVideoGenerationStoryboardVersionId(params: GenerateVideoParams) {
  if (params.storyboardVersionId != null) return Number(params.storyboardVersionId) || null
  if (params.storyboardId) {
    const [storyboard] = db.select().from(schema.storyboards)
      .where(eq(schema.storyboards.id, params.storyboardId))
      .all()
    return Number(storyboard?.storyboardVersionId || 0) || null
  }
  if (params.segmentId) {
    const [segment] = db.select().from(schema.segments)
      .where(eq(schema.segments.id, params.segmentId))
      .all()
    return Number(segment?.storyboardVersionId || 0) || null
  }
  if (params.customRepairShotId) {
    const [repairShot] = db.select().from(schema.customRepairShots)
      .where(eq(schema.customRepairShots.id, params.customRepairShotId))
      .all()
    return Number(repairShot?.storyboardVersionId || 0) || null
  }
  return null
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? id : null
}

function mergeEpisodeId(current: number | null, candidate: number | null, label: string) {
  if (!candidate) return current
  if (current && current !== candidate) {
    throw new Error(`Video generation ${label} episode does not match the selected episode`)
  }
  return candidate
}

function resolveVideoGenerationEpisodeId(params: GenerateVideoParams) {
  let episodeId = positiveId(params.episodeId)

  if (params.storyboardId) {
    const [storyboard] = db.select().from(schema.storyboards)
      .where(eq(schema.storyboards.id, params.storyboardId))
      .all()
    episodeId = mergeEpisodeId(episodeId, positiveId(storyboard?.episodeId), 'storyboard')
  }

  if (params.segmentId) {
    const [segment] = db.select().from(schema.segments)
      .where(eq(schema.segments.id, params.segmentId))
      .all()
    episodeId = mergeEpisodeId(episodeId, positiveId(segment?.episodeId), 'segment')
  }

  if (params.customRepairShotId) {
    const [repairShot] = db.select().from(schema.customRepairShots)
      .where(eq(schema.customRepairShots.id, params.customRepairShotId))
      .all()
    episodeId = mergeEpisodeId(episodeId, positiveId(repairShot?.episodeId), 'custom repair shot')
  }

  if (params.pipelineQueueTaskId) {
    const [queueTask] = db.select().from(schema.episodeQueueTasks)
      .where(eq(schema.episodeQueueTasks.id, params.pipelineQueueTaskId))
      .all()
    episodeId = mergeEpisodeId(episodeId, positiveId(queueTask?.episodeId), 'pipeline')
  }

  return episodeId
}

function releaseSupersededProcessingVideoTargets(params: GenerateVideoParams, targetType: string, ts: string) {
  const conditions = [
    eq(schema.videoGenerations.status, 'processing'),
  ]
  if (targetType === 'storyboard_legacy' || targetType === 'shot_repair') {
    conditions.push(or(
      isNull(schema.videoGenerations.targetType),
      eq(schema.videoGenerations.targetType, 'storyboard'),
      eq(schema.videoGenerations.targetType, 'storyboard_legacy'),
      eq(schema.videoGenerations.targetType, 'shot_repair'),
    )!)
  } else {
    conditions.push(eq(schema.videoGenerations.targetType, targetType))
  }
  if (params.dramaId != null) conditions.push(eq(schema.videoGenerations.dramaId, params.dramaId))
  if (params.storyboardId != null) conditions.push(eq(schema.videoGenerations.storyboardId, params.storyboardId))
  if (params.segmentId != null) conditions.push(eq(schema.videoGenerations.segmentId, params.segmentId))
  if (params.customRepairShotId != null) conditions.push(eq(schema.videoGenerations.customRepairShotId, params.customRepairShotId))

  if (!params.storyboardId && !params.segmentId && !params.customRepairShotId) return

  db.update(schema.videoGenerations)
    .set({
      status: 'superseded',
      errorMsg: SUPERSEDED_VIDEO_TASK_MESSAGE,
      updatedAt: ts,
    })
    .where(and(...conditions))
    .run()
}

function isProcessableVideoStatus(status?: string | null) {
  return status === 'processing' || status === 'superseded'
}

function timeoutMessage(label: string, timeoutMs: number) {
  const seconds = Math.ceil(timeoutMs / 1000)
  return /[\u4e00-\u9fff]/.test(label)
    ? `${label}超时（${seconds}s）`
    : `${label} timed out after ${seconds}s`
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, label = 'Request') {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    })
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      throw new Error(timeoutMessage(label, timeoutMs))
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function generateVideo(params: GenerateVideoParams): Promise<number> {
  const ts = now()
  const targetType = normalizeVideoGenerationTargetType(params)
  const config = params.configId
    ? getConfigByIdForService(params.configId, 'video')
    : getActiveConfig('video')
  if (!config) {
    throw new Error(params.configId
      ? `视频 AI 配置 #${params.configId} 不存在或未启用`
      : 'No active video AI config')
  }
  ensureConfigRuntimeSupport(config, 'video')
  if (!config.model) {
    throw new Error(`视频 AI 配置「${config.name || config.provider}」缺少 model`)
  }

  const inferredAllInOneRefs = getVideoProfile(config.protocol || config.provider)?.videoDefaults?.referenceMode === 'all_in_one' && !params.referenceMode
    ? mergeVolcengineAllInOneReferences(params)
    : []
  const rawReferenceMode = inferredAllInOneRefs.length
    ? 'all_in_one'
    : (params.referenceMode || 'none')
  const rawReferenceImageUrls = rawReferenceMode === 'all_in_one'
    ? mergeVolcengineAllInOneReferences({
        ...params,
        referenceImageUrls: inferredAllInOneRefs.length ? inferredAllInOneRefs : params.referenceImageUrls,
      })
    : (inferredAllInOneRefs.length
        ? inferredAllInOneRefs
        : (params.referenceImageUrls || []))
  const referenceImageUrls = normalizeVideoReferenceImagesForConfig(config, rawReferenceImageUrls)
  const referenceMode = referenceImageUrls.length && rawReferenceMode === 'none'
    ? (referenceImageUrls.length === 1 ? 'single' : 'multiple')
    : rawReferenceMode
  const imageUrl = rawReferenceMode === 'all_in_one'
    ? referenceImageUrls[0]
    : normalizeTextReference(params.imageUrl)
  const firstFrameUrl = normalizeTextReference(params.firstFrameUrl)
  const lastFrameUrl = normalizeTextReference(params.lastFrameUrl)
  const normalizedParams = {
    ...params,
    referenceMode,
    imageUrl,
    firstFrameUrl,
    lastFrameUrl,
    referenceImageUrls,
  }
  const duration = normalizeVideoDurationForConfig(config, params.duration, 5)
  const aspectRatio = normalizeVideoAspectRatioForConfig(config, params.aspectRatio, '9:16')
  const resolution = normalizeVideoResolutionForConfig(config, params.resolution, '720p')
  const storyboardVersionId = resolveVideoGenerationStoryboardVersionId(params)
  const episodeId = resolveVideoGenerationEpisodeId(params)
  assertEpisodeMediaProductionAllowed(episodeId)
  releaseSupersededProcessingVideoTargets(params, targetType, ts)

	 const res = db.insert(schema.videoGenerations).values({
		    storyboardId: params.storyboardId,
		    storyboardVersionId,
		    episodeId,
		    segmentId: params.segmentId,
		    customRepairShotId: params.customRepairShotId,
		    videoConfigId: config.id ?? params.configId ?? null,
		    pipelineQueueTaskId: params.pipelineQueueTaskId ?? null,
		    targetType,
		    dramaId: params.dramaId,
    prompt: params.prompt,
    model: params.model || config.model,
    provider: config.provider,
    referenceMode,
    imageUrl,
    firstFrameUrl,
    lastFrameUrl,
    referenceImageUrls: referenceImageUrls.length ? JSON.stringify(referenceImageUrls) : null,
    referenceSnapshot: params.referenceSnapshot ? JSON.stringify(params.referenceSnapshot) : null,
    promptSourceEvidence: params.promptSourceEvidence ? JSON.stringify(params.promptSourceEvidence) : null,
    duration,
    aspectRatio,
    resolution,
    fps: null,
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const lastId = Number(res.lastInsertRowid)
  logTaskStart('VideoTask', 'enqueue', {
    id: lastId,
    configId: config.id ?? params.configId ?? null,
    provider: config.provider,
    storyboardId: params.storyboardId,
	    segmentId: params.segmentId,
	    customRepairShotId: params.customRepairShotId,
	    storyboardVersionId,
	    pipelineQueueTaskId: params.pipelineQueueTaskId,
	    episodeId,
	    dramaId: params.dramaId,
    referenceMode,
    duration,
    aspectRatio,
    resolution,
  })
  logTaskPayload('VideoTask', 'enqueue params', {
    id: lastId,
    config: {
      provider: config.provider,
      configId: config.id ?? params.configId ?? null,
      model: config.model,
      baseUrl: config.baseUrl,
    },
    params: { ...normalizedParams, duration, aspectRatio, resolution },
  })
  startVideoGeneration(lastId, config, normalizedParams).catch(err => {
    logTaskError('VideoTask', 'process', { id: lastId, error: err.message })
    console.error(`Video generation ${lastId} failed:`, err)
  })
  return lastId
}

async function startVideoGeneration(id: number, config: AIConfig, params?: GenerateVideoParams) {
  const delayMs = Number(params?.startDelayMs || 0)
  if (delayMs > 0) {
    await new Promise(resolve => setTimeout(resolve, delayMs))
  }
  await processVideoGeneration(id, config, params)
}

async function processVideoGeneration(id: number, config: AIConfig, params?: GenerateVideoParams) {
  const adapter = getVideoAdapter(config.protocol || config.provider)

  try {
    const rows = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, id)).all()
    const record = rows[0]
    if (!record) return
    if (!isProcessableVideoStatus(record.status)) {
      logTaskWarn('VideoTask', 'superseded-before-provider', { id, status: record.status })
      return
    }
    logTaskProgress('VideoTask', 'build-request', {
      id,
      provider: config.provider,
      storyboardId: record.storyboardId,
      referenceMode: record.referenceMode,
    })
    if (stopVideoGenerationIfTargetInactive(record, 'pre-request')) return

    const resolvedImageUrl = await normalizeVideoReferenceUrl(record.imageUrl)
    const resolvedFirstFrameUrl = await normalizeVideoReferenceUrl(record.firstFrameUrl)
    const resolvedLastFrameUrl = await normalizeVideoReferenceUrl(record.lastFrameUrl)
    const resolvedReferenceImageUrls = await normalizeVideoReferenceUrls(record.referenceImageUrls)
    const resolvedReferenceVideoUrls = normalizeRemoteMediaUrls(params?.referenceVideoUrls)
    const resolvedReferenceAudioUrls = normalizeRemoteMediaUrls(params?.referenceAudioUrls)
    await videoGenerationHookForTests?.('after-reference-normalize', id)
    const [preProviderRecord] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, id)).all()
    if (!preProviderRecord || stopVideoGenerationIfTargetInactive(preProviderRecord, 'pre-provider')) return
    if (!isProcessableVideoStatus(preProviderRecord.status)) {
      logTaskWarn('VideoTask', 'superseded-before-provider', { id, status: preProviderRecord.status })
      return
    }

    // 使用 Adapter 构建请求
    const { url, method, headers, body } = adapter.buildGenerateRequest(config, {
      id: record.id,
      model: record.model,
      prompt: record.prompt,
      referenceMode: record.referenceMode,
      imageUrl: resolvedImageUrl,
      firstFrameUrl: resolvedFirstFrameUrl,
      lastFrameUrl: resolvedLastFrameUrl,
      referenceImageUrls: resolvedReferenceImageUrls ? JSON.stringify(resolvedReferenceImageUrls) : null,
      referenceVideoUrls: resolvedReferenceVideoUrls.length ? JSON.stringify(resolvedReferenceVideoUrls) : null,
      referenceAudioUrls: resolvedReferenceAudioUrls.length ? JSON.stringify(resolvedReferenceAudioUrls) : null,
      referenceSnapshot: record.referenceSnapshot,
      duration: record.duration,
      aspectRatio: record.aspectRatio,
      resolution: record.resolution,
      fps: record.fps,
    })
    logTaskProgress('VideoTask', 'request', {
      id,
      provider: config.provider,
      method,
      url: redactUrl(url),
      model: record.model,
      referenceMode: record.referenceMode,
    })
    logTaskPayload('VideoTask', 'request payload', {
      id,
      method,
      url,
      headers,
      body,
    })

    const resp = await fetchWithTimeout(url, {
      method,
      headers,
      body: JSON.stringify(body),
    }, videoSubmitFetchTimeoutMs, '视频平台提交请求')

    if (!resp.ok) throw new Error(`API error ${resp.status}: ${await resp.text()}`)
    const result = await resp.json() as any

    const { isAsync, taskId, videoUrl } = adapter.parseGenerateResponse(result)

    if (!isAsync && videoUrl) {
      logTaskProgress('VideoTask', 'sync-complete', { id, videoUrl })
      // 同步模式
      await handleVideoComplete(id, videoUrl, record.duration, record.storyboardId)
      return
    }

    const [latestRecord] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, id)).all()
    if (!latestRecord || stopVideoGenerationIfTargetInactive(latestRecord, 'post-request')) return

    // 异步模式：更新 taskId，开始轮询
    db.update(schema.videoGenerations)
      .set({ taskId, updatedAt: now() })
      .where(eq(schema.videoGenerations.id, id))
      .run()
    logTaskProgress('VideoTask', 'poll-start', { id, taskId, provider: config.provider })

    if (getVideoProfile(config.protocol || adapter.provider)?.runtimeBehavior?.videoCompletion === 'webhook') {
      logTaskProgress('VideoTask', 'webhook-wait', { id, taskId, provider: adapter.provider })
      return
    }

    pollVideoTask(id, config, taskId!, record.storyboardId)
  } catch (err: any) {
    logTaskError('VideoTask', 'process', { id, provider: config.provider, error: err.message })
    db.update(schema.videoGenerations)
      .set({ status: 'failed', errorMsg: err.message, updatedAt: now() })
      .where(eq(schema.videoGenerations.id, id))
      .run()
  }
}

export function recoverStuckVideoGenerations(options: { olderThanMs?: number, blankTaskOlderThanMs?: number } = {}) {
  const olderThanMs = Number(options.olderThanMs ?? STUCK_VIDEO_TASK_RECOVERY_MS)
  const blankTaskOlderThanMs = Number(options.blankTaskOlderThanMs ?? INTERRUPTED_VIDEO_SUBMIT_RECOVERY_MS)
  const cutoff = new Date(Date.now() - olderThanMs).toISOString()
  const blankTaskCutoff = new Date(Date.now() - blankTaskOlderThanMs).toISOString()
  const message = '后端重启恢复：视频任务超过30分钟仍处于处理中，已标记失败；请按需重新生成。'
  const interruptedMessage = '后端重启恢复：视频任务还没有拿到视频平台任务号，已标记失败；请重新生成。'
  const blankTaskCondition = or(
    isNull(schema.videoGenerations.taskId),
    eq(schema.videoGenerations.taskId, ''),
  )!
  const asyncBlankTaskCondition = and(
    blankTaskCondition,
    or(
      inArray(schema.videoGenerations.provider, ASYNC_SUBMIT_RECOVERY_PROVIDERS),
      inArray(schema.videoGenerations.model, ASYNC_SUBMIT_RECOVERY_MODELS),
    )!,
  )!
  const blankRows = db.select().from(schema.videoGenerations)
    .where(and(
      eq(schema.videoGenerations.status, 'processing'),
      asyncBlankTaskCondition,
      lt(schema.videoGenerations.updatedAt, blankTaskCutoff),
    ))
    .all()

  const ts = now()
  if (blankRows.length) {
    db.update(schema.videoGenerations)
      .set({ status: 'failed', errorMsg: interruptedMessage, updatedAt: ts, completedAt: ts })
      .where(and(
        eq(schema.videoGenerations.status, 'processing'),
        asyncBlankTaskCondition,
        lt(schema.videoGenerations.updatedAt, blankTaskCutoff),
      ))
      .run()
  }

  const staleRows = db.select().from(schema.videoGenerations)
    .where(and(
      eq(schema.videoGenerations.status, 'processing'),
      lt(schema.videoGenerations.updatedAt, cutoff),
    ))
    .all()

  if (staleRows.length) {
    db.update(schema.videoGenerations)
      .set({ status: 'failed', errorMsg: message, updatedAt: ts, completedAt: ts })
      .where(and(
        eq(schema.videoGenerations.status, 'processing'),
        lt(schema.videoGenerations.updatedAt, cutoff),
      ))
      .run()
  }

  const ids = Array.from(new Set([...blankRows, ...staleRows].map(item => item.id))).sort((a, b) => a - b)
  return { recovered: ids.length, ids }
}

function stopVideoGenerationIfTargetInactive(record: typeof schema.videoGenerations.$inferSelect, phase: string) {
  const reason = getVideoGenerationTargetError(record)
  if (!reason) return false
  db.update(schema.videoGenerations)
    .set({ status: 'failed', errorMsg: reason, updatedAt: now() })
    .where(eq(schema.videoGenerations.id, record.id))
    .run()
  logTaskWarn('VideoTask', 'target-inactive', {
    id: record.id,
    phase,
    storyboardId: record.storyboardId,
    dramaId: record.dramaId,
    reason,
  })
  return true
}

function stopCompletedVideoIfTargetInactive(
  record: typeof schema.videoGenerations.$inferSelect,
  phase: string,
  updates: {
    videoUrl?: string | null
    localPath?: string | null
  },
) {
  const reason = getVideoGenerationTargetError(record)
  if (!reason) return false
  db.update(schema.videoGenerations)
    .set({
      ...updates,
      status: 'completed',
      errorMsg: reason,
      completedAt: now(),
      updatedAt: now(),
    })
    .where(eq(schema.videoGenerations.id, record.id))
    .run()
  logTaskWarn('VideoTask', 'target-inactive', {
    id: record.id,
    phase,
    storyboardId: record.storyboardId,
    dramaId: record.dramaId,
    reason,
  })
  return true
}

async function normalizeVideoReferenceUrl(value: string | null | undefined): Promise<string | null> {
  const raw = String(value || '').trim()
  if (!raw) return null
  if (raw.startsWith('data:image/')) return raw
  if (raw.startsWith('static/') || raw.startsWith('/static/')) {
    const localPath = raw.startsWith('/static/') ? raw.slice(1) : raw
    try {
      return await readImageAsCompressedDataUrl(localPath)
    } catch (err) {
      logTaskWarn('VideoTask', 'reference-read-failed', { path: localPath, error: (err as Error).message })
      return null
    }
  }
  return raw
}

async function normalizeVideoReferenceUrls(raw: string | null | undefined): Promise<string[]> {
  if (!raw) return []
  let refs: string[] = []
  try {
    refs = JSON.parse(raw)
  } catch {
    refs = []
  }
  const normalized = await Promise.all(
    Array.from(new Set(refs.map((item) => String(item || '').trim()).filter(Boolean))).map((item) => normalizeVideoReferenceUrl(item)),
  )
  return normalized.filter((item): item is string => !!item)
}

function normalizeRemoteMediaUrls(values?: string[] | null): string[] {
  if (!Array.isArray(values)) return []
  return Array.from(new Set(values.map((item) => String(item || '').trim()).filter((item) => /^https?:\/\//.test(item))))
}

async function pollVideoTask(id: number, config: AIConfig, taskId: string, storyboardId?: number | null) {
  const adapter = getVideoAdapter(config.protocol || config.provider)

  for (let i = 0; i < videoPollMaxAttempts; i++) {
    await new Promise(r => setTimeout(r, videoPollIntervalMs))
    const [record] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, id)).all()
    if (!record || stopVideoGenerationIfTargetInactive(record, 'poll')) return
    try {
      const { url, method, headers } = adapter.buildPollRequest(config, taskId)
      logTaskProgress('VideoTask', 'poll-request', {
        id,
        taskId,
        provider: config.provider,
        method,
        url: redactUrl(url),
        attempt: i + 1,
      })
      const resp = await fetchWithTimeout(url, { method, headers }, videoPollFetchTimeoutMs, 'Poll request')
      if (!resp.ok) {
        const raw = await resp.text().catch(() => '')
        const message = `API error ${resp.status}: ${raw || resp.statusText}`
        if (resp.status >= 400 && resp.status < 500) {
          logTaskError('VideoTask', 'poll-client-failed', { id, taskId, error: message })
          db.update(schema.videoGenerations)
            .set({ status: 'failed', errorMsg: message, updatedAt: now() })
            .where(eq(schema.videoGenerations.id, id))
            .run()
          return
        }
        throw new Error(message)
      }
      const result = await resp.json() as any

      const pollResp = adapter.parsePollResponse(result)

      if (pollResp.status === 'completed' && pollResp.videoUrl) {
        logTaskSuccess('VideoTask', 'poll-complete', { id, taskId, videoUrl: pollResp.videoUrl })
        await handleVideoComplete(id, pollResp.videoUrl, null, storyboardId)
        return
      }
      if (pollResp.status === 'failed') {
        const message = normalizeProviderError(pollResp.error || 'Video generation failed')
        logTaskError('VideoTask', 'poll-failed', { id, taskId, error: message })
        db.update(schema.videoGenerations)
          .set({ status: 'failed', errorMsg: message, updatedAt: now() })
          .where(eq(schema.videoGenerations.id, id))
          .run()
        return
      }
    } catch (err: any) {
      if (i === videoPollMaxAttempts - 1) {
        const message = normalizeProviderError(err)
        logTaskError('VideoTask', 'poll-timeout', { id, taskId, error: message })
        db.update(schema.videoGenerations)
          .set({ status: 'failed', errorMsg: `Timeout: ${message}`, updatedAt: now() })
          .where(eq(schema.videoGenerations.id, id))
          .run()
        return
      }
      logTaskWarn('VideoTask', 'poll-retry', { id, taskId, attempt: i + 1, error: normalizeProviderError(err) })
    }
  }
}

async function handleVideoComplete(id: number, videoUrl: string, duration: number | null | undefined, storyboardId?: number | null) {
  const [record] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, id)).all()
  if (!record || stopVideoGenerationIfTargetInactive(record, 'pre-download')) return
  if (!isProcessableVideoStatus(record.status)) {
    logTaskWarn('VideoTask', 'superseded-before-download', { id, status: record.status })
    return
  }

  const localPath = await downloadFile(videoUrl, 'videos')
  const [latestRecord] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, id)).all()
  if (!latestRecord || stopCompletedVideoIfTargetInactive(latestRecord, 'post-download', { videoUrl, localPath })) return
	  db.update(schema.videoGenerations)
	    .set({ videoUrl, localPath, status: 'completed', errorMsg: null, completedAt: now(), updatedAt: now() })
	    .where(eq(schema.videoGenerations.id, id))
	    .run()
	  logTaskSuccess('VideoTask', 'downloaded', { id, localPath, storyboardId, duration })

	  try {
		    applyVideoGenerationToTarget(id, { respectPipelineOwner: true, respectCurrentIntent: true })
	  } catch (err) {
	    const message = normalizeTargetApplyError(err)
    db.update(schema.videoGenerations)
      .set({
        status: 'completed',
        errorMsg: message,
        completedAt: now(),
        updatedAt: now(),
      })
      .where(eq(schema.videoGenerations.id, id))
      .run()
	    logTaskWarn('VideoTask', 'target-apply-skipped', {
	      id,
	      storyboardId: record.storyboardId,
	      segmentId: record.segmentId,
	      customRepairShotId: record.customRepairShotId,
	      reason: message,
	    })
	  }
		}
