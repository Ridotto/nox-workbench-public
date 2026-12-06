import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, sql } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-custom-references-'))
const originalNodeEnv = process.env.NODE_ENV
const originalStoragePath = process.env.STORAGE_PATH
process.env.DB_PATH = path.join(tempDir, 'custom-references.db')
process.env.NODE_ENV = 'test'
process.env.STORAGE_PATH = path.join(tempDir, 'static')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const customReferencesRoute = (await import('../src/routes/customReferences.js')).default
const imagesRoute = (await import('../src/routes/images.js')).default
const promptReferencesRoute = (await import('../src/routes/promptReferences.js')).default
const { projectAssetLibrary } = await import('../src/services/asset-library-projection.js')
const { applyImageGenerationToTarget } = await import('../src/services/generation-history.js')
const { getImageGenerationTargetError } = await import('../src/services/generation-target-guards.js')
const {
  setCurrentCustomReferenceVersionFromGeneration,
} = await import('../src/services/canonical-asset-service.js')
const {
  buildReferenceAssetsByPrompt,
  listReferenceEntriesForStoryboard,
} = await import('../src/services/asset-reference-names.js')
const {
  promoteCustomReferenceToProductionAsset,
} = await import('../src/services/asset-production-objects.js')

const JSON_HEADERS = { 'Content-Type': 'application/json' }
const LEGACY_ASSETS_WRITE_HEADERS = {
  ...JSON_HEADERS,
  'x-huobao-legacy-assets-write': 'true',
}
const LEGACY_ASSETS_WRITE_ONLY_HEADERS = { 'x-huobao-legacy-assets-write': 'true' }

after(() => {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = originalNodeEnv
  if (originalStoragePath === undefined) delete process.env.STORAGE_PATH
  else process.env.STORAGE_PATH = originalStoragePath
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.promptReferences).run()
  db.delete(schema.assets).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedDrama() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '自定义参考测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return { dramaId, episodeId: Number(episodeRes.lastInsertRowid), ts }
}

function seedImageConfig(ts = now()) {
  return Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image',
    provider: 'openai',
    name: 'Stub Image',
    baseUrl: 'https://image.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-image']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
}

async function waitForImageGeneration(id: number) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const [row] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, id))
      .all()
    if (row && row.status !== 'processing') return row
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const [row] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id))
    .all()
  return row
}

test('custom references can be created from an uploaded local image path', async () => {
  const { dramaId, episodeId } = seedDrama()

  const response = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '雨夜手术台参考',
      description: '冷色灯光、金属器械',
      local_path: 'static/uploads/ref.png',
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as any
  assert.equal(body.data.category, 'custom_reference')
  assert.equal(body.data.local_path, 'static/uploads/ref.png')
  assert.equal(body.data.url, 'static/uploads/ref.png')

  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.kind, 'custom_reference')
  assert.equal(identity.referenceName, '雨夜手术台参考')
  assert.equal(identity.scope, 'episode')

  const [version] = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identity.id)).all()
  assert.equal(version.localPath, 'static/uploads/ref.png')
  assert.equal(version.isCurrent, true)

  const [legacyLink] = db.select().from(schema.assetLegacyLinks)
    .where(eq(schema.assetLegacyLinks.assetIdentityId, identity.id)).all()
  assert.equal(legacyLink.legacyKind, 'custom_reference')
  assert.equal(legacyLink.legacyId, body.data.id)
  assert.equal(legacyLink.isPrimary, true)

  const [occurrence] = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrence.episodeId, episodeId)
  assert.equal(occurrence.storyboardId, null)
})

