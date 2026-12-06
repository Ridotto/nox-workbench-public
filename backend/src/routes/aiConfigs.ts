import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, notFound, created, badRequest, now } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { joinProviderUrl } from '../services/adapters/url.js'
import { fetchProviderModels } from '../services/model-discovery.js'
import { getProviderProtocolMeta, listProviderProtocols, normalizeProtocol, parseProtocolSettings, resolveProtocol, supportsRuntimeService } from '../services/provider-protocols.js'
import { getProviderProfile as getProtocolProfile } from '../services/adapters/profiles'
import { bearerHeaders } from '../services/adapters/profiles/helpers'
import { decryptSecret, encryptSecret, isEncryptedPayload } from '../utils/crypto.js'
import { redactUrl, logTaskError, logTaskProgress, logTaskSuccess, logTaskWarn } from '../utils/task-logger.js'
import { getPublicImageCapabilities } from '../services/image-capabilities.js'
import { getPublicVideoCapabilities } from '../services/video-capabilities.js'

const app = new Hono()

function shouldFetchModelsForTest(serviceType?: string) {
  return ['text', 'image', 'video'].includes(String(serviceType || '').trim().toLowerCase())
}

function serviceLabel(serviceType: unknown) {
  const normalized = String(serviceType || '').trim().toLowerCase()
  if (normalized === 'text') return '文本'
  if (normalized === 'image') return '图片'
  if (normalized === 'video') return '视频'
  if (normalized === 'audio') return '音频'
  return normalized || '当前类型'
}

function parseModelList(value: unknown) {
  if (Array.isArray(value)) {
    return value.map(item => String(item || '').trim()).filter(Boolean)
  }
  if (typeof value === 'string') {
    return value.split(',').map(item => item.trim()).filter(Boolean)
  }
  return []
}

function parseProtocol(body: any) {
  const explicitProtocol = resolveProtocol({ protocol: body?.protocol, settings: body?.settings })
  if (explicitProtocol) return explicitProtocol
  const legacyProviderProtocol = normalizeProtocol(body?.provider)
  return getProviderProtocolMeta(legacyProviderProtocol) ? legacyProviderProtocol : ''
}

function parseSettings(body: any, fallbackProtocol = '') {
  const settings = parseProtocolSettings(body?.settings)
  const protocol = parseProtocol(body) || normalizeProtocol(fallbackProtocol)
  if (protocol) settings.protocol = protocol
  return settings
}

function buildSettingsForWrite(body: any, fallbackProtocol = '', existingSettings?: unknown) {
  const base = parseProtocolSettings(existingSettings)
  const incoming = parseSettings(body, fallbackProtocol)
  return {
    ...base,
    ...incoming,
  }
}

function parseProviderProfileId(body: any) {
  return Number(body?.settings?.provider_profile_id || body?.provider_profile_id || body?.providerProfileId || 0)
}

function getStoredProviderProfile(id: number) {
  if (!id) return null
  const [row] = db.select().from(schema.aiServiceProviders)
    .where(eq(schema.aiServiceProviders.id, id)).all()
  return row || null
}

function getServiceConfig(id: number, options: { includeDeleted?: boolean } = {}) {
  if (!id) return null
  const [row] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, id)).all()
  if (!row) return null
  if (!options.includeDeleted && row.deletedAt) return null
  return row
}

function hasStoredApiKey(row: { apiKey?: string | null, encryptedApiKey?: string | null } | null | undefined) {
  return Boolean(String(row?.apiKey || '').trim() || String(row?.encryptedApiKey || '').trim())
}

function resolveStoredApiKey(
  row: { apiKey?: string | null, encryptedApiKey?: string | null } | null | undefined,
  context: Record<string, unknown>,
) {
  const encrypted = String(row?.encryptedApiKey || '').trim()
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
  return String(row?.apiKey || '')
}

