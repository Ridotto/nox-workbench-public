import { db, schema } from '../db/index.js'
import { and, eq, inArray, lt } from 'drizzle-orm'
import fs from 'node:fs'
import sharp from 'sharp'
import { ensureConfigRuntimeSupport, getActiveConfig, getConfigByIdForService } from './ai.js'
import { now } from '../utils/response.js'
import { downloadFile, getAbsolutePath, readImageAsCompressedDataUrl, saveBase64Image } from '../utils/storage.js'
import { getImageAdapter } from './adapters/registry'
import type { AIConfig } from './adapters/types'
import { logTaskError, logTaskPayload, logTaskProgress, logTaskStart, logTaskSuccess, logTaskWarn, redactUrl } from '../utils/task-logger.js'
import { applyImageGenerationToTarget, isStaleGenerationTargetError } from './generation-history.js'
import { getImageGenerationTargetError } from './generation-target-guards.js'
import { getProviderProfile } from './adapters/profiles'
import { assertEpisodeMediaProductionAllowed } from './pipeline-governance.js'
import { normalizeImageQualityForConfig, normalizeImageSizeForConfig } from './image-capabilities.js'
import { imageGenerationRequiresMediaProductionGate, normalizeImageGenerationTargetType } from './image-target-types.js'

interface GenerateImageParams {
  storyboardId?: number
  dramaId?: number
  episodeId?: number | null
  sceneId?: number
  characterId?: number
	  propId?: number
	  targetType?: string
	  segmentId?: number
	  imageType?: string
  prompt: string
  label?: string
  model?: string
  size?: string
  quality?: string
  referenceImages?: string[]
  referenceSnapshot?: unknown
  promptSourceEvidence?: unknown
  frameType?: string
  configId?: number
  startDelayMs?: number
}

type ImageGenerationHookEvent = 'after-reference-normalize'
let imageGenerationHookForTests: ((event: ImageGenerationHookEvent, id: number) => void | Promise<void>) | null = null
const DEFAULT_IMAGE_POLL_INTERVAL_MS = 5_000
const DEFAULT_IMAGE_POLL_MAX_ATTEMPTS = 120
const DEFAULT_IMAGE_POLL_MAX_DURATION_MS = 600_000
let imagePollIntervalMs = DEFAULT_IMAGE_POLL_INTERVAL_MS
let imagePollMaxAttempts = DEFAULT_IMAGE_POLL_MAX_ATTEMPTS
let imagePollMaxDurationMs = DEFAULT_IMAGE_POLL_MAX_DURATION_MS
export const STUCK_IMAGE_TASK_RECOVERY_MS = 30 * 60 * 1000
export const IMAGE_GENERATION_CANCELLED_MESSAGE = '用户已停止图片生成。'
export const IMAGE_GENERATION_CANCELLED_STATUS = 'cancelled'

export function __setImageGenerationHook_FOR_TESTS(
  hook?: ((event: ImageGenerationHookEvent, id: number) => void | Promise<void>) | null,
) {
  imageGenerationHookForTests = hook || null
}

export function __setImageGenerationTiming_FOR_TESTS(options?: {
  pollIntervalMs?: number
  pollMaxAttempts?: number
  pollMaxDurationMs?: number
} | null) {
  imagePollIntervalMs = options?.pollIntervalMs ?? DEFAULT_IMAGE_POLL_INTERVAL_MS
  imagePollMaxAttempts = options?.pollMaxAttempts ?? DEFAULT_IMAGE_POLL_MAX_ATTEMPTS
  imagePollMaxDurationMs = options?.pollMaxDurationMs ?? DEFAULT_IMAGE_POLL_MAX_DURATION_MS
}

export function getImageGenerationPollingBudgetMs() {
  return imagePollMaxDurationMs
}