test('custom reference image generation is tracked as custom_reference target type', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  seedImageConfig(ts)
  const originalFetch = globalThis.fetch
  const onePixelPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mP8z8BQDwAFgwJ/lB5M3wAAAABJRU5ErkJggg=='
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ b64_json: onePixelPng }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
  const createResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '窗边雨痕',
      description: '玻璃上的雨痕和霓虹反光',
    }),
  })
  assert.equal(createResponse.status, 201)
  const assetId = Number((await createResponse.json() as any).data.id)

  try {
    const generateResponse = await customReferencesRoute.request(`/${assetId}/generate-image`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ prompt: '生成窗边雨痕参考图' }),
    })
    assert.equal(generateResponse.status, 200)
    const body = await generateResponse.json() as any
    const generationId = Number(body.data.image_generation_id || body.data.imageGenerationId)

    const generation = await waitForImageGeneration(generationId)
    assert.equal(generation.targetType, 'custom_reference')
    assert.equal(generation.imageType, 'custom_reference')
    assert.equal(generation.frameType, `custom_reference_asset:${assetId}`)
    assert.equal(generation.status, 'completed')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('formal custom references use the dedicated route for create, read, update, history, promotion, and archive', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const globalResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      is_global: true,
      type: 'image',
      name: '全剧手部参考',
      description: '全剧通用手部动作',
      local_path: 'static/refs/global-hand.png',
    }),
  })
  assert.equal(globalResponse.status, 201)
  const globalBody = await globalResponse.json() as any
  assert.equal(globalBody.data.name, '全剧手部参考')
  assert.equal(globalBody.data.episode_id, null)

  const episodeResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      type: 'image',
      name: '本集袖口参考',
      description: '血迹袖口',
      local_path: 'static/refs/cuff.png',
    }),
  })
  assert.equal(episodeResponse.status, 201)
  const episodeBody = await episodeResponse.json() as any
  const refId = Number(episodeBody.data.id)
  assert.equal(episodeBody.data.category, 'custom_reference')
  assert.equal(episodeBody.data.episode_id, episodeId)

  const projectListResponse = await customReferencesRoute.request(`/?drama_id=${dramaId}`)
  assert.equal(projectListResponse.status, 200)
  const projectListBody = await projectListResponse.json() as any
  assert.deepEqual(projectListBody.data.map((item: any) => item.name), ['全剧手部参考'])

  const episodeListResponse = await customReferencesRoute.request(`/?drama_id=${dramaId}&episode_id=${episodeId}`)
  assert.equal(episodeListResponse.status, 200)
  const episodeListBody = await episodeListResponse.json() as any
  assert.deepEqual(
    episodeListBody.data.map((item: any) => item.name).sort(),
    ['全剧手部参考', '本集袖口参考'],
  )

  const updateResponse = await customReferencesRoute.request(`/${refId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      name: '本集袖口定版',
      description: '血迹袖口，冷光',
    }),
  })
  assert.equal(updateResponse.status, 200)
  const updateBody = await updateResponse.json() as any
  assert.equal(updateBody.data.name, '本集袖口定版')
  assert.equal(updateBody.data.description, '血迹袖口，冷光')

  const imageGenerationId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    episodeId,
    imageType: 'custom_reference',
    frameType: `custom_reference_asset:${refId}`,
    prompt: '血迹袖口历史图',
    status: 'completed',
    localPath: 'static/images/cuff-v2.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const applyResponse = await customReferencesRoute.request(`/${refId}/apply-generation`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ image_generation_id: imageGenerationId }),
  })
  assert.equal(applyResponse.status, 200)
  const applyBody = await applyResponse.json() as any
  assert.equal(applyBody.data.custom_reference.local_path, 'static/images/cuff-v2.png')

  const promoteResponse = await customReferencesRoute.request(`/${refId}/save-as-production-asset`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      target_kind: 'prop',
      episode_id: episodeId,
      name: '血迹袖口',
    }),
  })
  assert.equal(promoteResponse.status, 201)
  const promoteBody = await promoteResponse.json() as any
  assert.equal(promoteBody.data.name, '血迹袖口')
  assert.equal(promoteBody.data.local_path, 'static/images/cuff-v2.png')
  const [propLink] = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.propId, promoteBody.data.id)).all()
  assert.equal(propLink.episodeId, episodeId)

  const deleteResponse = await customReferencesRoute.request(`/${refId}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 200)
  const [archived] = db.select().from(schema.assets).where(eq(schema.assets.id, refId)).all()
  assert.ok(archived.deletedAt)
})

test('formal custom reference route rejects prompt-scoped legacy rows and prompt-scoped creates', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '本集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const createResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      storyboard_id: storyboardId,
      name: '镜头一次性参考',
      local_path: 'static/refs/prompt-only.png',
    }),
  })
  assert.equal(createResponse.status, 400)
  assert.match((await createResponse.json() as any).message, /prompt-references/)

  const legacyPromptScopedId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '旧镜头参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/legacy-shot.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const updateResponse = await customReferencesRoute.request(`/${legacyPromptScopedId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name: '不应更新' }),
  })
  assert.equal(updateResponse.status, 400)
  assert.match((await updateResponse.json() as any).message, /prompt-references/)

  const generateResponse = await customReferencesRoute.request(`/${legacyPromptScopedId}/generate-image`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ prompt: '不应生成' }),
  })
  assert.equal(generateResponse.status, 400)
  assert.match((await generateResponse.json() as any).message, /prompt-references/)

  const [legacy] = db.select().from(schema.assets).where(eq(schema.assets.id, legacyPromptScopedId)).all()
  assert.equal(legacy.name, '旧镜头参考')
  assert.equal(legacy.imageGenId, null)
})