function resolveProfileBackedRequest(body: any) {
  const existingConfig = getServiceConfig(Number(body?.config_id || body?.configId || 0))
  const existingConfigApiKey = resolveStoredApiKey(existingConfig, {
    configId: existingConfig?.id,
    provider: existingConfig?.provider,
  })
  const existingSettings = parseProtocolSettings(existingConfig?.settings)
  const profile = getStoredProviderProfile(parseProviderProfileId(body))
  const profileApiKey = resolveStoredApiKey(profile, {
    providerProfileId: profile?.id,
    provider: profile?.provider,
  })
  return {
    profile,
    protocol: parseProtocol(body)
      || normalizeProtocol(profile?.provider)
      || resolveProtocol({ provider: existingConfig?.provider, settings: existingSettings }),
    baseUrl: body.base_url || profile?.defaultUrl || existingConfig?.baseUrl || '',
    queryEndpoint: 'query_endpoint' in body ? body.query_endpoint : profile?.queryEndpoint || existingConfig?.queryEndpoint || '',
    apiKey: body.api_key || body.apiKey || profileApiKey || existingConfigApiKey || '',
  }
}

function serializeConfig(row: typeof schema.aiServiceConfigs.$inferSelect) {
  const model = row.model ? JSON.parse(row.model) : []
  const settings = parseProtocolSettings(row.settings)
  const protocol = resolveProtocol({ provider: row.provider, settings })
  const runtimeSupported = supportsRuntimeService(row.serviceType, protocol)
  const runtimeError = runtimeSupported
    ? ''
    : `协议「${protocol || 'unknown'}」不支持${serviceLabel(row.serviceType)}生成`
  const parsed = toSnakeCase(row)
  delete parsed.api_key
  delete parsed.encrypted_api_key
  return {
    ...parsed,
    model,
    settings,
    protocol,
    image_capabilities: row.serviceType === 'image'
      ? getPublicImageCapabilities({ provider: row.provider, settings, model: model[0] })
      : undefined,
    video_capabilities: row.serviceType === 'video'
      ? getPublicVideoCapabilities({ provider: row.provider, settings, model: model[0] })
      : undefined,
    has_api_key: hasStoredApiKey(row),
    is_runtime_supported: runtimeSupported,
    runtime_error: runtimeError,
    is_usable: Boolean(hasStoredApiKey(row) && row.baseUrl && model.length && protocol && runtimeSupported),
    has_encrypted_key: Boolean(row.encryptedApiKey),
  }
}

const episodeConfigFieldByService = {
  image: 'imageConfigId',
  video: 'videoConfigId',
  audio: 'audioConfigId',
} as const

const dramaConfigKeyByService = {
  image: 'image_config_id',
  video: 'video_config_id',
  audio: 'audio_config_id',
} as const

function parseJsonObject(value: unknown): Record<string, any> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, any>
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function syncStaleMediaConfigReferences(serviceType: unknown) {
  const normalized = String(serviceType || '').trim().toLowerCase()
  if (!['image', 'video', 'audio'].includes(normalized)) return { episodes: 0, dramas: 0, fallbackId: null as number | null }
  const mediaType = normalized as keyof typeof episodeConfigFieldByService
  const activeRows = db.select().from(schema.aiServiceConfigs).all()
    .filter(row => row.serviceType === mediaType && row.isActive && !row.deletedAt)
    .sort((a, b) => (Number(b.priority || 0) - Number(a.priority || 0)) || (Number(b.id || 0) - Number(a.id || 0)))
  const fallback = activeRows[0]
  if (!fallback) return { episodes: 0, dramas: 0, fallbackId: null as number | null }

  const activeIds = new Set(activeRows.map(row => Number(row.id)))
  const episodeField = episodeConfigFieldByService[mediaType]
  const dramaConfigKey = dramaConfigKeyByService[mediaType]
  const ts = now()
  let episodes = 0
  let dramas = 0

  for (const episode of db.select().from(schema.episodes).all()) {
    if (episode.deletedAt) continue
    const currentId = Number(episode[episodeField] || 0)
    if (!currentId || activeIds.has(currentId)) continue
    db.update(schema.episodes)
      .set({ [episodeField]: fallback.id, updatedAt: ts })
      .where(eq(schema.episodes.id, episode.id))
      .run()
    episodes += 1
  }

  for (const drama of db.select().from(schema.dramas).all()) {
    if (drama.deletedAt) continue
    const metadata = parseJsonObject(drama.metadata)
    const defaultConfigIds = parseJsonObject(metadata.default_config_ids)
    const currentId = Number(defaultConfigIds[dramaConfigKey] || 0)
    if (!currentId || activeIds.has(currentId)) continue
    const nextMetadata = {
      ...metadata,
      default_config_ids: {
        ...defaultConfigIds,
        [dramaConfigKey]: fallback.id,
      },
    }
    db.update(schema.dramas)
      .set({ metadata: JSON.stringify(nextMetadata), updatedAt: ts })
      .where(eq(schema.dramas.id, drama.id))
      .run()
    dramas += 1
  }

  if (episodes || dramas) {
    logTaskWarn('AIConfig', 'stale-media-config-references-synced', {
      serviceType: mediaType,
      fallbackConfigId: fallback.id,
      episodes,
      dramas,
    })
  }

  return { episodes, dramas, fallbackId: Number(fallback.id) }
}

