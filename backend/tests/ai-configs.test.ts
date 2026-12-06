import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-ai-configs-'))
const originalEncryptionKey = process.env.HUOBAO_ENCRYPTION_KEY
process.env.DB_PATH = path.join(tempDir, 'ai-configs.db')
process.env.HUOBAO_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  getActiveConfig,
  getTextConfig,
  getTextProviderBaseUrl,
} = await import('../src/services/ai.js')
const { listProviderProtocols, listTextRuntimeProtocols, supportsRuntimeService } = await import('../src/services/provider-protocols.js')
const { getTTSAdapter, getVideoAdapter } = await import('../src/services/adapters/registry.js')
const { default: aiConfigs, aiProviders } = await import('../src/routes/aiConfigs.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  if (originalEncryptionKey === undefined) delete process.env.HUOBAO_ENCRYPTION_KEY
  else process.env.HUOBAO_ENCRYPTION_KEY = originalEncryptionKey
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.aiServiceProviders).run()
})

test('custom provider keeps display name while protocol drives endpoint resolution', () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'My Relay',
    name: '自定义中转',
    baseUrl: 'https://relay.example.com/openai',
    apiKey: 'test-key-test',
    model: JSON.stringify(['gpt-4.1-mini']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const config = getActiveConfig('text')

  assert.ok(config)
  assert.equal(config?.provider, 'My Relay')
  assert.equal(config?.protocol, 'openai')
  assert.equal(config?.model, 'gpt-4.1-mini')
  assert.equal(getTextProviderBaseUrl(config!), 'https://relay.example.com/openai/v1')
})

