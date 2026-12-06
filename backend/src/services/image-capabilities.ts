import { parseProtocolSettings, resolveProtocol } from './provider-protocols.js'
import type { AIConfig } from './ai.js'

export interface ImageSizeOption {
  label: string
  aspectRatio: string
  resolution: string
  size: string
}

export interface ImageCapabilities {
  protocol: string
  model: string
  sizeOptions: ImageSizeOption[]
  defaultSize: string
  strictSizeOptions: boolean
  maxReferenceImages: number
  qualityOptions: string[]
  notes: string[]
}

export interface ImageCapabilityInput {
  provider?: unknown
  protocol?: unknown
  settings?: unknown
  model?: unknown
}

const GENERIC_IMAGE_SIZE_OPTIONS: ImageSizeOption[] = [
  { aspectRatio: '16:9', resolution: '1080p', size: '1920x1080', label: '16:9 · 1080p' },
  { aspectRatio: '9:16', resolution: '1080p', size: '1080x1920', label: '9:16 · 1080p' },
  { aspectRatio: '1:1', resolution: '1024p', size: '1024x1024', label: '1:1 · 1024p' },
]

const GPT_IMAGE_2_SIZE_OPTIONS: ImageSizeOption[] = [
  { aspectRatio: '1:1', resolution: '1024p', size: '1024x1024', label: '1:1 · 1024p' },
  { aspectRatio: '3:2', resolution: '1.5K', size: '1536x1024', label: '3:2 · 1.5K' },
  { aspectRatio: '2:3', resolution: '1.5K', size: '1024x1536', label: '2:3 · 1.5K' },
  { aspectRatio: '16:9', resolution: '1.5K', size: '1536x864', label: '16:9 · 1.5K' },
  { aspectRatio: '9:16', resolution: '1.5K', size: '864x1536', label: '9:16 · 1.5K' },
  { aspectRatio: '4:3', resolution: '1.5K', size: '1536x1152', label: '4:3 · 1.5K' },
  { aspectRatio: '3:4', resolution: '1.5K', size: '1152x1536', label: '3:4 · 1.5K' },
  { aspectRatio: '16:9', resolution: '2K', size: '2048x1152', label: '16:9 · 2K' },
  { aspectRatio: '9:16', resolution: '2K', size: '1152x2048', label: '9:16 · 2K' },
  { aspectRatio: '1:1', resolution: '2K', size: '2048x2048', label: '1:1 · 2K' },
  { aspectRatio: '21:9', resolution: '2K', size: '2016x864', label: '21:9 · 2K' },
  { aspectRatio: '9:21', resolution: '2K', size: '864x2016', label: '9:21 · 2K' },
  { aspectRatio: '16:9', resolution: '4K', size: '3840x2160', label: '16:9 · 4K' },
]

const SEEDREAM_45_SIZE_OPTIONS: ImageSizeOption[] = [
  { aspectRatio: '1:1', resolution: '2K', size: '2048x2048', label: '1:1 · 2K' },
  { aspectRatio: '1:1', resolution: '4K', size: '4096x4096', label: '1:1 · 4K' },
  { aspectRatio: '4:3', resolution: '2K', size: '2304x1728', label: '4:3 · 2K' },
  { aspectRatio: '3:4', resolution: '2K', size: '1728x2304', label: '3:4 · 2K' },
  { aspectRatio: '3:2', resolution: '2K', size: '2496x1664', label: '3:2 · 2K' },
  { aspectRatio: '2:3', resolution: '2K', size: '1664x2496', label: '2:3 · 2K' },
  { aspectRatio: '16:9', resolution: '2K', size: '2560x1440', label: '16:9 · 2K' },
  { aspectRatio: '16:9', resolution: '4K', size: '3840x2160', label: '16:9 · 4K' },
  { aspectRatio: '9:16', resolution: '2K', size: '1440x2560', label: '9:16 · 2K' },
  { aspectRatio: '9:16', resolution: '4K', size: '2160x3840', label: '9:16 · 4K' },
  { aspectRatio: '21:9', resolution: '2K', size: '3024x1296', label: '21:9 · 2K' },
  { aspectRatio: '9:21', resolution: '2K', size: '1296x3024', label: '9:21 · 2K' },
]