function runtimeUnsupportedMessage(serviceType: unknown, protocol: unknown) {
  return `协议「${protocol || 'unknown'}」不支持${serviceLabel(serviceType)}生成，请选择该类型真实支持的协议`
}

function validateRuntimeSupport(serviceType: unknown, protocol: unknown) {
  if (supportsRuntimeService(serviceType, protocol)) return ''
  return runtimeUnsupportedMessage(serviceType, protocol)
}

function parseProviderProtocol(body: any) {
  const protocol = normalizeProtocol(body?.protocol || body?.provider)
  return getProviderProtocolMeta(protocol)?.protocol || ''
}

function parseProviderDisplayName(body: any) {
  return String(body?.display_name || body?.displayName || body?.name || '').trim()
}

function parseProviderInternalName(body: any, displayName: string) {
  return String(body?.name || displayName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || `custom-provider-${Date.now()}`
}

function serializeProvider(row: typeof schema.aiServiceProviders.$inferSelect) {
  const parsed = toSnakeCase(row)
  delete parsed.api_key
  delete parsed.encrypted_api_key
  return {
    ...parsed,
    has_api_key: hasStoredApiKey(row),
    has_encrypted_key: Boolean(row.encryptedApiKey),
    preset_models: row.presetModels ? JSON.parse(row.presetModels) : [],
  }
}

function buildProbe(serviceType: string, provider: string, baseUrl: string, model?: string, apiKey?: string) {
  const profile = getProtocolProfile(provider)
  if (profile) {
    return profile.buildProbe({ serviceType, baseUrl, model, apiKey })
  }
  return {
    method: 'GET',
    url: joinProviderUrl(baseUrl, '', model ? `/${model}` : '/'),
    headers: bearerHeaders(apiKey),
    body: undefined,
  }
}

function expectedSafeProbeFailure(serviceType: string, protocol: string, text: string) {
  return Boolean(getProtocolProfile(protocol)?.expectedSafeProbeFailure?.(serviceType, text))
}

function probeResultMessage(resp: Response, reachable: boolean, expectedSafeFailure: boolean) {
  if (expectedSafeFailure) {
    return 'Seedance 端点已响应，API Key 与路径基本可用；测试请求故意不提交生成内容，不会创建视频任务'
  }
  if (!reachable) return '端点未按预期响应，请检查 Base URL 和代理前缀'
  return resp.ok
    ? '端点可访问，认证与路径基本正常'
    : '端点已响应，请根据状态码判断认证或路径是否正确'
}

// GET /ai-configs?service_type=text
app.get('/', async (c) => {
  const serviceType = c.req.query('service_type')
  let rows = db.select().from(schema.aiServiceConfigs).all()
  rows = rows.filter(r => !r.deletedAt)
  if (serviceType) rows = rows.filter(r => r.serviceType === serviceType)
  rows = rows.sort((a, b) => (
    Number(Boolean(b.isActive)) - Number(Boolean(a.isActive))
    || Number(b.priority || 0) - Number(a.priority || 0)
    || Number(b.id || 0) - Number(a.id || 0)
  ))

  const parsed = rows.map(serializeConfig)
  return success(c, parsed)
})

// POST /ai-configs
app.post('/', async (c) => {
  const body = await c.req.json()
  const ts = now()
  const models = parseModelList(body.model)
  const resolved = resolveProfileBackedRequest(body)
  const protocol = resolved.protocol
  const plainKey = resolved.apiKey

  // 验证必填字段
  if (!body.service_type || !body.provider) {
    return badRequest(c, 'service_type and provider are required')
  }
  if (!models.length) {
    return badRequest(c, 'model is required')
  }
  if (!protocol) {
    return badRequest(c, 'protocol is required')
  }
  const runtimeError = validateRuntimeSupport(body.service_type, protocol)
  if (runtimeError) return badRequest(c, runtimeError)

  const res = db.insert(schema.aiServiceConfigs).values({
    serviceType: body.service_type,
    provider: body.provider,
    name: body.name || `${body.provider}-${body.service_type}`,
    baseUrl: resolved.baseUrl,
    apiKey: '',
    encryptedApiKey: plainKey ? encryptSecret(plainKey) : null,
    queryEndpoint: resolved.queryEndpoint,
    model: JSON.stringify(models),
    priority: body.priority || 0,
    settings: JSON.stringify(buildSettingsForWrite(body, protocol)),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const [row] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, Number(res.lastInsertRowid))).all()

  syncStaleMediaConfigReferences(row.serviceType)

  return created(c, serializeConfig(row))
})

// POST /ai-configs/test
app.post('/test', async (c) => {
  const body = await c.req.json()
  const resolved = resolveProfileBackedRequest(body)
  const protocol = resolved.protocol
  if (!body.service_type || !resolved.baseUrl) {
    return badRequest(c, 'service_type and base_url are required')
  }
  if (!protocol) {
    return badRequest(c, 'protocol is required')
  }
  const runtimeError = validateRuntimeSupport(body.service_type, protocol)
  if (runtimeError) {
    return success(c, {
      ok: false,
      reachable: false,
      skipped: true,
      method: '',
      url: '',
      message: runtimeError,
      response_preview: '',
      models: [],
    })
  }

  if (shouldFetchModelsForTest(body.service_type)) {
    try {
      const result = await fetchProviderModels({
        protocol,
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        queryEndpoint: resolved.queryEndpoint,
        serviceType: body.service_type,
      })
      return success(c, {
        ok: true,
        reachable: true,
        status: 200,
        status_text: 'OK',
        method: result.method,
        url: redactUrl(result.queryUrl),
        message: `端点可访问，已抓取 ${result.models.length} 个模型`,
        response_preview: '',
        models: result.models,
      })
    } catch (error: any) {
      const message = error.message || '模型列表抓取失败'
      const skippedUnsupportedDiscovery = message.includes('暂不支持自动抓取模型列表')
      return success(c, {
        ok: false,
        reachable: false,
        skipped: skippedUnsupportedDiscovery,
        method: 'GET',
        url: skippedUnsupportedDiscovery ? '' : redactUrl(resolved.queryEndpoint || resolved.baseUrl),
        message: skippedUnsupportedDiscovery
          ? `${message}；未发送测试请求，避免创建付费任务。请手动填写模型名。`
          : message,
        response_preview: '',
        models: [],
      })
    }
  }

  const models = parseModelList(body.model)
  const probe = buildProbe(body.service_type, protocol, resolved.baseUrl, models[0], resolved.apiKey)
  const probeUrl = redactUrl(probe.url)

  logTaskProgress('AIConfig', 'probe-start', {
    serviceType: body.service_type,
    provider: body.provider,
    protocol,
    method: probe.method,
    url: probeUrl,
  })

  try {
    const resp = await fetch(probe.url, {
      method: probe.method,
      headers: probe.headers,
      body: probe.body ? JSON.stringify(probe.body) : undefined,
    })
    const text = await resp.text()
    const reachable = [200, 204, 400, 401, 403].includes(resp.status)
    const expectedSafeFailure = expectedSafeProbeFailure(body.service_type, protocol, text)
    const payload = {
      ok: resp.ok || expectedSafeFailure,
      reachable,
      status: resp.status,
      status_text: resp.statusText,
      method: probe.method,
      url: probeUrl,
      message: probeResultMessage(resp, reachable, expectedSafeFailure),
      response_preview: text.slice(0, 240),
    }
    if (reachable) {
      logTaskSuccess('AIConfig', 'probe-done', {
        provider: body.provider,
        status: resp.status,
        url: probeUrl,
      })
    } else {
      logTaskError('AIConfig', 'probe-unexpected', {
        provider: body.provider,
        status: resp.status,
        url: probeUrl,
      })
    }
    return success(c, payload)
  } catch (error: any) {
    logTaskError('AIConfig', 'probe-failed', {
      provider: body.provider,
      url: probeUrl,
      error: error.message,
    })
    return success(c, {
      ok: false,
      reachable: false,
      method: probe.method,
      url: probeUrl,
      message: error.message || '请求失败',
      response_preview: '',
    })
  }
})

// POST /ai-configs/fetch-models
app.post('/fetch-models', async (c) => {
  const body = await c.req.json()
  const resolved = resolveProfileBackedRequest(body)
  const protocol = resolved.protocol

  if (!resolved.baseUrl) {
    return badRequest(c, 'base_url is required')
  }
  if (!protocol) {
    return badRequest(c, 'protocol is required')
  }
  const runtimeError = validateRuntimeSupport(body.service_type, protocol)
  if (runtimeError) return badRequest(c, runtimeError)

  try {
    const result = await fetchProviderModels({
      protocol,
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      queryEndpoint: resolved.queryEndpoint,
      serviceType: body.service_type,
    })
    return success(c, {
      protocol,
      models: result.models,
      query_url: redactUrl(result.queryUrl),
      method: result.method,
    })
  } catch (error: any) {
    return badRequest(c, error.message || '模型列表抓取失败')
  }
})

// GET /ai-configs/:id
app.get('/deleted', async (c) => {
  const serviceType = c.req.query('service_type')
  let rows = db.select().from(schema.aiServiceConfigs).all()
  rows = rows.filter(r => !!r.deletedAt)
  if (serviceType) rows = rows.filter(r => r.serviceType === serviceType)
  rows = rows.sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')))
  return success(c, rows.map(serializeConfig))
})

app.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const row = getServiceConfig(id)
  if (!row) return notFound(c)
  return success(c, serializeConfig(row))
})