test('custom references reject episode or storyboard owners from another drama', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const other = seedDrama()
  const otherStoryboardRes = db.insert(schema.storyboards).values({
    episodeId: other.episodeId,
    storyboardNumber: 1,
    title: '其他项目镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const wrongEpisodeResponse = await assetsRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: other.episodeId,
      name: '错误集参考',
      local_path: 'static/uploads/ref.png',
    }),
  })
  assert.equal(wrongEpisodeResponse.status, 400)

  const wrongStoryboardResponse = await assetsRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      storyboard_id: Number(otherStoryboardRes.lastInsertRowid),
      name: '错误镜头参考',
      local_path: 'static/uploads/ref.png',
    }),
  })
  assert.equal(wrongStoryboardResponse.status, 400)

  const assetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '本项目参考',
    type: 'image',
    category: 'custom_reference',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const patchResponse = await customReferencesRoute.request(`/${Number(assetRes.lastInsertRowid)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ episode_id: other.episodeId }),
  })
  assert.equal(patchResponse.status, 400)
})

test('old assets route retires ordinary formal custom reference writes but keeps explicit legacy compatibility', async () => {
  const { dramaId, episodeId, ts } = seedDrama()

  const ordinaryCreate = await assetsRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '普通旧入口参考',
      local_path: 'static/uploads/ordinary-old-route.png',
    }),
  })
  assert.equal(ordinaryCreate.status, 410)
  assert.match((await ordinaryCreate.json() as any).message, /\/custom-references/)
  assert.equal(db.select().from(schema.assets).all().length, 0)

  const createResponse = await assetsRoute.request('/', {
    method: 'POST',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '兼容旧入口参考',
      local_path: 'static/uploads/legacy-compatible.png',
    }),
  })
  assert.equal(createResponse.status, 201)
  const assetId = Number((await createResponse.json() as any).data.id)

  const operations = [
    assetsRoute.request(`/${assetId}`, {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ description: '普通旧入口不应更新' }),
    }),
    assetsRoute.request(`/${assetId}/generate-image`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ prompt: '普通旧入口不应生成' }),
    }),
    assetsRoute.request(`/${assetId}/apply-generation`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ image_generation_id: 999 }),
    }),
    assetsRoute.request(`/${assetId}/save-as-production-asset`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ target_kind: 'prop', name: '普通旧入口不应转正' }),
    }),
    assetsRoute.request(`/${assetId}`, { method: 'DELETE' }),
  ]
  for (const responsePromise of operations) {
    const response = await responsePromise
    assert.equal(response.status, 410)
    assert.match((await response.json() as any).message, /\/custom-references/)
  }

  const imageGenerationId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    episodeId,
    imageType: 'custom_reference',
    frameType: `custom_reference_asset:${assetId}`,
    prompt: '兼容旧入口历史图',
    status: 'completed',
    localPath: 'static/images/legacy-compatible-v2.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const updateResponse = await assetsRoute.request(`/${assetId}`, {
    method: 'PATCH',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({ description: '显式兼容更新' }),
  })
  assert.equal(updateResponse.status, 200)

  const applyResponse = await assetsRoute.request(`/${assetId}/apply-generation`, {
    method: 'POST',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({ image_generation_id: imageGenerationId }),
  })
  assert.equal(applyResponse.status, 200)
  const [updatedAsset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(updatedAsset.description, '显式兼容更新')
  assert.equal(updatedAsset.localPath, 'static/images/legacy-compatible-v2.png')

  const deleteResponse = await assetsRoute.request(`/${assetId}`, {
    method: 'DELETE',
    headers: LEGACY_ASSETS_WRITE_ONLY_HEADERS,
  })
  assert.equal(deleteResponse.status, 200)
  const [archivedAsset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.ok(archivedAsset.deletedAt)
})

test('old assets route rejects legacy formal custom reference write markers outside tests', async () => {
  const previousNodeEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'development'
  try {
    const { dramaId, episodeId, ts } = seedDrama()
    const createResponse = await assetsRoute.request('/', {
      method: 'POST',
      headers: LEGACY_ASSETS_WRITE_HEADERS,
      body: JSON.stringify({
        drama_id: dramaId,
        episode_id: episodeId,
        name: '非测试环境旧入口参考',
        local_path: 'static/uploads/development-old-route.png',
      }),
    })

    assert.equal(createResponse.status, 410)
    assert.match((await createResponse.json() as any).message, /\/custom-references/)
    assert.equal(db.select().from(schema.assets).all().length, 0)

    const assetId = Number(db.insert(schema.assets).values({
      dramaId,
      episodeId,
      name: '非测试环境旧入口已有参考',
      type: 'image',
      category: 'custom_reference',
      localPath: 'static/uploads/development-existing.png',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid)
    const imageGenerationId = Number(db.insert(schema.imageGenerations).values({
      dramaId,
      episodeId,
      imageType: 'custom_reference',
      frameType: `custom_reference_asset:${assetId}`,
      prompt: '非测试环境旧入口历史图',
      status: 'completed',
      localPath: 'static/images/development-existing-v2.png',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid)

    const retiredOperations = [
      assetsRoute.request(`/${assetId}`, {
        method: 'PATCH',
        headers: LEGACY_ASSETS_WRITE_HEADERS,
        body: JSON.stringify({ description: '非测试环境不应更新' }),
      }),
      assetsRoute.request(`/${assetId}/generate-image`, {
        method: 'POST',
        headers: LEGACY_ASSETS_WRITE_HEADERS,
        body: JSON.stringify({ prompt: '非测试环境不应生成' }),
      }),
      assetsRoute.request(`/${assetId}/apply-generation`, {
        method: 'POST',
        headers: LEGACY_ASSETS_WRITE_HEADERS,
        body: JSON.stringify({ image_generation_id: imageGenerationId }),
      }),
      assetsRoute.request(`/${assetId}/save-as-production-asset`, {
        method: 'POST',
        headers: LEGACY_ASSETS_WRITE_HEADERS,
        body: JSON.stringify({ target_kind: 'prop', name: '非测试环境不应转正' }),
      }),
      assetsRoute.request(`/${assetId}`, {
        method: 'DELETE',
        headers: LEGACY_ASSETS_WRITE_ONLY_HEADERS,
      }),
    ]
    for (const responsePromise of retiredOperations) {
      const response = await responsePromise
      assert.equal(response.status, 410)
      assert.match((await response.json() as any).message, /\/custom-references/)
    }

    const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
    assert.equal(asset.description, null)
    assert.equal(asset.localPath, 'static/uploads/development-existing.png')
    assert.equal(asset.deletedAt, null)
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
  }
})

test('old assets create route rejects prompt-scoped temporary custom references', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '本集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const versionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const segmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: versionId,
    segmentNumber: 1,
    title: '片段一',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const repairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: versionId,
    title: '补救镜头',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const cases = [
    { storyboard_id: storyboardId, name: '镜头一次性参考' },
    { segment_id: segmentId, name: '片段一次性参考' },
    { custom_repair_shot_id: repairShotId, name: '补救一次性参考' },
  ]

  for (const body of cases) {
    const response = await assetsRoute.request('/', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        drama_id: dramaId,
        episode_id: episodeId,
        category: 'custom_reference',
        type: 'image',
        local_path: 'static/refs/prompt-only.png',
        ...body,
      }),
    })
    assert.equal(response.status, 400)
    assert.match((await response.json() as any).message, /prompt-references/)
  }

  assert.equal(db.select().from(schema.assets)
    .where(eq(schema.assets.category, 'custom_reference')).all().length, 0)
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)
})

test('custom reference generate and apply reject the wrong episode or storyboard scope', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const episode2Id = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '本集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const assetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '镜头专属参考',
    type: 'image',
    category: 'custom_reference',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const imageGenerationId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    prompt: '镜头专属参考图',
    status: 'completed',
    localPath: 'static/images/storyboard-ref.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const wrongGenerate = await assetsRoute.request(`/${assetId}/generate-image`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      episode_id: episode2Id,
      storyboard_id: storyboardId,
      prompt: '不应开始生成',
    }),
  })
  assert.equal(wrongGenerate.status, 400)
  assert.match((await wrongGenerate.json() as any).message, /scope|episode|Storyboard/i)

  const wrongApply = await assetsRoute.request(`/${assetId}/apply-generation`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      episode_id: episode2Id,
      storyboard_id: storyboardId,
      image_generation_id: imageGenerationId,
    }),
  })
  assert.equal(wrongApply.status, 400)
  assert.match((await wrongApply.json() as any).message, /scope|episode|Storyboard/i)

  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(asset.imageGenId, null)
})

test('custom reference routes reject deleted projects before writes', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const assetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '删除后参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/uploads/ref.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetId = Number(assetRes.lastInsertRowid)
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    frameType: `custom_reference_asset:${assetId}`,
    prompt: '删除后不应回选',
    status: 'completed',
    imageUrl: 'https://example.com/ref.png',
    localPath: 'static/images/ref.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const listResponse = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episodeId}&category=custom_reference`)
  assert.equal(listResponse.status, 400)

  const createResponse = await assetsRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '不应创建',
      local_path: 'static/uploads/new.png',
    }),
  })
  assert.equal(createResponse.status, 400)

  const patchResponse = await assetsRoute.request(`/${assetId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ description: '不应修改' }),
  })
  assert.equal(patchResponse.status, 400)

  const generateResponse = await assetsRoute.request(`/${assetId}/generate-image`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ prompt: '不应生成' }),
  })
  assert.equal(generateResponse.status, 400)

  const applyResponse = await assetsRoute.request(`/${assetId}/apply-generation`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ image_generation_id: Number(imageRes.lastInsertRowid) }),
  })
  assert.equal(applyResponse.status, 400)

  const deleteResponse = await assetsRoute.request(`/${assetId}`, {
    method: 'DELETE',
  })
  assert.equal(deleteResponse.status, 400)

  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(asset.description, null)
  assert.equal(asset.deletedAt, null)
  assert.equal(db.select().from(schema.assets).where(eq(schema.assets.dramaId, dramaId)).all().length, 1)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 1)
})

test('blank custom reference names are auto-suffixed instead of creating duplicate @ names', async () => {
  const { dramaId, episodeId } = seedDrama()

  for (let index = 0; index < 2; index += 1) {
    const response = await customReferencesRoute.request('/', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        drama_id: dramaId,
        episode_id: episodeId,
        category: 'custom_reference',
        type: 'image',
      }),
    })
    assert.equal(response.status, 201)
  }

  const rows = db.select().from(schema.assets)
    .where(eq(schema.assets.dramaId, dramaId)).all()
    .sort((a, b) => a.id - b.id)
  assert.deepEqual(rows.map(item => item.name), ['自定义参考', '自定义参考 2'])
})

test('custom reference names cannot collide with project @ reference names', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.insert(schema.characters).values({
    dramaId,
    name: '哈桑',
    imageUrl: 'static/characters/hasan.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      category: 'custom_reference',
      type: 'image',
      name: '哈桑',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /引用名「哈桑」已被角色占用/)
})

test('custom reference rename rejects duplicate @ reference names', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '夜市',
    time: '夜',
    prompt: '热闹夜市',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '灯牌参考',
    type: 'image',
    category: 'custom_reference',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetId = Number(assetRes.lastInsertRowid)

  const response = await assetsRoute.request(`/${assetId}`, {
    method: 'PATCH',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({ name: '夜市' }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /引用名「夜市」已被场景占用/)
})

test('old assets route retires non custom-reference lightweight writes but keeps test compatibility', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const assetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '导出成片',
    type: 'video',
    category: 'production_artifact',
    localPath: 'static/exports/old.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const ordinaryUpdate = await assetsRoute.request(`/${assetId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      name: '普通旧入口不应更新',
      local_path: 'static/exports/final.mp4',
    }),
  })
  assert.equal(ordinaryUpdate.status, 410)
  assert.match((await ordinaryUpdate.json() as any).message, /dedicated reference, production asset, or governance APIs/)

  const response = await assetsRoute.request(`/${assetId}`, {
    method: 'PATCH',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({
      name: '最终成片',
      local_path: 'static/exports/final.mp4',
    }),
  })

  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.equal(body.data.category, 'production_artifact')
  assert.equal(body.data.name, '最终成片')
  assert.equal(body.data.local_path, 'static/exports/final.mp4')
  assert.equal(db.select().from(schema.assetIdentities).all().length, 0)
})