test('video config update syncs stale episode and project defaults to the active config', async () => {
  const ts = now()
  const staleConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'old-video',
    name: 'Old Video',
    baseUrl: 'https://old.example.com',
    apiKey: 'test-key-old',
    model: JSON.stringify(['old-video-model']),
    settings: JSON.stringify({ protocol: 'minimax' }),
    isActive: false,
    priority: 1,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const activeConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'new-video',
    name: 'New Video',
    baseUrl: 'https://new.example.com',
    apiKey: 'test-key-new',
    model: JSON.stringify(['new-video-model']),
    settings: JSON.stringify({ protocol: 'minimax' }),
    isActive: true,
    priority: 100,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const staleConfigId = Number(staleConfigRes.lastInsertRowid)
  const activeConfigId = Number(activeConfigRes.lastInsertRowid)
  const dramaRes = db.insert(schema.dramas).values({
    title: '配置同步项目',
    status: 'draft',
    metadata: JSON.stringify({
      default_config_ids: { video_config_id: staleConfigId },
    }),
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    videoConfigId: staleConfigId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const response = await aiConfigs.request(`/${activeConfigId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_active: true }),
  })

  assert.equal(response.status, 200)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(episode.videoConfigId, activeConfigId)
  assert.equal(JSON.parse(drama.metadata || '{}').default_config_ids.video_config_id, activeConfigId)
})

test('text runtime endpoint prefixes stay aligned with provider protocol metadata', () => {
  const baseUrl = 'https://x.example.com/root'
  for (const meta of listTextRuntimeProtocols()) {
    const resolved = getTextProviderBaseUrl({
      provider: meta.protocol,
      protocol: meta.protocol,
      baseUrl,
      apiKey: 'test-key-test',
      model: 'test-model',
    })
    const expected = meta.endpoint_prefix ? `${baseUrl}${meta.endpoint_prefix}` : baseUrl
    assert.equal(resolved, expected, meta.protocol)
  }
})

test('runtime protocol capabilities are separated from model discovery support', () => {
  const protocols = listProviderProtocols()
  const openai = protocols.find(item => item.protocol === 'openai')
  const cool = protocols.find(item => item.protocol === 'cool')
  const minimax = protocols.find(item => item.protocol === 'minimax')
  const ali = protocols.find(item => item.protocol === 'ali')

  assert.ok(openai?.model_discovery_service_types.includes('video'))
  assert.equal(openai?.runtime_service_types.includes('video'), false)
  assert.equal(supportsRuntimeService('video', 'openai'), false)
  assert.equal(supportsRuntimeService('image', 'openai'), true)
  assert.deepEqual(cool?.model_discovery_service_types, ['video'])
  assert.deepEqual(cool?.runtime_service_types, ['video'])
  assert.equal(supportsRuntimeService('video', 'cool'), true)
  assert.equal(supportsRuntimeService('text', 'cool'), false)
  assert.equal(minimax?.runtime_service_types.includes('audio'), true)
  assert.equal(minimax?.runtime_service_types.includes('text'), true)
  assert.equal(ali?.runtime_service_types.includes('text'), false)

  const vidu = protocols.find(item => item.protocol === 'vidu')
  const gemini = protocols.find(item => item.protocol === 'gemini')
  const volcengine = protocols.find(item => item.protocol === 'volcengine')
  assert.equal(vidu?.runtime_behavior.videoCompletion, 'webhook')
  assert.equal(gemini?.runtime_behavior.imageCompletionPayload, 'base64')
  assert.equal(volcengine?.video_defaults.referenceMode, 'all_in_one')
})

test('media adapters do not fall back to MiniMax for unsupported protocols', () => {
  assert.equal(getVideoAdapter('cool').provider, 'cool')
  assert.throws(
    () => getVideoAdapter('openai'),
    /协议「openai」不支持视频生成/,
  )
  assert.throws(
    () => getTTSAdapter('openai'),
    /协议「openai」不支持音频生成/,
  )
})

test('unknown text protocols keep their custom base url unchanged', () => {
  const config = {
    provider: 'My Future Relay',
    protocol: 'future-relay',
    baseUrl: 'https://relay.example.com/custom-openai-path',
    apiKey: 'test-key-test',
    model: 'test-model',
  }

  assert.equal(getTextProviderBaseUrl(config), 'https://relay.example.com/custom-openai-path')
})

test('config list uses the same protocol resolution as active config selection', async () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'My Relay',
    name: '自定义中转',
    baseUrl: 'https://relay.example.com/openai',
    apiKey: 'test-key-test',
    model: JSON.stringify(['gpt-4.1-mini']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const config = getActiveConfig('text')
  const response = await aiConfigs.request('/?service_type=text')
  const payload = await response.json() as any

  assert.equal(response.status, 200)
  assert.equal(config?.protocol, 'openai')
  assert.equal(payload.data[0].provider, 'My Relay')
  assert.equal(payload.data[0].protocol, config?.protocol)
  assert.equal(payload.data[0].has_api_key, true)
  assert.equal('api_key' in payload.data[0], false)
})

test('config list sorts active usable configs by priority for frontend defaults', async () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values([
    {
      serviceType: 'text',
      provider: 'Codeer',
      name: 'Codeer GPT',
      baseUrl: 'https://codeer.example.com/v1',
      apiKey: 'test-key-codeer',
      model: JSON.stringify(['gpt-5.5']),
      settings: JSON.stringify({ protocol: 'openai' }),
      isActive: true,
      priority: 108,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      serviceType: 'text',
      provider: 'Deepseek',
      name: 'Deepseek',
      baseUrl: 'https://deepseek.example.com',
      apiKey: 'test-key-deepseek',
      model: JSON.stringify(['deepseek-v4-pro']),
      settings: JSON.stringify({ protocol: 'openai' }),
      isActive: true,
      priority: 109,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      serviceType: 'text',
      provider: 'Minimax',
      name: 'Inactive MiniMax',
      baseUrl: 'https://minimax.example.com/v1',
      apiKey: 'test-key-minimax',
      model: JSON.stringify(['MiniMax-M2.5']),
      settings: JSON.stringify({ protocol: 'minimax' }),
      isActive: false,
      priority: 999,
      createdAt: ts,
      updatedAt: ts,
    },
  ]).run()

  const response = await aiConfigs.request('/?service_type=text')
  const payload = await response.json() as any

  assert.equal(response.status, 200)
  assert.deepEqual(payload.data.map((item: any) => item.name), [
    'Deepseek',
    'Codeer GPT',
    'Inactive MiniMax',
  ])
})

test('image config list returns backend-owned image capabilities', async () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image',
    provider: '火山方舟',
    name: 'Seedream 4.5',
    baseUrl: 'https://ark.cn-beijing.volces.com',
    apiKey: 'ark-test',
    model: JSON.stringify(['doubao-seedream-4-5-251128']),
    settings: JSON.stringify({ protocol: 'volcengine' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiConfigs.request('/?service_type=image')
  const payload = await response.json() as any

  assert.equal(response.status, 200)
  assert.equal(payload.data[0].image_capabilities.default_size, '2560x1440')
  assert.ok(payload.data[0].image_capabilities.size_options.some((item: any) => (
    item.label === '9:16 · 2K' && item.size === '1440x2560'
  )))
  assert.equal(payload.data[0].video_capabilities, undefined)
})

test('service provider display names are not treated as protocols on write', async () => {
  const response = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: '我的 GPT 中转',
      name: 'Missing Protocol Relay',
      base_url: 'https://relay.example.com',
      api_key: 'test-key-test',
      model: ['gpt-5.4'],
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 400)
  assert.match(payload.message, /protocol is required/)
})

test('known provider names remain valid legacy protocol input', async () => {
  const response = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: 'openai',
      name: 'Legacy OpenAI Config',
      base_url: 'https://api.example.com',
      api_key: 'test-key-test',
      model: ['gpt-5.4'],
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 201)
  assert.equal(payload.data.provider, 'openai')
  assert.equal(payload.data.protocol, 'openai')
})

test('deleted service configs are hidden from active lists and can be restored', async () => {
  const ts = now()
  const created = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Restorable Config',
    baseUrl: 'https://api.example.com',
    apiKey: 'test-key-restorable',
    model: JSON.stringify(['gpt-4.1-mini']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const id = Number(created.lastInsertRowid)

  const deleteResp = await aiConfigs.request(`/${id}`, { method: 'DELETE' })
  assert.equal(deleteResp.status, 200)

  const listResp = await aiConfigs.request('/?service_type=text')
  const listPayload = await listResp.json() as any
  assert.equal(listPayload.data.length, 0)
  assert.equal(getActiveConfig('text'), null)

  const deletedResp = await aiConfigs.request('/deleted?service_type=text')
  const deletedPayload = await deletedResp.json() as any
  assert.equal(deletedResp.status, 200)
  assert.equal(deletedPayload.data.length, 1)
  assert.equal(deletedPayload.data[0].id, id)
  assert.ok(deletedPayload.data[0].deleted_at)

  const getDeletedResp = await aiConfigs.request(`/${id}`)
  assert.equal(getDeletedResp.status, 404)

  const restoreResp = await aiConfigs.request(`/${id}/restore`, { method: 'POST' })
  assert.equal(restoreResp.status, 200)

  const restoredListResp = await aiConfigs.request('/?service_type=text')
  const restoredListPayload = await restoredListResp.json() as any
  assert.equal(restoredListPayload.data.length, 1)
  assert.equal(restoredListPayload.data[0].id, id)
  assert.equal(restoredListPayload.data[0].deleted_at, null)
  assert.equal(getActiveConfig('text')?.name, 'Restorable Config')
})

test('text configs without model fail fast with a clear error', () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'GPT',
    name: 'GPT',
    baseUrl: 'https://relay.example.com/openai',
    apiKey: 'test-key-test',
    model: JSON.stringify([]),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(
    () => getTextConfig(),
    /文本 AI 配置「GPT」缺少 model/,
  )
})

test('custom provider profile stores reusable relay defaults without exposing api key', async () => {
  const createResp = await aiProviders.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      display_name: '我的 GPT 中转',
      protocol: 'openai',
      default_url: 'https://relay.example.com',
      query_endpoint: '/custom/models',
      api_key: 'test-key-profile-secret',
      preset_models: ['gpt-5.4', 'gpt-image-2'],
    }),
  })

  assert.equal(createResp.status, 201)
  const createdPayload = await createResp.json() as any
  assert.equal(createdPayload.data.display_name, '我的 GPT 中转')
  assert.equal(createdPayload.data.provider, 'openai')
  assert.equal(createdPayload.data.default_url, 'https://relay.example.com')
  assert.equal(createdPayload.data.query_endpoint, '/custom/models')
  assert.equal(createdPayload.data.is_custom, true)
  assert.equal(createdPayload.data.has_api_key, true)
  assert.equal('api_key' in createdPayload.data, false)

  const listResp = await aiProviders.request('/?service_type=text')
  const listPayload = await listResp.json() as any

  assert.equal(listPayload.data.length, 1)
  assert.deepEqual(listPayload.data[0].preset_models, ['gpt-5.4', 'gpt-image-2'])
})

test('custom provider profile rejects display names as protocol input', async () => {
  const createResp = await aiProviders.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      display_name: '我的 GPT 中转',
      protocol: '我的 GPT 中转',
      default_url: 'https://relay.example.com',
      preset_models: ['gpt-5.4'],
    }),
  })
  const createPayload = await createResp.json() as any

  assert.equal(createResp.status, 400)
  assert.match(createPayload.message, /protocol/)
})

test('custom provider profile update rejects display names passed as provider', async () => {
  const ts = now()
  const profileRes = db.insert(schema.aiServiceProviders).values({
    serviceType: 'text',
    name: 'relay-profile',
    displayName: 'Relay Profile',
    provider: 'openai',
    defaultUrl: 'https://relay.example.com',
    queryEndpoint: '/models',
    apiKey: 'test-key-profile-secret',
    presetModels: JSON.stringify([]),
    isCustom: true,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiProviders.request(`/${Number(profileRes.lastInsertRowid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: '我的 GPT 中转',
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 400)
  assert.match(payload.message, /protocol/)
  const [stored] = db.select().from(schema.aiServiceProviders)
    .where(eq(schema.aiServiceProviders.id, Number(profileRes.lastInsertRowid))).all()
  assert.equal(stored.provider, 'openai')
})

test('custom provider profile can copy a saved service config key without exposing it', async () => {
  const ts = now()
  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'Existing Relay',
    name: 'Existing Relay',
    baseUrl: 'https://relay.example.com',
    apiKey: 'test-key-existing-config-key',
    model: JSON.stringify(['gpt-5.4']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const createResp = await aiProviders.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      display_name: '复用已有配置',
      protocol: 'openai',
      default_url: 'https://relay.example.com',
      source_config_id: Number(configRes.lastInsertRowid),
      preset_models: ['gpt-5.4'],
    }),
  })

  assert.equal(createResp.status, 201)
  const createdPayload = await createResp.json() as any
  assert.equal(createdPayload.data.has_api_key, true)
  assert.equal('api_key' in createdPayload.data, false)

  const [stored] = db.select().from(schema.aiServiceProviders)
    .where(eq(schema.aiServiceProviders.id, createdPayload.data.id)).all()
  assert.equal(stored.apiKey, '')
  assert.ok(stored.encryptedApiKey)
})

test('provider protocol catalog exposes settings metadata for frontend configuration', async () => {
  const response = await aiProviders.request('/protocols')
  const payload = await response.json() as any

  assert.equal(response.status, 200)
  const protocols = payload.data.map((item: any) => item.protocol)
  assert.ok(protocols.includes('openai'))
  assert.ok(protocols.includes('cool'))
  assert.ok(protocols.includes('deepwl-seedance'))
  assert.ok(protocols.includes('volcengine'))

  const cool = payload.data.find((item: any) => item.protocol === 'cool')
  assert.equal(cool.endpoint_prefix, '/v1/cool')
  assert.deepEqual(cool.model_discovery_service_types, ['video'])
  assert.deepEqual(cool.runtime_service_types, ['video'])
  assert.match(cool.base_url_hints.video, /api\.mjapi\.cc\.cd/)
  assert.equal(cool.video_defaults, undefined)
  assert.ok(cool.fallback_models.video.includes('seedance_2_fast'))

  const deepwl = payload.data.find((item: any) => item.protocol === 'deepwl-seedance')
  assert.equal(deepwl.endpoint_prefix, '/v1')
  assert.deepEqual(deepwl.model_discovery_service_types, [])
  assert.deepEqual(deepwl.runtime_service_types, ['video'])
  assert.match(deepwl.base_url_hints.video, /zx1\.deepwl\.net/)
  assert.equal(deepwl.video_defaults.referenceMode, 'all_in_one')
  assert.ok(deepwl.fallback_models.video.includes('doubao-seedance-2-0-260128'))

  const volcengine = payload.data.find((item: any) => item.protocol === 'volcengine')
  assert.equal(volcengine.endpoint_prefix, '/api/v3')
  assert.deepEqual(volcengine.model_discovery_service_types, ['text', 'image', 'video'])
  assert.match(volcengine.base_url_hints.video, /Seedance/)
  assert.equal(volcengine.video_defaults.referenceMode, 'all_in_one')
  assert.ok(volcengine.fallback_models.video.includes('doubao-seedance-2-0-260128'))
})

test('service config can reuse a custom provider profile api key without exposing it in the request', async () => {
  const ts = now()
  const profileRes = db.insert(schema.aiServiceProviders).values({
    serviceType: 'text',
    name: 'relay-profile',
    displayName: 'Relay Profile',
    provider: 'openai',
    defaultUrl: 'https://relay.example.com',
    queryEndpoint: '/models',
    apiKey: 'test-key-profile-secret',
    presetModels: JSON.stringify([]),
    isCustom: true,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const createResp = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: 'Relay Profile',
      name: 'Text via Relay Profile',
      model: ['gpt-5.4'],
      settings: {
        protocol: 'openai',
        provider_profile_id: Number(profileRes.lastInsertRowid),
      },
    }),
  })

  assert.equal(createResp.status, 201)
  const createdPayload = await createResp.json() as any
  assert.equal(createdPayload.data.base_url, 'https://relay.example.com')
  assert.equal(createdPayload.data.query_endpoint, '/models')
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, createdPayload.data.id)).all()
  assert.equal(stored.apiKey, '')

  const blankEndpointResp = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: 'Relay Profile',
      name: 'Text via Relay Profile Without Custom Model Endpoint',
      query_endpoint: '',
      model: ['gpt-5.4'],
      settings: {
        protocol: 'openai',
        provider_profile_id: Number(profileRes.lastInsertRowid),
      },
    }),
  })

  assert.equal(blankEndpointResp.status, 201)
  const blankEndpointPayload = await blankEndpointResp.json() as any
  assert.equal(blankEndpointPayload.data.query_endpoint, '')
})