// POST /ai-configs/:id/apply — make one text config the current manual default.
app.post('/:id/apply', async (c) => {
  const id = Number(c.req.param('id'))
  const existing = getServiceConfig(id)
  if (!existing) return notFound(c)
  if (existing.serviceType !== 'text') return badRequest(c, '只有文本模型配置需要手动应用')
  const serialized = serializeConfig(existing)
  if (!serialized.is_usable) {
    return badRequest(c, serialized.runtime_error || '这个文本模型配置不完整，不能应用')
  }

  const rows = db.select().from(schema.aiServiceConfigs).all()
    .filter(row => !row.deletedAt && row.serviceType === 'text')
  const maxPriority = rows.reduce((max, row) => Math.max(max, Number(row.priority || 0)), 0)
  const ts = now()

  db.update(schema.aiServiceConfigs)
    .set({
      isActive: true,
      priority: maxPriority + 1,
      updatedAt: ts,
    })
    .where(eq(schema.aiServiceConfigs.id, id))
    .run()

  const row = getServiceConfig(id)
  return success(c, row ? serializeConfig(row) : null)
})

// PUT /ai-configs/:id
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const existing = getServiceConfig(id)
  if (!existing) return notFound(c)
  const body = await c.req.json()
  const updates: Record<string, any> = { updatedAt: now() }
  const resolved = resolveProfileBackedRequest(body)

  if ('provider' in body) updates.provider = body.provider
  if ('name' in body) updates.name = body.name
  if ('base_url' in body || resolved.profile) updates.baseUrl = resolved.baseUrl
  if ('api_key' in body || 'apiKey' in body || (resolved.profile && resolved.apiKey)) {
    updates.apiKey = ''
    updates.encryptedApiKey = resolved.apiKey ? encryptSecret(resolved.apiKey) : null
  }
  if ('query_endpoint' in body || resolved.profile) updates.queryEndpoint = resolved.queryEndpoint
  if ('model' in body) {
    const models = parseModelList(body.model)
    if (!models.length) return badRequest(c, 'model is required')
    updates.model = JSON.stringify(models)
  }
  if ('priority' in body) updates.priority = body.priority
  if ('is_active' in body) updates.isActive = body.is_active
  const existingSettings = parseProtocolSettings(existing.settings)
  const providerLooksLikeProtocol = 'provider' in body && Boolean(getProviderProtocolMeta(normalizeProtocol(body.provider)))
  const existingProviderProtocol = getProviderProtocolMeta(normalizeProtocol(existing.provider))?.protocol || ''
  const shouldBackfillExistingProtocol = 'provider' in body
    && !String(existingSettings.protocol || '').trim()
    && Boolean(existingProviderProtocol)
  if ('settings' in body || 'protocol' in body || providerLooksLikeProtocol || shouldBackfillExistingProtocol) {
    const protocol = parseProtocol(body)
      || resolved.protocol
      || resolveProtocol({ provider: existing.provider, settings: existingSettings })
    if (!protocol) return badRequest(c, 'protocol is required')
    const runtimeError = validateRuntimeSupport(existing.serviceType, protocol)
    if (runtimeError) return badRequest(c, runtimeError)
    updates.settings = JSON.stringify(buildSettingsForWrite(body, protocol, existing.settings))
  }
  if ('is_active' in body && body.is_active === true && !('settings' in updates)) {
    const protocol = resolveProtocol({ provider: updates.provider || existing.provider, settings: existingSettings })
    const runtimeError = validateRuntimeSupport(existing.serviceType, protocol)
    if (runtimeError) return badRequest(c, runtimeError)
  }

  db.update(schema.aiServiceConfigs).set(updates).where(eq(schema.aiServiceConfigs.id, id)).run()
  syncStaleMediaConfigReferences(existing.serviceType)
  return success(c)
})