test('old assets route retires non custom-reference create, delete and image maintenance outside test compatibility', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const createResponse = await assetsRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '旧轻量产物',
      type: 'video',
      category: 'production_artifact',
      local_path: 'static/exports/new.mp4',
    }),
  })
  assert.equal(createResponse.status, 410)
  assert.match((await createResponse.json() as any).message, /dedicated reference, production asset, or governance APIs/)

  const assetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '旧轻量资产',
    type: 'image',
    category: 'production_artifact',
    localPath: 'static/exports/old.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const generationId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    episodeId,
    imageType: 'production_artifact',
    frameType: `production_artifact_asset:${assetId}`,
    prompt: '旧轻量资产历史图',
    status: 'completed',
    localPath: 'static/exports/generated.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const operations = [
    assetsRoute.request(`/${assetId}`, { method: 'DELETE' }),
    assetsRoute.request(`/${assetId}/generate-image`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ prompt: '普通旧入口不应生成' }),
    }),
    assetsRoute.request(`/${assetId}/apply-generation`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ image_generation_id: generationId }),
    }),
    assetsRoute.request(`/${assetId}/save-as-production-asset`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ target_kind: 'prop', name: '普通旧入口不应转正' }),
    }),
  ]
  for (const responsePromise of operations) {
    const response = await responsePromise
    assert.equal(response.status, 410)
    assert.match((await response.json() as any).message, /dedicated reference, production asset, or governance APIs/)
  }

  const compatibleCreate = await assetsRoute.request('/', {
    method: 'POST',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '兼容旧轻量产物',
      type: 'video',
      category: 'production_artifact',
      local_path: 'static/exports/legacy.mp4',
    }),
  })
  assert.equal(compatibleCreate.status, 201)
  const compatibleId = Number((await compatibleCreate.json() as any).data.id)

  const compatibleApply = await assetsRoute.request(`/${compatibleId}/apply-generation`, {
    method: 'POST',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({ image_generation_id: generationId }),
  })
  assert.equal(compatibleApply.status, 200)

  const compatibleDelete = await assetsRoute.request(`/${compatibleId}`, {
    method: 'DELETE',
    headers: LEGACY_ASSETS_WRITE_ONLY_HEADERS,
  })
  assert.equal(compatibleDelete.status, 200)
})