test('config test uses saved provider profile model endpoint when the form hides query_endpoint', async () => {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init })
    return new Response(JSON.stringify({ models: [{ id: 'relay-profile-model' }] }), { status: 200 })
  }) as typeof fetch

  try {
    const ts = now()
    const profileRes = db.insert(schema.aiServiceProviders).values({
      serviceType: 'text',
      name: 'relay-profile-with-model-endpoint',
      displayName: 'Relay With Model Endpoint',
      provider: 'openai',
      defaultUrl: 'https://relay.example.com/base',
      queryEndpoint: '/custom/models',
      apiKey: 'test-key-profile-secret',
      presetModels: JSON.stringify([]),
      isCustom: true,
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
    }).run()

    const response = await aiConfigs.request('/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_type: 'text',
        provider: 'Relay With Model Endpoint',
        settings: {
          protocol: 'openai',
          provider_profile_id: Number(profileRes.lastInsertRowid),
        },
        model: ['manual-fallback'],
      }),
    })
    const payload = await response.json() as any

    assert.equal(response.status, 200)
    assert.deepEqual(payload.data.models, ['relay-profile-model'])
    assert.equal(requests[0]?.url, 'https://relay.example.com/base/custom/models')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('config test can reuse a saved service config key without exposing it to the client', async () => {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init })
    return new Response(JSON.stringify({ data: [{ id: 'gpt-saved-key' }] }), { status: 200 })
  }) as typeof fetch

  try {
    const ts = now()
    const insert = db.insert(schema.aiServiceConfigs).values({
      serviceType: 'text',
      provider: 'OpenAI Relay',
      name: 'OpenAI Relay',
      baseUrl: 'https://relay.example.com',
      apiKey: 'test-key-saved-config',
      model: JSON.stringify(['gpt-manual']),
      settings: JSON.stringify({ protocol: 'openai' }),
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
    }).run()

    const listResp = await aiConfigs.request('/?service_type=text')
    const listPayload = await listResp.json() as any
    assert.equal(listPayload.data[0].has_api_key, true)
    assert.equal('api_key' in listPayload.data[0], false)

    const response = await aiConfigs.request('/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config_id: Number(insert.lastInsertRowid),
        service_type: 'text',
        provider: 'OpenAI Relay',
        protocol: 'openai',
        base_url: 'https://relay.example.com',
        model: ['gpt-manual'],
      }),
    })
    const payload = await response.json() as any

    assert.equal(response.status, 200)
    assert.deepEqual(payload.data.models, ['gpt-saved-key'])
    assert.equal(requests[0]?.url, 'https://relay.example.com/v1/models')
    assert.equal((requests[0]?.init?.headers as Record<string, string>)?.Authorization, 'Bearer test-key-saved-config')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('updating a service config without api_key preserves the stored key', async () => {
  const ts = now()
  const insert = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'OpenAI Relay',
    name: 'OpenAI Relay',
    baseUrl: 'https://relay.example.com',
    apiKey: 'test-key-existing',
    model: JSON.stringify(['gpt-old']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiConfigs.request(`/${Number(insert.lastInsertRowid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: 'OpenAI Relay',
      name: 'OpenAI Relay Updated',
      protocol: 'openai',
      base_url: 'https://relay.example.com/v2',
      model: ['gpt-new'],
      settings: { protocol: 'openai' },
    }),
  })

  assert.equal(response.status, 200)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, Number(insert.lastInsertRowid))).all()
  assert.equal(stored.apiKey, 'test-key-existing')
  assert.equal(stored.baseUrl, 'https://relay.example.com/v2')
  assert.equal(stored.model, JSON.stringify(['gpt-new']))
})

test('updating a service config merges partial settings with existing profile metadata', async () => {
  const ts = now()
  const insert = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'OpenAI Relay',
    name: 'OpenAI Relay',
    baseUrl: 'https://relay.example.com',
    apiKey: 'test-key-existing',
    model: JSON.stringify(['gpt-old']),
    settings: JSON.stringify({
      protocol: 'openai',
      provider_profile_id: 42,
      keep_me: 'yes',
    }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiConfigs.request(`/${Number(insert.lastInsertRowid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      settings: {
        keep_me: 'updated',
      },
    }),
  })

  assert.equal(response.status, 200)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, Number(insert.lastInsertRowid))).all()
  assert.deepEqual(JSON.parse(String(stored.settings)), {
    protocol: 'openai',
    provider_profile_id: 42,
    keep_me: 'updated',
  })
})