function sanitizeProviderErrorText(raw: unknown, config?: AIConfig) {
  let text = typeof raw === 'string' ? raw : String(raw || '')
  if (config?.apiKey) text = text.split(config.apiKey).join('[redacted]')
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/(api[_-]?key|access[_-]?token|token)["']?\s*[:=]\s*["']?[^"',\s}]+/gi, '$1=[redacted]')
    .slice(0, 500)
}

function parseProviderErrorText(raw: string, fallback: string) {
  try {
    const payload = JSON.parse(raw || '{}')
    return String(
      payload?.error?.message
      || payload?.error_msg
      || payload?.message
      || payload?.msg
      || payload?.error
      || fallback,
    )
  } catch {
    return raw.slice(0, 240) || fallback
  }
}

async function readGeneratedImageMetadata(localPath: string) {
  const filePath = getAbsolutePath(localPath)
  if (!fs.existsSync(filePath)) {
    logTaskWarn('ImageTask', 'metadata-skipped-missing-file', {
      localPath,
      reason: '下载流程未返回可读本地文件，已跳过尺寸读取',
    })
    return {
      width: null,
      height: null,
    }
  }
  const metadata = await sharp(filePath).metadata()
  return {
    width: Number(metadata.width || 0) || null,
    height: Number(metadata.height || 0) || null,
  }
}

function failImageGeneration(id: number, errorMsg: string) {
  db.update(schema.imageGenerations)
    .set({ status: 'failed', errorMsg, updatedAt: now() })
    .where(and(
      eq(schema.imageGenerations.id, id),
      eq(schema.imageGenerations.status, 'processing'),
    ))
    .run()
}

function loadImageGeneration(id: number) {
  return db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id)).all()[0] || null
}

function isCancelledImageGeneration(record: typeof schema.imageGenerations.$inferSelect | null | undefined) {
  const status = String(record?.status || '').trim().toLowerCase()
  return status === IMAGE_GENERATION_CANCELLED_STATUS
    || status === 'canceled'
    || String(record?.errorMsg || '').includes(IMAGE_GENERATION_CANCELLED_MESSAGE)
}

function loadActiveImageGeneration(id: number, phase: string, options: { allowCancelled?: boolean } = {}) {
  const record = loadImageGeneration(id)
  if (!record) return null
  if (record.status === 'processing') return record
  if (options.allowCancelled && isCancelledImageGeneration(record)) return record
  if (record.status !== 'processing') {
    logTaskWarn('ImageTask', 'skip-non-processing', { id, phase, status: record.status })
    return null
  }
  return record
}

export function cancelImageGeneration(id: number) {
  const imageId = Number(id || 0)
  if (!imageId) throw new Error('Image generation not found')
  const record = loadImageGeneration(imageId)
  if (!record) throw new Error('Image generation not found')
  if (record.status !== 'processing') return record
  const ts = now()
  db.update(schema.imageGenerations)
    .set({
      status: IMAGE_GENERATION_CANCELLED_STATUS,
      errorMsg: IMAGE_GENERATION_CANCELLED_MESSAGE,
      completedAt: ts,
      updatedAt: ts,
    })
    .where(and(
      eq(schema.imageGenerations.id, imageId),
      eq(schema.imageGenerations.status, 'processing'),
    ))
    .run()
  return loadImageGeneration(imageId) || record
}

function getImageProfile(protocol: unknown) {
  return getProviderProfile(protocol)
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? id : null
}

function resolveImageGenerationTargetType(params: GenerateImageParams) {
  const explicit = String(params.targetType || '').trim()
  if (explicit) return normalizeImageGenerationTargetType(explicit)
  if (params.characterId) return 'character'
  if (params.sceneId) return 'scene'
  if (params.propId) return 'prop'
  if (params.segmentId) return 'segment_storyboard'
  return normalizeImageGenerationTargetType()
}

function mergeEpisodeId(current: number | null, candidate: number | null, label: string) {
  if (!candidate) return current
  if (current && current !== candidate) {
    throw new Error(`Image generation ${label} episode does not match the selected episode`)
  }
  return candidate
}

