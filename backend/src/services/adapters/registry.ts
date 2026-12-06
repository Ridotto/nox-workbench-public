/**
 * Provider Adapter 注册表
 * 根据 provider/profile protocol 返回对应的 Adapter 实例。
 */
import type { ImageProviderAdapter, VideoProviderAdapter, TTSProviderAdapter } from './types'
import { listProviderProfiles, normalizeProviderProtocol } from './profiles'

function collectImageAdapters() {
  const result: Record<string, ImageProviderAdapter> = {}
  for (const profile of listProviderProfiles()) {
    if (profile.adapters?.image) result[profile.protocol] = profile.adapters.image
  }
  return result
}

function collectVideoAdapters() {
  const result: Record<string, VideoProviderAdapter> = {}
  for (const profile of listProviderProfiles()) {
    if (profile.adapters?.video) result[profile.protocol] = profile.adapters.video
  }
  return result
}

function collectTTSAdapters() {
  const result: Record<string, TTSProviderAdapter> = {}
  for (const profile of listProviderProfiles()) {
    if (profile.adapters?.tts) result[profile.protocol] = profile.adapters.tts
  }
  return result
}

// 保留导出名，避免其它模块或测试依赖旧入口。
export const imageAdapters = collectImageAdapters()
export const videoAdapters = collectVideoAdapters()
export const ttsAdapters = collectTTSAdapters()

function unsupportedAdapterError(serviceLabel: string, provider: string) {
  const protocol = normalizeProviderProtocol(provider) || 'unknown'
  return new Error(`协议「${protocol}」不支持${serviceLabel}生成，请在设置中选择该类型真实支持的协议`)
}

export function getTTSAdapter(provider: string): TTSProviderAdapter {
  const normalized = normalizeProviderProtocol(provider)
  const adapter = ttsAdapters[normalized]
  if (!adapter) throw unsupportedAdapterError('音频', normalized)
  return adapter
}

/**
 * 获取图片 Adapter
 * @param provider 厂商名称
 * @returns 对应的 Adapter，未知厂商直接报错
 */
export function getImageAdapter(provider: string): ImageProviderAdapter {
  const normalized = normalizeProviderProtocol(provider)
  const adapter = imageAdapters[normalized]
  if (!adapter) throw unsupportedAdapterError('图片', normalized)
  return adapter
}

/**
 * 获取视频 Adapter
 * @param provider 厂商名称
 * @returns 对应的 Adapter，未知厂商直接报错
 */
export function getVideoAdapter(provider: string): VideoProviderAdapter {
  const normalized = normalizeProviderProtocol(provider)
  const adapter = videoAdapters[normalized]
  if (!adapter) throw unsupportedAdapterError('视频', normalized)
  return adapter
}