test('custom reference updates and archives use asset library as the write source', async () => {
  const { dramaId, episodeId } = seedDrama()
  const createResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '窗边反光',
      description: '旧描述',
      local_path: 'static/refs/window-v1.png',
    }),
  })
  assert.equal(createResponse.status, 201)
  const created = (await createResponse.json() as any).data

  const updateResponse = await customReferencesRoute.request(`/${created.id}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      name: '窗边雨痕',
      description: '玻璃上的雨痕和霓虹反光',
      local_path: 'static/refs/window-v2.png',
      is_global: true,
    }),
  })
  assert.equal(updateResponse.status, 200)
  const updated = (await updateResponse.json() as any).data
  assert.equal(updated.name, '窗边雨痕')
  assert.equal(updated.local_path, 'static/refs/window-v2.png')
  assert.equal(updated.episode_id, null)

  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.referenceName, '窗边雨痕')
  assert.equal(identity.scope, 'global')
  assert.equal(identity.description, '玻璃上的雨痕和霓虹反光')
  const aliases = JSON.parse(identity.metadataJson || '{}').aliases || []
  assert.deepEqual(aliases, ['窗边反光'])

  const version = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identity.id)).all()
    .find(item => item.isCurrent)
  assert.ok(version)
  assert.equal(version.localPath, 'static/refs/window-v2.png')

  const deleteResponse = await customReferencesRoute.request(`/${created.id}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 200)
  const [archivedIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identity.id)).all()
  assert.equal(archivedIdentity.status, 'archived')
  assert.ok(archivedIdentity.deletedAt)
  const [legacyAsset] = db.select().from(schema.assets).where(eq(schema.assets.id, created.id)).all()
  assert.ok(legacyAsset.deletedAt)

  const recreateResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, name: '窗边雨痕' }),
  })
  assert.equal(recreateResponse.status, 400)
})

test('custom references can select a completed image generation without deleting history', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    prompt: '雨夜反光路面',
    label: '雨夜版',
    status: 'completed',
    localPath: 'static/images/rain.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const imageGenerationId = Number(imageRes.lastInsertRowid)
  const createResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '雨夜路面',
    }),
  })
  assert.equal(createResponse.status, 201)
  const assetId = (await createResponse.json() as any).data.id

  const response = await customReferencesRoute.request(`/${assetId}/apply-generation`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ image_generation_id: imageGenerationId }),
  })

  assert.equal(response.status, 200)
  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(asset.imageGenId, imageGenerationId)
  assert.equal(asset.localPath, 'static/images/rain.jpg')
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const versions = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identity.id)).all()
  assert.equal(versions.filter(item => item.isCurrent).length, 1)
  assert.equal(versions.find(item => item.isCurrent)?.imageGenerationId, imageGenerationId)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 1)
})