function sceneCanProduceForEpisode(scene: typeof schema.scenes.$inferSelect | undefined, episodeId: number | null) {
  if (!scene || !episodeId) return false
  if (scene.isGlobal) return true
  const [link] = db.select().from(schema.episodeScenes)
    .where(and(
      eq(schema.episodeScenes.episodeId, episodeId),
      eq(schema.episodeScenes.sceneId, scene.id),
    ))
    .all()
  return Boolean(link)
}

function resolveImageGenerationEpisodeId(params: GenerateImageParams) {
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

  if (params.sceneId) {
    const [scene] = db.select().from(schema.scenes)
      .where(eq(schema.scenes.id, params.sceneId))
      .all()
    const sceneEpisodeId = positiveId(scene?.episodeId)
    if (!episodeId || sceneEpisodeId === episodeId || !sceneCanProduceForEpisode(scene, episodeId)) {
      episodeId = mergeEpisodeId(episodeId, sceneEpisodeId, 'scene')
    }
  }

  return episodeId
}

export async function generateImage(params: GenerateImageParams): Promise<number> {
  const ts = now()
  const config = params.configId
    ? getConfigByIdForService(params.configId, 'image')
    : getActiveConfig('image')
  if (!config) throw new Error('No active image AI config')
  ensureConfigRuntimeSupport(config, 'image')
  if (!config.model) {
    throw new Error(`图片 AI 配置「${config.name || config.provider}」缺少 model`)
  }
  const targetType = resolveImageGenerationTargetType(params)
  const episodeId = resolveImageGenerationEpisodeId(params)
  if (imageGenerationRequiresMediaProductionGate({
    targetType,
    imageType: params.imageType,
    frameType: params.frameType,
    storyboardId: params.storyboardId,
    segmentId: params.segmentId,
  })) {
    assertEpisodeMediaProductionAllowed(episodeId)
  }
  const resolvedModel = params.model || config.model
  const modelAwareConfig = { ...config, model: resolvedModel }
  const resolvedSize = normalizeImageSizeForConfig(modelAwareConfig, params.size)
  const resolvedQuality = normalizeImageQualityForConfig(modelAwareConfig, params.quality)

  const res = db.insert(schema.imageGenerations).values({
    storyboardId: params.storyboardId,
    dramaId: params.dramaId,
    episodeId,
    sceneId: params.sceneId,
	    characterId: params.characterId,
	    propId: params.propId,
	    targetType,
	    segmentId: params.segmentId,
	    imageType: params.imageType,
    prompt: params.prompt,
    label: params.label,
    model: resolvedModel,
    provider: config.provider,
    size: resolvedSize,
    quality: resolvedQuality,
    frameType: params.frameType,
    referenceImages: params.referenceImages ? JSON.stringify(params.referenceImages) : null,
    referenceSnapshot: params.referenceSnapshot ? JSON.stringify(params.referenceSnapshot) : null,
    promptSourceEvidence: params.promptSourceEvidence ? JSON.stringify(params.promptSourceEvidence) : null,
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const lastId = Number(res.lastInsertRowid)
  logTaskStart('ImageTask', 'enqueue', {
    id: lastId,
    provider: config.provider,
    storyboardId: params.storyboardId,
    episodeId,
    sceneId: params.sceneId,
	    characterId: params.characterId,
	    propId: params.propId,
	    targetType,
	    frameType: params.frameType,
    model: resolvedModel,
  })
  logTaskPayload('ImageTask', 'enqueue params', {
    id: lastId,
    config: {
      provider: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
    },
    params,
  })
  startImageGeneration(lastId, config, params.startDelayMs).catch(err => {
    logTaskError('ImageTask', 'process', { id: lastId, error: err.message })
    console.error(`Image generation ${lastId} failed:`, err)
  })
  return lastId
}

async function startImageGeneration(id: number, config: AIConfig, startDelayMs = 0) {
  if (startDelayMs > 0) {
    await new Promise(resolve => setTimeout(resolve, startDelayMs))
  }
  await processImageGeneration(id, config)
}

async function processImageGeneration(id: number, config: AIConfig) {
  const adapter = getImageAdapter(config.protocol || config.provider)

  try {
    const record = loadActiveImageGeneration(id, 'build-request')
    if (!record) return
    logTaskProgress('ImageTask', 'build-request', {
      id,
      provider: config.provider,
      storyboardId: record.storyboardId,
      sceneId: record.sceneId,
      characterId: record.characterId,
      frameType: record.frameType,
    })
    if (stopImageGenerationIfTargetInactive(record, 'pre-request')) return

    // 使用 Adapter 构建请求
    const resolvedReferenceImages = await normalizeReferenceImages(record.referenceImages)
    await imageGenerationHookForTests?.('after-reference-normalize', id)
    const preProviderRecord = loadActiveImageGeneration(id, 'pre-provider')
    if (!preProviderRecord || stopImageGenerationIfTargetInactive(preProviderRecord, 'pre-provider')) return

    const { url, method, headers, body } = adapter.buildGenerateRequest(config, {
      id: record.id,
      model: record.model,
      prompt: record.prompt,
      size: record.size,
      quality: record.quality,
      frameType: record.frameType,
      referenceImages: resolvedReferenceImages ? JSON.stringify(resolvedReferenceImages) : null,
    })
    logTaskProgress('ImageTask', 'request', {
      id,
      provider: config.provider,
      method,
      url: redactUrl(url),
      model: record.model,
    })
    logTaskPayload('ImageTask', 'request payload', {
      id,
      method,
      url,
      headers,
      body,
    })

    const resp = await fetch(url, {
      method,
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(600_000),
    })

    if (!resp.ok) throw new Error(`API error ${resp.status}: ${await resp.text()}`)
    const result = await resp.json() as any
    logTaskPayload('ImageTask', 'response payload', {
      id,
      provider: config.provider,
      result,
    })

    if (!loadActiveImageGeneration(id, 'post-provider', { allowCancelled: true })) return

    const { isAsync, taskId, imageUrl } = adapter.parseGenerateResponse(result)

    if (!isAsync && imageUrl) {
      logTaskProgress('ImageTask', 'sync-complete', { id, imageUrl })
      // 同步模式：直接下载图片
      await handleImageComplete(id, config.provider, imageUrl)
      return
    }

    if (!isAsync && !imageUrl) {
      // 同步模式但无 URL（Gemini 等返回 base64）
      const b64 = adapter.extractImageBase64(result)
      if (b64) {
        logTaskProgress('ImageTask', 'sync-base64-complete', { id, mimeType: b64.mimeType })
        await handleImageCompleteBase64(id, config.provider, b64.data, b64.mimeType)
        return
      }
      throw new Error('No image URL or base64 data in response')
    }

    const latestRecord = loadActiveImageGeneration(id, 'post-request', { allowCancelled: true })
    if (!latestRecord || stopImageGenerationIfTargetInactive(latestRecord, 'post-request')) return

    // 异步模式：更新 taskId，开始轮询；若用户已停止，保留 cancelled 状态但继续接收晚到结果。
    db.update(schema.imageGenerations)
      .set({ taskId, updatedAt: now() })
      .where(and(
        eq(schema.imageGenerations.id, id),
        inArray(schema.imageGenerations.status, ['processing', IMAGE_GENERATION_CANCELLED_STATUS]),
      ))
      .run()
    logTaskProgress('ImageTask', 'poll-start', { id, taskId, provider: config.provider })
    pollImageTask(id, config, taskId!)
  } catch (err: any) {
    logTaskError('ImageTask', 'process', { id, provider: config.provider, error: err.message })
    failImageGeneration(id, err.message)
  }
}

function stopImageGenerationIfTargetInactive(record: typeof schema.imageGenerations.$inferSelect, phase: string) {
  const reason = getImageGenerationTargetError(record)
  if (!reason) return false
  failImageGeneration(record.id, reason)
  logTaskWarn('ImageTask', 'target-inactive', {
    id: record.id,
    phase,
    storyboardId: record.storyboardId,
    sceneId: record.sceneId,
    characterId: record.characterId,
    propId: record.propId,
    reason,
  })
  return true
}

function stopCompletedImageIfTargetInactive(
  record: typeof schema.imageGenerations.$inferSelect,
  phase: string,
  updates: {
    imageUrl?: string | null
    localPath?: string | null
  },
) {
  const reason = getImageGenerationTargetError(record)
  if (!reason) return false
  db.update(schema.imageGenerations)
    .set({
      ...updates,
      status: 'completed',
      errorMsg: reason,
      completedAt: now(),
      updatedAt: now(),
    })
    .where(eq(schema.imageGenerations.id, record.id))
    .run()
  logTaskWarn('ImageTask', 'target-inactive', {
    id: record.id,
    phase,
    storyboardId: record.storyboardId,
    sceneId: record.sceneId,
    characterId: record.characterId,
    propId: record.propId,
    reason,
  })
  return true
}

async function normalizeReferenceImages(raw: string | null | undefined): Promise<string[]> {
  if (!raw) return []
  let refs: string[] = []
  try {
    refs = JSON.parse(raw)
  } catch {
    refs = []
  }

  const deduped = Array.from(
    new Set(
      refs
        .map((item) => String(item || '').trim())
        .filter(Boolean),
    ),
  )

  const normalized = await Promise.all(deduped.map(async (value) => {
    if (value.startsWith('data:image/')) return value
    if (value.startsWith('static/') || value.startsWith('/static/')) {
      const localPath = value.startsWith('/static/') ? value.slice(1) : value
      try {
        return await readImageAsCompressedDataUrl(localPath)
      } catch (err) {
        logTaskWarn('ImageTask', 'reference-read-failed', { path: localPath, error: (err as Error).message })
        return null
      }
    }
    return value
  }))

  return normalized.filter((item): item is string => !!item).slice(0, 6)
}

async function pollImageTask(id: number, config: AIConfig, taskId: string) {
  const adapter = getImageAdapter(config.protocol || config.provider)
  const startedAt = Date.now()
  const maxDurationMs = imagePollMaxDurationMs

  for (let i = 0; i < imagePollMaxAttempts; i++) {
    if (Date.now() - startedAt >= maxDurationMs) {
      logTaskError('ImageTask', 'poll-timeout', { id, taskId, error: 'Polling exceeded 10 minutes' })
      failImageGeneration(id, 'Timeout: Polling exceeded 10 minutes')
      return
    }
    await new Promise(r => setTimeout(r, imagePollIntervalMs))
    const record = loadActiveImageGeneration(id, 'poll', { allowCancelled: true })
    if (!record || stopImageGenerationIfTargetInactive(record, 'poll')) return
    if (Date.now() - startedAt >= maxDurationMs) {
      logTaskError('ImageTask', 'poll-timeout', { id, taskId, error: 'Polling exceeded 10 minutes' })
      failImageGeneration(id, 'Timeout: Polling exceeded 10 minutes')
      return
    }
    try {
      const { url, method, headers } = adapter.buildPollRequest(config, taskId)
      logTaskProgress('ImageTask', 'poll-request', {
        id,
        taskId,
        provider: config.provider,
        method,
        url: redactUrl(url),
        attempt: i + 1,
      })
      const remainingMs = Math.max(1_000, maxDurationMs - (Date.now() - startedAt))
      const resp = await fetch(url, {
        method,
        headers,
        signal: AbortSignal.timeout(remainingMs),
      })
      if (!resp.ok) {
        const raw = sanitizeProviderErrorText(await resp.text().catch(() => ''), config)
        const providerMessage = parseProviderErrorText(raw, resp.statusText)
        const message = `图片任务轮询失败（${resp.status}）：${providerMessage}`
        if (resp.status === 429) {
          logTaskWarn('ImageTask', 'poll-rate-limited', { id, taskId, attempt: i + 1, error: message })
          if (i === imagePollMaxAttempts - 1) {
            failImageGeneration(id, `图片服务限流，轮询已停止：${providerMessage}`)
            return
          }
          continue
        }
        if (resp.status >= 400 && resp.status < 500) {
          logTaskError('ImageTask', 'poll-client-failed', { id, taskId, error: message })
          failImageGeneration(id, message)
          return
        }
        throw new Error(message)
      }
      const result = await resp.json() as any

      const pollResp = adapter.parsePollResponse(result)

      if (pollResp.status === 'completed' && pollResp.imageUrl) {
        if (!loadActiveImageGeneration(id, 'poll-complete', { allowCancelled: true })) return
        logTaskSuccess('ImageTask', 'poll-complete', { id, taskId, imageUrl: pollResp.imageUrl })
        await handleImageComplete(id, config.provider, pollResp.imageUrl)
        return
      }
      if (pollResp.status === 'completed' && getImageProfile(config.protocol || adapter.provider)?.runtimeBehavior?.imageCompletionPayload === 'base64') {
        if (!loadActiveImageGeneration(id, 'poll-base64-complete', { allowCancelled: true })) return
        const b64 = adapter.extractImageBase64(result)
        if (b64) {
          logTaskSuccess('ImageTask', 'poll-base64-complete', { id, taskId, mimeType: b64.mimeType })
          await handleImageCompleteBase64(id, config.provider, b64.data, b64.mimeType)
          return
        }
      }
      if (pollResp.status === 'failed') {
        logTaskError('ImageTask', 'poll-failed', { id, taskId, error: pollResp.error || 'Generation failed' })
        throw new Error(pollResp.error || 'Generation failed')
      }
    } catch (err: any) {
      if (i === imagePollMaxAttempts - 1 || Date.now() - startedAt >= maxDurationMs) {
        logTaskError('ImageTask', 'poll-timeout', { id, taskId, error: err.message })
        failImageGeneration(id, `Timeout: ${sanitizeProviderErrorText(err.message, config)}`)
        return
      }
      logTaskWarn('ImageTask', 'poll-retry', { id, taskId, attempt: i + 1, error: sanitizeProviderErrorText(err.message, config) })
    }
  }
}

export function recoverStuckImageGenerations(options: { olderThanMs?: number } = {}) {
  const olderThanMs = Number(options.olderThanMs ?? STUCK_IMAGE_TASK_RECOVERY_MS)
  const cutoff = new Date(Date.now() - olderThanMs).toISOString()
  const message = '后端重启恢复：图片任务超过30分钟仍处于处理中，已标记失败；请按需重新生成。'
  const rows = db.select().from(schema.imageGenerations)
    .where(and(
      eq(schema.imageGenerations.status, 'processing'),
      lt(schema.imageGenerations.updatedAt, cutoff),
    ))
    .all()
  if (!rows.length) return { recovered: 0, ids: [] as number[] }

  const ts = now()
  db.update(schema.imageGenerations)
    .set({ status: 'failed', errorMsg: message, updatedAt: ts, completedAt: ts })
    .where(and(
      eq(schema.imageGenerations.status, 'processing'),
      lt(schema.imageGenerations.updatedAt, cutoff),
    ))
    .run()
  return { recovered: rows.length, ids: rows.map(item => item.id) }
}

async function handleImageComplete(id: number, provider: string, imageUrl: string) {
  const record = loadActiveImageGeneration(id, 'pre-download', { allowCancelled: true })
  if (!record || stopImageGenerationIfTargetInactive(record, 'pre-download')) return
  const wasCancelled = isCancelledImageGeneration(record)

  const localPath = await downloadFile(imageUrl, 'images')
  const latestRecord = loadActiveImageGeneration(id, 'post-download', { allowCancelled: true })
  if (!latestRecord || stopCompletedImageIfTargetInactive(latestRecord, 'post-download', { imageUrl, localPath })) return
  const imageInfo = await readGeneratedImageMetadata(localPath)

  const updateResult = db.update(schema.imageGenerations)
    .set({
      imageUrl,
      localPath,
      status: 'completed',
      width: imageInfo.width,
      height: imageInfo.height,
      completedAt: now(),
      updatedAt: now(),
    })
    .where(and(
      eq(schema.imageGenerations.id, id),
      inArray(schema.imageGenerations.status, ['processing', IMAGE_GENERATION_CANCELLED_STATUS]),
    ))
    .run() as { changes?: number }
  if (updateResult.changes === 0) return
  logTaskSuccess('ImageTask', 'downloaded', { id, provider, localPath })
  if (wasCancelled) {
    logTaskWarn('ImageTask', 'cancelled-result-retained', { id, provider, localPath })
    return
  }
  if (record) {
    try {
      applyImageGenerationToTarget(id, { respectCurrentIntent: true })
    } catch (err) {
      if (!isStaleGenerationTargetError(err)) throw err
      db.update(schema.imageGenerations)
        .set({
          status: 'completed',
          errorMsg: (err as Error).message,
          completedAt: now(),
          updatedAt: now(),
        })
        .where(eq(schema.imageGenerations.id, id))
        .run()
      logTaskWarn('ImageTask', 'stale-target-skipped', { id, storyboardId: record.storyboardId, reason: (err as Error).message })
    }
  }
}

async function handleImageCompleteBase64(id: number, provider: string, base64Data: string, mimeType: string) {
  const record = loadActiveImageGeneration(id, 'pre-save-base64', { allowCancelled: true })
  if (!record || stopImageGenerationIfTargetInactive(record, 'pre-save-base64')) return
  const wasCancelled = isCancelledImageGeneration(record)

  const localPath = await saveBase64Image(base64Data, mimeType, 'images')
  const latestRecord = loadActiveImageGeneration(id, 'post-save-base64', { allowCancelled: true })
  if (!latestRecord || stopCompletedImageIfTargetInactive(latestRecord, 'post-save-base64', { localPath })) return
  const imageInfo = await readGeneratedImageMetadata(localPath)

  const updateResult = db.update(schema.imageGenerations)
    .set({
      localPath,
      status: 'completed',
      width: imageInfo.width,
      height: imageInfo.height,
      completedAt: now(),
      updatedAt: now(),
    })
    .where(and(
      eq(schema.imageGenerations.id, id),
      inArray(schema.imageGenerations.status, ['processing', IMAGE_GENERATION_CANCELLED_STATUS]),
    ))
    .run() as { changes?: number }
  if (updateResult.changes === 0) return
  logTaskSuccess('ImageTask', 'saved-base64', { id, provider, mimeType, localPath })
  if (wasCancelled) {
    logTaskWarn('ImageTask', 'cancelled-result-retained', { id, provider, mimeType, localPath })
    return
  }
  if (record) {
    try {
      applyImageGenerationToTarget(id, { respectCurrentIntent: true })
    } catch (err) {
      if (!isStaleGenerationTargetError(err)) throw err
      db.update(schema.imageGenerations)
        .set({
          status: 'completed',
          errorMsg: (err as Error).message,
          completedAt: now(),
          updatedAt: now(),
        })
        .where(eq(schema.imageGenerations.id, id))
        .run()
      logTaskWarn('ImageTask', 'stale-target-skipped', { id, storyboardId: record.storyboardId, reason: (err as Error).message })
    }
  }
}