test('updating a service config display name preserves existing protocol', async () => {
  const ts = now()
  const insert = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'Old Relay Label',
    name: 'Old Relay',
    baseUrl: 'https://relay.example.com',
    apiKey: 'test-key-existing',
    model: JSON.stringify(['gpt-old']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiConfigs.request(`/${Number(insert.lastInsertRowid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'New Relay Label',
    }),
  })

  assert.equal(response.status, 200)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, Number(insert.lastInsertRowid))).all()
  assert.equal(stored.provider, 'New Relay Label')
  assert.equal(JSON.parse(String(stored.settings)).protocol, 'openai')
})

test('updating legacy config display name backfills protocol before provider becomes a label', async () => {
  const ts = now()
  const insert = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Legacy OpenAI',
    baseUrl: 'https://relay.example.com',
    apiKey: 'test-key-existing',
    model: JSON.stringify(['gpt-old']),
    settings: null,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiConfigs.request(`/${Number(insert.lastInsertRowid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'New Relay Label',
    }),
  })

  assert.equal(response.status, 200)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, Number(insert.lastInsertRowid))).all()
  assert.equal(stored.provider, 'New Relay Label')
  assert.equal(JSON.parse(String(stored.settings)).protocol, 'openai')

  const listResp = await aiConfigs.request('/?service_type=text')
  const listPayload = await listResp.json() as any
  assert.equal(listPayload.data[0].protocol, 'openai')
  assert.equal(listPayload.data[0].is_usable, true)
})