// POST /ai-configs/:id/restore
app.post('/:id/restore', async (c) => {
  const id = Number(c.req.param('id'))
  const existing = getServiceConfig(id, { includeDeleted: true })
  if (!existing) return notFound(c)
  db.update(schema.aiServiceConfigs).set({
    deletedAt: null,
    updatedAt: now(),
  }).where(eq(schema.aiServiceConfigs.id, id)).run()
  const row = getServiceConfig(id)
  if (row) syncStaleMediaConfigReferences(row.serviceType)
  return success(c, row ? serializeConfig(row) : null)
})

// DELETE /ai-configs/:id
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const existing = getServiceConfig(id)
  if (!existing) return notFound(c)
  db.update(schema.aiServiceConfigs).set({
    deletedAt: now(),
    updatedAt: now(),
  }).where(eq(schema.aiServiceConfigs.id, id)).run()
  syncStaleMediaConfigReferences(existing.serviceType)
  return success(c)
})

// GET /ai-providers
export const aiProviders = new Hono()
aiProviders.get('/protocols', async (c) => {
  return success(c, listProviderProtocols())
})

aiProviders.get('/', async (c) => {
  const serviceType = c.req.query('service_type')
  let rows = db.select().from(schema.aiServiceProviders).all()
  if (serviceType) rows = rows.filter(r => r.serviceType === serviceType)
  const parsed = rows.map(serializeProvider)
  return success(c, parsed)
})