test('canonical custom reference creation rolls back when legacy projection fails', async () => {
  const { dramaId, episodeId } = seedDrama()
  db.run(sql.raw('ALTER TABLE assets RENAME TO assets_broken'))
  try {
    const response = await assetsRoute.request('/', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        drama_id: dramaId,
        episode_id: episodeId,
        name: '坏投影参考图',
      }),
    })
    assert.equal(response.status, 400)
    assert.equal(db.select().from(schema.assetIdentities).all().length, 0)
  } finally {
    db.run(sql.raw('ALTER TABLE assets_broken RENAME TO assets'))
  }
})

test('custom reference image generation target guard rejects deleted reference assets', () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const assetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '会被删除的参考',
    type: 'image',
    category: 'custom_reference',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetId = Number(assetRes.lastInsertRowid)
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    frameType: `custom_reference_asset:${assetId}`,
    prompt: '迟到参考图',
    status: 'completed',
    localPath: 'static/images/late-custom-reference.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.assets)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.assets.id, assetId))
    .run()

  const [generation] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, Number(imageRes.lastInsertRowid))).all()

  assert.match(getImageGenerationTargetError(generation), /生成任务目标已失效/)
  assert.throws(
    () => applyImageGenerationToTarget(Number(imageRes.lastInsertRowid)),
    /生成结果目标资产已删除/,
  )
})

test('custom references reject image generations from another drama', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const other = seedDrama()
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId: other.dramaId,
    imageType: 'custom_reference',
    prompt: '其他项目的参考图',
    status: 'completed',
    localPath: 'static/images/other.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const imageGenerationId = Number(imageRes.lastInsertRowid)
  const assetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '本项目参考',
    type: 'image',
    category: 'custom_reference',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetId = Number(assetRes.lastInsertRowid)

  const response = await customReferencesRoute.request(`/${assetId}/apply-generation`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ image_generation_id: imageGenerationId }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /does not belong/)
  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(asset.imageGenId, null)
  assert.equal(asset.localPath, null)
})

test('asset list filters by drama, episode and category in the query', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const other = seedDrama()

  db.insert(schema.assets).values({
    dramaId,
    episodeId: null,
    name: '项目通用参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/global.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '本集参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/episode.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '其他类别',
    type: 'image',
    category: 'production_artifact',
    localPath: 'static/refs/other-category.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId: other.dramaId,
    episodeId: other.episodeId,
    name: '其他项目参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/other-drama.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '已删除参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/deleted.png',
    createdAt: ts,
    updatedAt: ts,
    deletedAt: ts,
  }).run()

  const response = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episodeId}&category=custom_reference`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.deepEqual(
    body.data.map((item: any) => item.name).sort(),
    ['本集参考', '项目通用参考'],
  )
})

test('prompt-scoped references stay out of project-wide reusable custom reference lists and asset library projection', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const episode2Id = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId: episode2Id,
    storyboardNumber: 1,
    title: '第二集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.assets).values({
    dramaId,
    episodeId: null,
    name: '项目通用参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/global.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId: episode2Id,
    storyboardId,
    name: '第二集一次性参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/e2-shot.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const projectResponse = await assetsRoute.request(`/?drama_id=${dramaId}&category=custom_reference`)
  assert.equal(projectResponse.status, 200)
  const projectBody = await projectResponse.json() as any
  assert.deepEqual(projectBody.data.map((item: any) => item.name), ['项目通用参考'])

  const episodeResponse = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episode2Id}&category=custom_reference`)
  assert.equal(episodeResponse.status, 200)
  const episodeBody = await episodeResponse.json() as any
  assert.deepEqual(
    episodeBody.data.map((item: any) => item.name).sort(),
    ['项目通用参考'],
  )

  const storyboardResponse = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episode2Id}&storyboard_id=${storyboardId}&category=custom_reference`)
  assert.equal(storyboardResponse.status, 200)
  const storyboardBody = await storyboardResponse.json() as any
  assert.deepEqual(storyboardBody.data, [])

  const untypedStoryboardResponse = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episode2Id}&storyboard_id=${storyboardId}`)
  assert.equal(untypedStoryboardResponse.status, 200)
  const untypedStoryboardBody = await untypedStoryboardResponse.json() as any
  assert.deepEqual(untypedStoryboardBody.data, [])

  const projection = projectAssetLibrary({ dramaId })
  assert.deepEqual(
    projection.identities.filter(item => item.kind === 'custom_reference').map(item => item.canonical_name),
    ['项目通用参考'],
  )
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)
  assert.deepEqual(buildReferenceAssetsByPrompt(dramaId, '@第二集一次性参考').assets, [])
  assert.deepEqual(
    listReferenceEntriesForStoryboard(storyboardId)
      .filter(item => item.kind === 'custom_reference')
      .map(item => item.refName)
      .sort(),
    ['项目通用参考'],
  )
})

