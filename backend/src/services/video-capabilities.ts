import { db, schema } from '../db/index.js'
import { eq } from 'drizzle-orm'
import { parseProtocolSettings, resolveProtocol } from './provider-protocols.js'
import type { AIConfig } from './ai.js'
import { getActiveEpisode } from './production-guards.js'

export type FpsSupportMethod = 'unsupported' | 'prompt-flag' | 'api-parameter'

export interface VideoCapabilities {
  protocol: string
  aspectRatios: string[]
  resolutions: string[]
  fpsOptions: number[]
  fpsSupportMethod: FpsSupportMethod
  minDurationSeconds: number
  maxDurationSeconds: number
  maxReferenceImages: number
  notes: string[]
}

export interface VideoCapabilityInput {
  provider?: unknown
  protocol?: unknown
  model?: unknown
  settings?: unknown
}

const PRODUCT_MAX_DURATION_SECONDS = 15
const STORYBOARD_MIN_DURATION_SECONDS = 1
const STORYBOARD_MAX_DURATION_SECONDS = PRODUCT_MAX_DURATION_SECONDS

export interface StoryboardDurationRange {
  minDurationSeconds: number
  maxDurationSeconds: number
}

function normalizeDuration(value: unknown, fallback: number) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.round(parsed)
}

function normalizePositiveInteger(value: unknown, fallback: number) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.round(parsed)
}

function normalizeCapabilityKey(input: VideoCapabilityInput) {
  return resolveProtocol({
    provider: input.provider,
    protocol: input.protocol,
    settings: input.settings,
  })
}

function normalizeNotes(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback
  const notes = value.map(item => String(item || '').trim()).filter(Boolean)
  return notes.length ? notes : fallback
}

function normalizeStringOptions(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback
  const options = value.map(item => String(item || '').trim()).filter(Boolean)
  return options.length ? Array.from(new Set(options)) : fallback
}

function filterStringOptions(options: string[], allowed: string[], fallback: string[]) {
  const filtered = options.filter(item => allowed.includes(item))
  return filtered.length ? filtered : fallback
}

function normalizeModelName(value: unknown): string {
  if (Array.isArray(value)) return normalizeModelName(value[0])
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    if (trimmed.startsWith('[')) {
      try {
        return normalizeModelName(JSON.parse(trimmed))
      } catch {
        return trimmed.toLowerCase()
      }
    }
    return trimmed.toLowerCase()
  }
  return ''
}

function enforceCoolModelCapabilities(caps: VideoCapabilities, model: string): VideoCapabilities {
  if (model !== 'r_sd2') return caps

  const minDurationSeconds = Math.max(caps.minDurationSeconds, 10)
  const maxDurationSeconds = Math.max(minDurationSeconds, Math.min(caps.maxDurationSeconds, 15))
  return {
    ...caps,
    minDurationSeconds,
    maxDurationSeconds,
    resolutions: filterStringOptions(caps.resolutions, ['480p', '720p'], ['480p', '720p']),
  }
}

function applyConfiguredCapabilities(base: VideoCapabilities, input: VideoCapabilityInput): VideoCapabilities {
  const settings = parseProtocolSettings(input.settings)
  const raw = (settings.video_capabilities || settings.videoCapabilities) as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base

  const minDurationSeconds = normalizeDuration(
    raw.min_duration_seconds ?? raw.minDurationSeconds,
    base.minDurationSeconds,
  )
  const maxDurationSeconds = normalizeDuration(
    raw.max_duration_seconds ?? raw.maxDurationSeconds,
    base.maxDurationSeconds,
  )

  return {
    ...base,
    minDurationSeconds: Math.max(1, Math.min(minDurationSeconds, maxDurationSeconds)),
    maxDurationSeconds: Math.max(minDurationSeconds, maxDurationSeconds),
    maxReferenceImages: normalizePositiveInteger(
      raw.max_reference_images ?? raw.maxReferenceImages,
      base.maxReferenceImages,
    ),
    aspectRatios: normalizeStringOptions(
      raw.aspect_ratios ?? raw.aspectRatios,
      base.aspectRatios,
    ),
    resolutions: normalizeStringOptions(
      raw.resolutions,
      base.resolutions,
    ),
    notes: normalizeNotes(raw.notes, base.notes),
  }
}