test('config list marks protocols without runtime support as unusable for that service', async () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'OpenAI Video',
    name: 'Unsupported Video Config',
    baseUrl: 'https://relay.example.com',
    apiKey: 'test-key-test',
    model: JSON.stringify(['gpt-video-future']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiConfigs.request('/?service_type=video')
  const payload = await response.json() as any

  assert.equal(response.status, 200)
  assert.equal(payload.data[0].is_runtime_supported, false)
  assert.equal(payload.data[0].is_usable, false)
  assert.match(payload.data[0].runtime_error, /不支持视频生成/)
})

test('creating a config rejects protocols that cannot generate the selected service type', async () => {
  const response = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'video',
      provider: 'OpenAI Video',
      name: 'Unsupported Video Config',
      base_url: 'https://relay.example.com',
      api_key: 'test-key-test',
      model: ['gpt-video-future'],
      protocol: 'openai',
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 400)
  assert.match(payload.message, /不支持视频生成/)
})

test('creating a cool video config is accepted with backend-owned capabilities', async () => {
  const response = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'video',
      provider: 'Cool API 网关',
      name: 'Cool Seedance',
      base_url: 'https://api.mjapi.cc.cd',
      api_key: 'test-key-cool-test',
      model: ['seedance_2_fast'],
      protocol: 'cool',
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 201)
  assert.equal(payload.data.protocol, 'cool')
  assert.deepEqual(payload.data.model, ['seedance_2_fast'])
  assert.equal(payload.data.is_runtime_supported, true)
  assert.equal(payload.data.video_capabilities.min_duration_seconds, 4)
  assert.equal(payload.data.video_capabilities.max_duration_seconds, 15)
  assert.ok(payload.data.video_capabilities.aspect_ratios.includes('2:1'))
  assert.ok(payload.data.video_capabilities.resolutions.includes('1080p'))
})