function normalizeCapabilityKey(input: ImageCapabilityInput) {
  return resolveProtocol({
    provider: input.provider,
    protocol: input.protocol,
    settings: input.settings,
  })
}

function firstModelName(raw: unknown) {
  if (Array.isArray(raw)) return String(raw[0] || '').trim()
  try {
    const parsed = JSON.parse(String(raw || '[]'))
    if (Array.isArray(parsed)) return String(parsed[0] || '').trim()
    return String(parsed || '').trim()
  } catch {
    return String(raw || '').trim()
  }
}

function normalizePositiveInteger(value: unknown, fallback: number) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.round(parsed)
}

function normalizeNotes(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback
  const notes = value.map(item => String(item || '').trim()).filter(Boolean)
  return notes.length ? notes : fallback
}

function normalizeStringOptions(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback
  const options = value.map(item => String(item || '').trim()).filter(Boolean)
  return Array.from(new Set(options))
}

function normalizeSizeOption(raw: unknown): ImageSizeOption | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const item = raw as Record<string, unknown>
  const size = String(item.size || '').trim()
  const aspectRatio = String(item.aspect_ratio || item.aspectRatio || '').trim()
  const resolution = String(item.resolution || '').trim()
  if (!size || !aspectRatio || !resolution) return null
  const label = String(item.label || `${aspectRatio} · ${resolution}`).trim()
  return { label, aspectRatio, resolution, size }
}

function normalizeSizeOptions(value: unknown, fallback: ImageSizeOption[]) {
  if (!Array.isArray(value)) return fallback
  const options = value.map(normalizeSizeOption).filter(Boolean) as ImageSizeOption[]
  if (!options.length) return fallback
  const seen = new Set<string>()
  return options.filter((item) => {
    if (seen.has(item.size)) return false
    seen.add(item.size)
    return true
  })
}

function isSeedream45Model(protocol: string, model: string) {
  if (protocol !== 'volcengine') return false
  const text = model.toLowerCase()
  return /(?:see|sea|c)?dream[-_ ]?4[-_. ]?5/.test(text)
    || text.includes('seedream-4-5')
    || text.includes('seedream 4.5')
}

function isGptImage2Model(protocol: string, model: string) {
  if (protocol !== 'openai') return false
  const text = model.toLowerCase()
  return /gpt[-_ ]?image[-_ ]?2/.test(text)
}

function assertGptImage2Size(size: string) {
  const match = size.match(/^(\d+)x(\d+)$/)
  if (!match) {
    throw new Error(`GPT Image 2 图片尺寸必须是 WIDTHxHEIGHT，收到 ${size}`)
  }
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`GPT Image 2 图片尺寸无效: ${size}`)
  }
  if (width % 16 !== 0 || height % 16 !== 0) {
    throw new Error(`GPT Image 2 图片尺寸 ${size} 不可用：宽高都必须是 16 的倍数`)
  }
  const ratio = width / height
  if (ratio < 1 / 3 || ratio > 3) {
    throw new Error(`GPT Image 2 图片尺寸 ${size} 不可用：画幅比例必须在 1:3 到 3:1 之间`)
  }
  if (Math.max(width, height) > 3840 || width * height > 3840 * 2160) {
    throw new Error(`GPT Image 2 图片尺寸 ${size} 不可用：不能超过 3840x2160 等效像素上限`)
  }
}

function applyConfiguredCapabilities(base: ImageCapabilities, input: ImageCapabilityInput): ImageCapabilities {
  const settings = parseProtocolSettings(input.settings)
  const raw = (settings.image_capabilities || settings.imageCapabilities) as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base

  const sizeOptions = normalizeSizeOptions(raw.size_options ?? raw.sizeOptions, base.sizeOptions)
  const requestedDefaultSize = String(raw.default_size || raw.defaultSize || '').trim()
  const defaultSize = sizeOptions.some(item => item.size === requestedDefaultSize)
    ? requestedDefaultSize
    : base.defaultSize

  return {
    ...base,
    sizeOptions,
    defaultSize,
    strictSizeOptions: raw.strict_size_options === undefined && raw.strictSizeOptions === undefined
      ? base.strictSizeOptions
      : Boolean(raw.strict_size_options ?? raw.strictSizeOptions),
    maxReferenceImages: normalizePositiveInteger(
      raw.max_reference_images ?? raw.maxReferenceImages,
      base.maxReferenceImages,
    ),
    qualityOptions: normalizeStringOptions(
      raw.quality_options ?? raw.qualityOptions,
      base.qualityOptions,
    ),
    notes: normalizeNotes(raw.notes, base.notes),
  }
}