export function getVideoCapabilities(input: VideoCapabilityInput): VideoCapabilities {
  const protocol = normalizeCapabilityKey(input)
  let base: VideoCapabilities

  if (protocol === 'minimax') {
    base = {
      protocol,
      aspectRatios: ['9:16', '16:9', '1:1'],
      resolutions: ['720p', '1080p'],
      fpsOptions: [],
      fpsSupportMethod: 'unsupported',
      minDurationSeconds: 1,
      maxDurationSeconds: PRODUCT_MAX_DURATION_SECONDS,
      maxReferenceImages: 6,
      notes: [],
    }
    return applyConfiguredCapabilities(base, input)
  }

  if (protocol === 'volcengine') {
    base = {
      protocol,
      aspectRatios: ['9:16', '16:9', '1:1'],
      resolutions: ['720p', '1080p'],
      fpsOptions: [],
      fpsSupportMethod: 'unsupported',
      minDurationSeconds: 4,
      maxDurationSeconds: 15,
      maxReferenceImages: 9,
      notes: ['Seedance adapter accepts 4-15s duration and passes resolution as an API parameter.'],
    }
    return applyConfiguredCapabilities(base, input)
  }

  if (protocol === 'cool') {
    const model = normalizeModelName(input.model)
    base = {
      protocol,
      aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:2', '2:3', '2:1'],
      resolutions: ['480p', '720p', '1080p'],
      fpsOptions: [],
      fpsSupportMethod: 'unsupported',
      minDurationSeconds: 4,
      maxDurationSeconds: 15,
      maxReferenceImages: 9,
      notes: ['Cool Seedance adapter uses /v1/cool/generate, accepts 4-15s duration, and sends references through files[].'],
    }
    if (model === 'r_sd2') {
      base = {
        ...base,
        resolutions: ['480p', '720p'],
        minDurationSeconds: 10,
        notes: ['Cool r_sd2 normal billing uses /v1/cool/generate; verified gateway accepts 10-15s and resolution must be 480p or 720p.'],
      }
    } else if (model === 'seedance_2' || model === 'seedance_2_fast') {
      base = {
        ...base,
        notes: ['Cool Seedance 2.0 uses /v1/cool/generate, supports 4-15s video duration, 480p/720p/1080p, and sends image/video/audio references through files[].'],
      }
    }
    return enforceCoolModelCapabilities(applyConfiguredCapabilities(base, input), model)
  }

  if (protocol === 'deepwl-seedance') {
    base = {
      protocol,
      aspectRatios: ['16:9', '9:16', '1:1', '4:3', 'adaptive'],
      resolutions: ['480p', '720p', '1080p'],
      fpsOptions: [],
      fpsSupportMethod: 'unsupported',
      minDurationSeconds: 4,
      maxDurationSeconds: 15,
      maxReferenceImages: 9,
      notes: ['DeepWL Seedance 2.0 uses /v1/video/generations, sends multimodal references through content[] roles, and supports 4-15s duration.'],
    }
    return applyConfiguredCapabilities(base, input)
  }

  base = {
    protocol,
    aspectRatios: ['9:16', '16:9', '1:1'],
    resolutions: ['720p', '1080p'],
    fpsOptions: [],
    fpsSupportMethod: 'unsupported',
    minDurationSeconds: 1,
    maxDurationSeconds: PRODUCT_MAX_DURATION_SECONDS,
    maxReferenceImages: 6,
    notes: [],
  }
  return applyConfiguredCapabilities(base, input)
}

export function getPublicVideoCapabilities(input: VideoCapabilityInput) {
  const caps = getVideoCapabilities(input)
  return {
    protocol: caps.protocol,
    aspect_ratios: caps.aspectRatios,
    resolutions: caps.resolutions,
    fps_options: caps.fpsOptions,
    fps_support_method: caps.fpsSupportMethod,
    min_duration_seconds: caps.minDurationSeconds,
    max_duration_seconds: caps.maxDurationSeconds,
    max_reference_images: caps.maxReferenceImages,
    notes: caps.notes,
  }
}

export function normalizeVideoReferenceImagesForConfig(input: VideoCapabilityInput, refs: unknown[] = []): string[] {
  const caps = getVideoCapabilities(input)
  const output: string[] = []
  for (const raw of refs || []) {
    const value = String(raw || '').trim()
    if (!value || output.includes(value)) continue
    if (output.length >= caps.maxReferenceImages) break
    output.push(value)
  }
  return output
}