test('custom repair prompt references stay prompt-scoped and out of reusable custom reference lists', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const versionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const repairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: versionId,
    title: '自定义补救镜头',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const rejectedCreateResponse = await assetsRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      custom_repair_shot_id: repairShotId,
      category: 'custom_reference',
      type: 'image',
      name: '补救一次性参考',
      local_path: 'static/refs/repair-only.png',
    }),
  })
  assert.equal(rejectedCreateResponse.status, 400)
  assert.match((await rejectedCreateResponse.json() as any).message, /prompt-references/)

  const assetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardNum: repairShotId,
    name: '补救一次性参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/repair-only.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const [row] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(row.storyboardNum, repairShotId)
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)

  const repairScopedResponse = await assetsRoute.request(`/?drama_id=${dramaId}&custom_repair_shot_id=${repairShotId}&category=custom_reference`)
  assert.equal(repairScopedResponse.status, 200)
  const repairScopedBody = await repairScopedResponse.json() as any
  assert.deepEqual(repairScopedBody.data, [])

  const reusableResponse = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episodeId}&category=custom_reference`)
  assert.equal(reusableResponse.status, 200)
  const reusableBody = await reusableResponse.json() as any
  assert.deepEqual(reusableBody.data, [])

  const projection = projectAssetLibrary({ dramaId })
  assert.deepEqual(
    projection.identities.filter(item => item.kind === 'custom_reference').map(item => item.canonical_name),
    [],
  )
  assert.deepEqual(buildReferenceAssetsByPrompt(dramaId, '@补救一次性参考').assets, [])

  const formalResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      category: 'custom_reference',
      type: 'image',
      name: '补救一次性参考',
      local_path: 'static/refs/reusable.png',
    }),
  })
  assert.equal(formalResponse.status, 201)
  const formalBody = await formalResponse.json() as any
  assert.equal(formalBody.data.name, '补救一次性参考')
  assert.equal(formalBody.data.custom_repair_shot_id, undefined)
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 1)

  assert.throws(
    () => setCurrentCustomReferenceVersionFromGeneration({
      assetId,
      generationId: 999,
      imagePath: 'static/refs/repair-promote-blocked.png',
    }),
    /temporary/,
  )
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 1)
})

test('legacy prompt-scoped custom references reject old asset maintenance operations', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '旧壳镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const generationId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    frameType: 'custom_reference_asset:1',
    prompt: '旧壳历史图',
    status: 'completed',
    localPath: 'static/images/legacy-history.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const assetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '旧壳镜头参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/legacy-shot.png',
    imageGenId: generationId,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.update(schema.imageGenerations)
    .set({ frameType: `custom_reference_asset:${assetId}` })
    .where(eq(schema.imageGenerations.id, generationId))
    .run()

  const rejectCases = [
    assetsRoute.request(`/${assetId}`, {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: '不应改名' }),
    }),
    assetsRoute.request(`/${assetId}/generate-image`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ prompt: '不应生成' }),
    }),
    assetsRoute.request(`/${assetId}/apply-generation`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ image_generation_id: generationId }),
    }),
    assetsRoute.request(`/${assetId}/save-as-production-asset`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ target_kind: 'prop', name: '不应转正' }),
    }),
    assetsRoute.request(`/${assetId}`, { method: 'DELETE' }),
  ]
  for (const responsePromise of rejectCases) {
    const response = await responsePromise
    assert.equal(response.status, 400)
    assert.match((await response.json() as any).message, /prompt-scoped custom references are read-only/)
  }

  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(asset.name, '旧壳镜头参考')
  assert.equal(asset.localPath, 'static/refs/legacy-shot.png')
  assert.equal(asset.deletedAt, null)
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)
})

test('legacy prompt-scoped custom references cannot bypass retirement through direct promotion service calls', () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '旧壳直调镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const assetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '旧壳直调参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/direct-service-legacy.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  assert.throws(
    () => promoteCustomReferenceToProductionAsset({
      assetId,
      kind: 'prop',
      name: '不应转正',
      episodeId,
    }),
    /prompt-scoped custom references are read-only/,
  )
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)
  assert.equal(db.select().from(schema.props).all().length, 0)
})

test('completed legacy prompt-scoped custom reference generation is retained without writing back old assets', () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const versionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const repairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: versionId,
    title: '补救镜头',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const imageGenerationId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    frameType: 'custom_reference_asset:1',
    prompt: '补救镜头临时参考生成',
    status: 'completed',
    localPath: 'static/images/repair-ref.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const assetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardNum: repairShotId,
    name: '补救生成参考',
    type: 'image',
    category: 'custom_reference',
    imageGenId: imageGenerationId,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  assert.throws(
    () => applyImageGenerationToTarget(imageGenerationId),
    /旧临时参考已退场/,
  )

  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.equal(asset.storyboardNum, repairShotId)
  assert.equal(asset.localPath, null)
  assert.equal(asset.imageGenId, imageGenerationId)
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)
})

test('prompt references can be explicitly saved as character, scene, or prop production assets', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const propEpisodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const characterStoryboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '当前镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const characterRefId = Number(db.insert(schema.promptReferences).values({
    dramaId,
    episodeId,
    storyboardId: characterStoryboardId,
    name: '少年阿明定妆',
    description: '少年阿明，校服，短发',
    type: 'image',
    localPath: 'static/refs/aming-young.png',
    imageGenId: 88,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const propAssetId = Number(db.insert(schema.assets).values({
    dramaId,
    episodeId: propEpisodeId,
    name: '青铜罗盘参考',
    description: '青铜罗盘，表面有划痕',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/bronze-compass.png',
    imageGenId: 89,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const response = await promptReferencesRoute.request(`/${characterRefId}/save-as-production-asset`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      target_kind: 'character',
      episode_id: episodeId,
      name: '少年阿明',
    }),
  })
  assert.equal(response.status, 201)
  const body = await response.json() as any
  assert.equal(body.data.name, '少年阿明')
  assert.equal(body.data.is_custom, true)
  assert.equal(body.data.local_path, 'static/refs/aming-young.png')
  assert.equal(body.data.selected_image_gen_id, 88)

  const [link] = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.characterId, body.data.id)).all()
  assert.equal(link.episodeId, episodeId)

  const [sourceReference] = db.select().from(schema.promptReferences).where(eq(schema.promptReferences.id, characterRefId)).all()
  assert.equal(sourceReference.deletedAt, null)

  const propResponse = await assetsRoute.request(`/${propAssetId}/save-as-production-asset`, {
    method: 'POST',
    headers: LEGACY_ASSETS_WRITE_HEADERS,
    body: JSON.stringify({
      target_kind: 'prop',
      episode_id: propEpisodeId,
      name: '青铜罗盘',
    }),
  })
  assert.equal(propResponse.status, 201)
  const propBody = await propResponse.json() as any
  assert.equal(propBody.data.name, '青铜罗盘')
  assert.equal(propBody.data.is_custom, true)
  assert.equal(propBody.data.local_path, 'static/refs/bronze-compass.png')
  assert.equal(propBody.data.selected_image_gen_id, 89)

  const [propLink] = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.propId, propBody.data.id)).all()
  assert.equal(propLink.episodeId, propEpisodeId)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .filter(item => item.kind === 'prop' && item.referenceName === '青铜罗盘')
  assert.ok(identity)
  const [legacyLink] = db.select().from(schema.assetLegacyLinks)
    .where(eq(schema.assetLegacyLinks.assetIdentityId, identity.id)).all()
  assert.equal(legacyLink.legacyKind, 'prop')
  assert.equal(legacyLink.legacyId, propBody.data.id)
  assert.equal(legacyLink.isPrimary, true)
  const [occurrence] = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrence.episodeId, propEpisodeId)
  assert.equal(occurrence.storyboardId, null)
})

test('custom reference list returns canonical current references after merge', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '血迹袖口',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/sleeve-old.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '血迹袖口-定版',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/sleeve-final.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)

  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find((item) => item.kind === 'custom_reference' && item.canonicalName === '血迹袖口')
  const targetIdentity = identities.find((item) => item.kind === 'custom_reference' && item.canonicalName === '血迹袖口-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResponse = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResponse.status, 200)

  const response = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episodeId}&category=custom_reference`)
  assert.equal(response.status, 200)
  const body = await response.json() as any

  assert.deepEqual(body.data.map((item: any) => item.name), ['血迹袖口-定版'])
  assert.equal(body.data[0].local_path, 'static/refs/sleeve-final.png')
})