test('creating a DeepWL Seedance video config is accepted with backend-owned capabilities', async () => {
  const response = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'video',
      provider: 'DeepWL / 多元探索 Seedance',
      name: 'DeepWL Seedance',
      base_url: 'https://zx1.deepwl.net',
      api_key: 'test-key-deepwl-test',
      model: ['doubao-seedance-2-0-260128'],
      protocol: 'deepwl-seedance',
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 201)
  assert.equal(payload.data.protocol, 'deepwl-seedance')
  assert.deepEqual(payload.data.model, ['doubao-seedance-2-0-260128'])
  assert.equal(payload.data.is_runtime_supported, true)
  assert.equal(payload.data.video_capabilities.min_duration_seconds, 4)
  assert.equal(payload.data.video_capabilities.max_duration_seconds, 15)
  assert.deepEqual(payload.data.video_capabilities.resolutions, ['480p', '720p', '1080p'])
  assert.deepEqual(payload.data.video_capabilities.aspect_ratios, ['16:9', '9:16', '1:1', '4:3', 'adaptive'])
  assert.equal(payload.data.video_capabilities.max_reference_images, 9)
})

test('testing a config skips model discovery when runtime generation is unsupported', async () => {
  const originalFetch = globalThis.fetch
  let fetchCount = 0
  globalThis.fetch = (async () => {
    fetchCount += 1
    return new Response('{}', { status: 200 })
  }) as typeof fetch

  try {
    const response = await aiConfigs.request('/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_type: 'video',
        provider: 'OpenAI Video',
        protocol: 'openai',
        base_url: 'https://relay.example.com',
        api_key: 'test-key-test',
        model: ['gpt-video-future'],
      }),
    })
    const payload = await response.json() as any

    assert.equal(response.status, 200)
    assert.equal(payload.data.ok, false)
    assert.equal(payload.data.skipped, true)
    assert.match(payload.data.message, /不支持视频生成/)
    assert.equal(fetchCount, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('text image video config tests do not fall back to paid probe when model discovery is unsupported', async () => {
  const originalFetch = globalThis.fetch
  let fetchCount = 0
  globalThis.fetch = (async () => {
    fetchCount += 1
    return new Response('{}', { status: 200 })
  }) as typeof fetch

  try {
    const response = await aiConfigs.request('/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_type: 'video',
        provider: 'minimax',
        protocol: 'minimax',
        base_url: 'https://api.minimax.io',
        api_key: 'test-key-test',
        model: ['video-01'],
      }),
    })
    const payload = await response.json() as any

    assert.equal(response.status, 200)
    assert.equal(payload.data.ok, false)
    assert.equal(payload.data.reachable, false)
    assert.equal(payload.data.skipped, true)
    assert.equal(payload.data.url, '')
    assert.deepEqual(payload.data.models, [])
    assert.match(payload.data.message, /暂不支持自动抓取模型列表/)
    assert.match(payload.data.message, /未发送测试请求/)
    assert.equal(fetchCount, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