// POST /ai-providers
aiProviders.post('/', async (c) => {
  const body = await c.req.json()
  const displayName = parseProviderDisplayName(body)
  const protocol = parseProviderProtocol(body)

  if (!body.service_type || !displayName || !protocol) {
    return badRequest(c, 'service_type, display_name and protocol are required')
  }
  const runtimeError = validateRuntimeSupport(body.service_type, protocol)
  if (runtimeError) return badRequest(c, runtimeError)

  const ts = now()
  const sourceConfigId = Number(body.source_config_id || body.sourceConfigId || 0)
  const sourceConfig = sourceConfigId ? getServiceConfig(sourceConfigId) : null
  if (sourceConfigId && !sourceConfig) {
    return badRequest(c, 'source_config_id is invalid')
  }
  if (sourceConfig && sourceConfig.serviceType !== body.service_type) {
    return badRequest(c, 'source_config_id service_type mismatch')
  }
  const plainKey = body.api_key || body.apiKey || resolveStoredApiKey(sourceConfig, {
    sourceConfigId,
    provider: sourceConfig?.provider,
  }) || ''
  const res = db.insert(schema.aiServiceProviders).values({
    serviceType: body.service_type,
    name: parseProviderInternalName(body, displayName),
    displayName,
    provider: protocol,
    defaultUrl: body.default_url || body.defaultUrl || '',
    queryEndpoint: body.query_endpoint || body.queryEndpoint || '',
    apiKey: '',
    encryptedApiKey: plainKey ? encryptSecret(plainKey) : null,
    presetModels: JSON.stringify(parseModelList(body.preset_models || body.presetModels || body.model)),
    description: body.description || '',
    isCustom: 'is_custom' in body ? Boolean(body.is_custom) : true,
    isActive: 'is_active' in body ? Boolean(body.is_active) : true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const [row] = db.select().from(schema.aiServiceProviders)
    .where(eq(schema.aiServiceProviders.id, Number(res.lastInsertRowid))).all()

  return created(c, serializeProvider(row))
})

// PUT /ai-providers/:id
aiProviders.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const [existing] = db.select().from(schema.aiServiceProviders)
    .where(eq(schema.aiServiceProviders.id, id)).all()
  if (!existing) return notFound(c)

  const updates: Record<string, any> = { updatedAt: now() }
  const displayName = parseProviderDisplayName(body)
  const protocol = parseProviderProtocol(body)
  const protocolWasProvided = 'protocol' in body || 'provider' in body

  if (protocolWasProvided && !protocol) {
    return badRequest(c, 'protocol is required')
  }
  const nextServiceType = 'service_type' in body ? body.service_type : existing.serviceType
  const nextProtocol = protocol || existing.provider
  const runtimeError = validateRuntimeSupport(nextServiceType, nextProtocol)
  if (runtimeError) return badRequest(c, runtimeError)

  if (displayName) {
    updates.displayName = displayName
    if ('name' in body) updates.name = parseProviderInternalName(body, displayName)
  }
  if ('service_type' in body) updates.serviceType = body.service_type
  if (protocol) updates.provider = protocol
  if ('default_url' in body || 'defaultUrl' in body) updates.defaultUrl = body.default_url || body.defaultUrl || ''
  if ('query_endpoint' in body || 'queryEndpoint' in body) updates.queryEndpoint = body.query_endpoint || body.queryEndpoint || ''
  if ('api_key' in body || 'apiKey' in body) {
    const plainKey = body.api_key || body.apiKey || ''
    updates.apiKey = ''
    updates.encryptedApiKey = plainKey ? encryptSecret(plainKey) : null
  }
  if ('preset_models' in body || 'presetModels' in body || 'model' in body) {
    updates.presetModels = JSON.stringify(parseModelList(body.preset_models || body.presetModels || body.model))
  }
  if ('description' in body) updates.description = body.description || ''
  if ('is_custom' in body) updates.isCustom = Boolean(body.is_custom)
  if ('is_active' in body) updates.isActive = Boolean(body.is_active)

  db.update(schema.aiServiceProviders).set(updates)
    .where(eq(schema.aiServiceProviders.id, id)).run()

  const [row] = db.select().from(schema.aiServiceProviders)
    .where(eq(schema.aiServiceProviders.id, id)).all()
  return success(c, serializeProvider(row))
})

// DELETE /ai-providers/:id
aiProviders.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  db.delete(schema.aiServiceProviders).where(eq(schema.aiServiceProviders.id, id)).run()
  return success(c)
})

export default app