export function getImageCapabilities(input: ImageCapabilityInput): ImageCapabilities {
  const settings = parseProtocolSettings(input.settings)
  const protocol = normalizeCapabilityKey({ ...input, settings })
  const model = firstModelName(input.model)
  let base: ImageCapabilities

  if (isSeedream45Model(protocol, model)) {
    base = {
      protocol,
      model,
      sizeOptions: SEEDREAM_45_SIZE_OPTIONS,
      defaultSize: '2560x1440',
      strictSizeOptions: true,
      maxReferenceImages: 6,
      qualityOptions: [],
      notes: [
        'Seedream 4.5 使用 size 参数；前端展示画幅和清晰度标签，后端发送像素值。',
        '旧的 720x1280 不满足 Seedream 4.5 像素门槛，不能作为默认值。',
      ],
    }
    return applyConfiguredCapabilities(base, input)
  }

  if (isGptImage2Model(protocol, model)) {
    base = {
      protocol,
      model,
      sizeOptions: GPT_IMAGE_2_SIZE_OPTIONS,
      defaultSize: '2048x1152',
      strictSizeOptions: true,
      maxReferenceImages: 6,
      qualityOptions: ['auto', 'low', 'medium', 'high'],
      notes: [
        'GPT Image 2 支持灵活 WIDTHxHEIGHT，但宽高都必须是 16 的倍数，画幅比例需在 1:3 到 3:1 之间。',
        '前端只暴露已校验的常用画幅；1920x1080 不可用，因为 1080 不能被 16 整除。',
      ],
    }
    return applyConfiguredCapabilities(base, input)
  }

  base = {
    protocol,
    model,
    sizeOptions: GENERIC_IMAGE_SIZE_OPTIONS,
    defaultSize: '1920x1080',
    strictSizeOptions: false,
    maxReferenceImages: 6,
    qualityOptions: [],
    notes: [],
  }
  return applyConfiguredCapabilities(base, input)
}

export function getPublicImageCapabilities(input: ImageCapabilityInput) {
  const caps = getImageCapabilities(input)
  return {
    protocol: caps.protocol,
    model: caps.model,
    size_options: caps.sizeOptions.map(item => ({
      label: item.label,
      aspect_ratio: item.aspectRatio,
      resolution: item.resolution,
      size: item.size,
    })),
    default_size: caps.defaultSize,
    strict_size_options: caps.strictSizeOptions,
    max_reference_images: caps.maxReferenceImages,
    quality_options: caps.qualityOptions,
    notes: caps.notes,
  }
}

export function normalizeImageSizeForConfig(config: AIConfig, rawSize: unknown): string {
  const caps = getImageCapabilities(config)
  const size = String(rawSize || caps.defaultSize || '').trim()
  if (!size) throw new Error('图片尺寸不能为空')
  if (caps.strictSizeOptions && caps.sizeOptions.length && !caps.sizeOptions.some(item => item.size === size)) {
    const labels = caps.sizeOptions.map(item => `${item.label}=${item.size}`).join('、')
    throw new Error(`当前图片模型不支持 ${size}，可选：${labels}`)
  }
  if (isGptImage2Model(caps.protocol, caps.model)) {
    assertGptImage2Size(size)
  }
  return size
}

export function normalizeImageQualityForConfig(config: AIConfig, rawQuality: unknown): string | undefined {
  const caps = getImageCapabilities(config)
  const quality = String(rawQuality || '').trim()
  if (!quality) return undefined
  if (caps.qualityOptions.length && !caps.qualityOptions.includes(quality)) {
    throw new Error(`当前图片模型不支持 ${quality} 精细度，可选：${caps.qualityOptions.join('、')}`)
  }
  return quality
}
