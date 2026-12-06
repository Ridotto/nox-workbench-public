/**
 * AI 服务抽象层 — 从数据库配置中获取 provider 和 API key
 */
import { db, schema } from '../db/index.js'
import { and, eq, isNull } from 'drizzle-orm'
import { logTaskProgress, logTaskWarn } from '../utils/task-logger.js'
import { decryptSecret, isEncryptedPayload } from '../utils/crypto.js'
import { joinProviderUrl } from './adapters/url.js'
import { getProviderProtocolMeta, parseProtocolSettings, resolveProtocol, supportsRuntimeService } from './provider-protocols.js'

export type ServiceType = 'text' | 'image' | 'video' | 'audio'

export interface AIConfig {
  id?: number
  provider: string
  baseUrl: string
  apiKey: string
  model: string
  protocol: string
  name?: string
  serviceType?: ServiceType
  priority?: number | null
  settings?: Record<string, unknown>
}

function parseSettings(raw: string | null | undefined): Record<string, unknown> {
  return parseProtocolSettings(raw)
}

function getServiceLabel(serviceType: ServiceType) {
  if (serviceType === 'text') return '文本'
  if (serviceType === 'image') return '图片'
  if (serviceType === 'video') return '视频'
  return '音频'
}

function ensureConfigModel(config: AIConfig, serviceType: ServiceType) {
  if (config.model) return config
  const label = config.name || config.provider || `${getServiceLabel(serviceType)}服务`
  throw new Error(`${getServiceLabel(serviceType)} AI 配置「${label}」缺少 model`)
}

export function ensureConfigServiceType(config: AIConfig, serviceType: ServiceType) {
  if (!config.serviceType || config.serviceType === serviceType) return config
  const label = config.name || config.provider || `#${config.id || ''}`
  throw new Error(`AI 配置「${label}」是${getServiceLabel(config.serviceType)}配置，不能用于${getServiceLabel(serviceType)}生成`)
}

export function ensureConfigRuntimeSupport(config: AIConfig, serviceType: ServiceType) {
  ensureConfigServiceType(config, serviceType)
  if (supportsRuntimeService(serviceType, config.protocol || config.provider)) return config
  const label = config.name || config.provider || `#${config.id || ''}`
  const protocol = config.protocol || config.provider || 'unknown'
  throw new Error(`${getServiceLabel(serviceType)} AI 配置「${label}」使用的协议「${protocol}」不支持${getServiceLabel(serviceType)}生成`)
}

function resolveApiKey(row: { apiKey: string | null, encryptedApiKey?: string | null }, context: Record<string, unknown>) {
  const encrypted = String(row.encryptedApiKey || '').trim()
  if (encrypted && isEncryptedPayload(encrypted)) {
    try {
      return decryptSecret(encrypted)
    } catch (error: any) {
      logTaskWarn('AIConfig', 'decrypt-failed-fallback-plain', {
        ...context,
        error: error.message || String(error),
      })
    }
  }
  return String(row.apiKey || '')
}

export function getTextProviderBaseUrl(config: AIConfig) {
  const protocol = resolveProtocol({ provider: config.provider, protocol: config.protocol, settings: config.settings })
  const meta = getProviderProtocolMeta(protocol)
  if (!meta?.supportsTextRuntime) return config.baseUrl
  return joinProviderUrl(config.baseUrl, meta.endpointPrefix, '')
}

export function getActiveConfig(serviceType: ServiceType): AIConfig | null {
  const rows = db.select().from(schema.aiServiceConfigs)
    .where(and(
      eq(schema.aiServiceConfigs.serviceType, serviceType),
      eq(schema.aiServiceConfigs.isActive, true),
      isNull(schema.aiServiceConfigs.deletedAt),
    ))
    .all()
    .sort((a, b) => (b.priority || 0) - (a.priority || 0)) // 高优先级优先

  const active = rows[0]
  if (!active) {
    logTaskWarn('AIConfig', 'active-config-missing', { serviceType })
    return null
  }

  const models = active.model ? JSON.parse(active.model) : []
  const settings = parseSettings(active.settings)
  const protocol = resolveProtocol({ provider: active.provider, settings })
  logTaskProgress('AIConfig', 'active-config-selected', {
    serviceType,
    configId: active.id,
    provider: active.provider,
    protocol,
    model: models[0] || '',
    priority: active.priority,
  })
  return {
    id: active.id,
    provider: active.provider || '',
    baseUrl: active.baseUrl,
    apiKey: resolveApiKey(active, { serviceType, configId: active.id }),
    model: models[0] || '',
    protocol,
    name: active.name,
    serviceType,
    priority: active.priority,
    settings,
  }
}

export function getTextConfig(): AIConfig {
  const config = getActiveConfig('text')
  if (!config) throw new Error('No active text AI config')
  ensureConfigRuntimeSupport(config, 'text')
  return ensureConfigModel(config, 'text')
}

export function getTextConfigById(id?: number | null): AIConfig {
  if (id) {
    const config = getConfigByIdForService(id, 'text')
    if (!config) throw new Error(`文本 AI 配置 #${id} 不存在或未启用`)
    ensureConfigRuntimeSupport(config, 'text')
    return ensureConfigModel(config, 'text')
  }
  return getTextConfig()
}

export function getAudioConfig(): AIConfig {
  const config = getActiveConfig('audio')
  if (!config) throw new Error('No active audio AI config — 请在设置中添加音频服务')
  ensureConfigRuntimeSupport(config, 'audio')
  return ensureConfigModel(config, 'audio')
}

export function getAudioConfigById(id?: number | null): AIConfig {
  if (id) {
    const config = getConfigById(id)
    if (!config) throw new Error(`音频 AI 配置 #${id} 不存在或未启用`)
    ensureConfigServiceType(config, 'audio')
    return config
  }
  return getAudioConfig()
}

export function getConfigById(id: number): AIConfig | null {
  const [row] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, id)).all()
  if (!row || !row.isActive || row.deletedAt) {
    logTaskWarn('AIConfig', 'config-by-id-missing', { configId: id })
    return null
  }
  const models = row.model ? JSON.parse(row.model) : []
  logTaskProgress('AIConfig', 'config-by-id-selected', {
    configId: id,
    provider: row.provider,
    protocol: resolveProtocol({ provider: row.provider, settings: row.settings }),
    model: models[0] || '',
    serviceType: row.serviceType,
  })
  const settings = parseSettings(row.settings)
  const protocol = resolveProtocol({ provider: row.provider, settings })
  return {
    id: row.id,
    provider: row.provider || '',
    baseUrl: row.baseUrl,
    apiKey: resolveApiKey(row, { configId: row.id, serviceType: row.serviceType }),
    model: models[0] || '',
    protocol,
    name: row.name,
    serviceType: row.serviceType as ServiceType,
    priority: row.priority,
    settings,
  }
}

export function getConfigByIdForService(id: number, serviceType: ServiceType): AIConfig | null {
  const config = getConfigById(id)
  if (!config) return null
  ensureConfigServiceType(config, serviceType)
  return config
}