export function normalizeVideoDurationForConfig(config: AIConfig, rawDuration: unknown, fallback = 5): number {
  const duration = normalizeDuration(rawDuration, fallback)
  const caps = getVideoCapabilities(config)
  const maxDuration = Math.min(caps.maxDurationSeconds, PRODUCT_MAX_DURATION_SECONDS)
  if (duration > maxDuration) {
    throw new Error(`当前视频模型支持的镜头时长为 ${caps.minDurationSeconds}-${maxDuration}s，单镜头不得超过 ${PRODUCT_MAX_DURATION_SECONDS}s`)
  }
  return Math.max(duration, caps.minDurationSeconds)
}

export function normalizeVideoAspectRatioForConfig(config: AIConfig, rawAspectRatio: unknown, fallback = '9:16'): string {
  const caps = getVideoCapabilities(config)
  const aspectRatio = String(rawAspectRatio || fallback || '').trim()
  if (!aspectRatio) throw new Error('视频画幅不能为空')
  if (caps.aspectRatios.length && !caps.aspectRatios.includes(aspectRatio)) {
    throw new Error(`当前视频模型不支持 ${aspectRatio} 画幅，可选：${caps.aspectRatios.join('、')}`)
  }
  return aspectRatio
}

export function normalizeVideoResolutionForConfig(config: AIConfig, rawResolution: unknown, fallback = '720p'): string {
  const caps = getVideoCapabilities(config)
  const resolution = String(rawResolution || fallback || '').trim()
  if (!resolution) throw new Error('视频分辨率不能为空')
  if (caps.resolutions.length && !caps.resolutions.includes(resolution)) {
    throw new Error(`当前视频模型不支持 ${resolution} 分辨率，可选：${caps.resolutions.join('、')}`)
  }
  return resolution
}

export function getEpisodeVideoCapabilities(episodeId: number): VideoCapabilities {
  const episode = getActiveEpisode(episodeId)
  if (!episode?.videoConfigId) return getVideoCapabilities({})
  const [config] = db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, episode.videoConfigId)).all()
  if (!config) return getVideoCapabilities({})
  const settings = parseProtocolSettings(config.settings)
  return getVideoCapabilities({
    provider: config.provider,
    model: config.model ? JSON.parse(config.model) : [],
    protocol: settings.protocol,
    settings,
  })
}

export function getStoryboardDurationRangeForCapabilities(caps: VideoCapabilities): StoryboardDurationRange {
  void caps
  return {
    minDurationSeconds: STORYBOARD_MIN_DURATION_SECONDS,
    maxDurationSeconds: STORYBOARD_MAX_DURATION_SECONDS,
  }
}

export function getEpisodeStoryboardDurationRange(episodeId: number): StoryboardDurationRange {
  return getStoryboardDurationRangeForCapabilities(getEpisodeVideoCapabilities(episodeId))
}

export function buildStoryboardDurationInstruction(episodeId: number): string {
  void episodeId
  return `分镜 duration 是创作时长，不按视频模型最短时长强行拉长或合并；每个分镜 duration 必须是 ${STORYBOARD_MIN_DURATION_SECONDS}-${STORYBOARD_MAX_DURATION_SECONDS} 之间的整数秒，超过 ${STORYBOARD_MAX_DURATION_SECONDS}s 的内容必须重拆。片段或单镜头如何适配具体视频模型，是后续视频生成环节处理。`
}

export function normalizeStoryboardDuration(episodeId: number, rawDuration: unknown, fallback = 10): number {
  void episodeId
  const safeFallback = Math.max(
    STORYBOARD_MIN_DURATION_SECONDS,
    Math.min(normalizeDuration(fallback, 10), STORYBOARD_MAX_DURATION_SECONDS),
  )
  const duration = normalizeDuration(rawDuration, safeFallback)
  if (duration < STORYBOARD_MIN_DURATION_SECONDS || duration > STORYBOARD_MAX_DURATION_SECONDS) {
    throw new Error(`分镜 duration 必须在 ${STORYBOARD_MIN_DURATION_SECONDS}-${STORYBOARD_MAX_DURATION_SECONDS}s 之间；超过 ${STORYBOARD_MAX_DURATION_SECONDS}s 请重拆镜头。`)
  }
  return duration
}