test('custom reference image history is grouped under canonical target after merge', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '血迹袖口',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/sleeve-old.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '血迹袖口-定版',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/sleeve-final.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceId = Number(sourceRes.lastInsertRowid)
  const targetId = Number(targetRes.lastInsertRowid)

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)

  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find((item) => item.kind === 'custom_reference' && item.canonicalName === '血迹袖口')
  const targetIdentity = identities.find((item) => item.kind === 'custom_reference' && item.canonicalName === '血迹袖口-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResponse = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResponse.status, 200)

  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    frameType: `custom_reference_asset:${sourceId}`,
    prompt: '旧袖口版本',
    status: 'completed',
    localPath: 'static/refs/sleeve-history.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const imageGenerationId = Number(imageRes.lastInsertRowid)
  db.update(schema.assets)
    .set({ imageGenId: imageGenerationId, updatedAt: ts })
    .where(eq(schema.assets.id, sourceId))
    .run()

  const listResponse = await imagesRoute.request(`/?drama_id=${dramaId}`)
  assert.equal(listResponse.status, 200)
  const listBody = await listResponse.json() as any
  const historyRow = listBody.data.find((item: any) => item.id === imageGenerationId)
  assert.equal(historyRow.frameType, `custom_reference_asset:${targetId}`)

  const applied = applyImageGenerationToTarget(imageGenerationId)
  assert.deepEqual(applied, {
    target: 'custom_reference',
    target_id: targetId,
    image_url: 'static/refs/sleeve-history.png',
  })
  const [sourceAsset] = db.select().from(schema.assets).where(eq(schema.assets.id, sourceId)).all()
  const [targetAsset] = db.select().from(schema.assets).where(eq(schema.assets.id, targetId)).all()
  assert.equal(sourceAsset.localPath, 'static/refs/sleeve-old.png')
  assert.equal(targetAsset.localPath, 'static/refs/sleeve-history.png')
  assert.equal(targetAsset.imageGenId, imageGenerationId)
})

test('completed custom reference generation updates only the asset pointing at it', () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'custom_reference',
    frameType: 'custom_reference_asset:1',
    prompt: '受伤版手臂绷带参考',
    status: 'completed',
    localPath: 'static/images/bandage.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const imageGenerationId = Number(imageRes.lastInsertRowid)
  const assetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '绷带手臂',
    type: 'image',
    category: 'custom_reference',
    imageGenId: imageGenerationId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetId = Number(assetRes.lastInsertRowid)

  const result = applyImageGenerationToTarget(imageGenerationId)

  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.deepEqual(result, { target: 'custom_reference', target_id: assetId, image_url: 'static/images/bandage.jpg' })
  assert.equal(asset.localPath, 'static/images/bandage.jpg')
  assert.equal(asset.imageGenId, imageGenerationId)
})
