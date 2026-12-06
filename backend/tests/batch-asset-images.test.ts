import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, afterEach, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-batch-asset-images-'))
process.env.DB_PATH = path.join(tempDir, 'batch-asset-images.db')
process.env.STORAGE_PATH = path.join(tempDir, 'static')
process.env.SKILLS_DIR = path.join(tempDir, 'skills')

const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64',
)

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const charactersRoute = (await import('../src/routes/characters.js')).default
const scenesRoute = (await import('../src/routes/scenes.js')).default
const propsRoute = (await import('../src/routes/props.js')).default
const { generateImage, __setImageGenerationHook_FOR_TESTS } = await import('../src/services/image-generation.js')
const { ensureEpisodeStageRuns, markEpisodeStageStatus } = await import('../src/services/pipeline-governance.js')
const { __setRemoteAddressResolverForTests } = await import('../src/utils/storage.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

afterEach(() => {
  __setImageGenerationHook_FOR_TESTS()
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  rmSync(process.env.SKILLS_DIR!, { recursive: true, force: true })
})

function writeSkill(skillId: string, body: string) {
  const dir = path.join(process.env.SKILLS_DIR!, skillId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), body, 'utf-8')
}

async function withMockedImageProvider<T>(
  run: () => Promise<T>,
  options: { onImageDownload?: () => void | Promise<void> } = {},
) {
  const originalFetch = globalThis.fetch
  let generateRequests = 0
  __setRemoteAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }])
  globalThis.fetch = (async (url: string | URL | Request) => {
    const rawUrl = String(url)
    if (rawUrl.includes('/v1/images/generations')) {
      generateRequests += 1
      return new Response(JSON.stringify({
        data: [{ url: 'https://dashscope.aliyuncs.com/asset/generated.png' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (rawUrl === 'https://dashscope.aliyuncs.com/asset/generated.png') {
      await options.onImageDownload?.()
      return new Response(onePixelPng, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(onePixelPng.length),
        },
      })
    }
    return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  try {
    const result = await run()
    return { result, generateRequests }
  } finally {
    globalThis.fetch = originalFetch
    __setRemoteAddressResolverForTests()
  }
}

async function waitForCompletedImages(expectedCount: number, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const completed = db.select().from(schema.imageGenerations).all()
      .filter(row => row.status === 'completed')
    if (completed.length >= expectedCount) return completed
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for ${expectedCount} completed image generations`)
}

async function waitForImageStatus(generationId: number, status: string, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const [row] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, generationId))
      .all()
    if (row?.status === status) return row
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for image generation ${generationId} -> ${status}`)
}

function seedAssetFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '批量素材图测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  const imageConfigRes = db.insert(schema.aiServiceConfigs).values({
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
  }).run()
  const imageConfigId = Number(imageConfigRes.lastInsertRowid)

  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    imageConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const sceneIds = ['雨夜巷口', '地下车库'].map((location) => {
    const res = db.insert(schema.scenes).values({
      dramaId,
      episodeId,
      location,
      time: '夜',
      prompt: `${location}，冷色电影光`,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    const sceneId = Number(res.lastInsertRowid)
    db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
    return sceneId
  })

  const propIds = ['旧怀表', '红色信封'].map((name) => {
    const res = db.insert(schema.props).values({
      dramaId,
      name,
      type: '关键道具',
      description: `${name}特写`,
      prompt: `${name}, cinematic prop photography`,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    const propId = Number(res.lastInsertRowid)
    db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()
    return propId
  })

  return { dramaId, episodeId, imageConfigId, sceneIds, propIds }
}

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

function findIdentity(dramaId: number, kind: string, canonicalName: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.kind === kind && item.canonicalName === canonicalName)
  if (!identity) throw new Error(`Missing ${kind} identity: ${canonicalName}`)
  return identity
}

async function mergeIdentity(dramaId: number, kind: string, sourceName: string, targetName: string) {
  const source = findIdentity(dramaId, kind, sourceName)
  const target = findIdentity(dramaId, kind, targetName)
  const response = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: source.id,
      target_identity_id: target.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(response.status, 200)
}

function seedMergedAssetImageFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '合并资产图片生成测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  const imageConfigRes = db.insert(schema.aiServiceConfigs).values({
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
  }).run()
  const imageConfigId = Number(imageConfigRes.lastInsertRowid)

  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    imageConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const sourceCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    appearance: '黑色风衣',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    appearance: '黑色风衣，银色耳钉',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceCharacterId = Number(sourceCharacterRes.lastInsertRowid)
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceCharacterId, createdAt: ts }).run()

  const sourceSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '雨夜巷口',
    time: '夜',
    prompt: '狭窄巷口，潮湿反光',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '雨夜巷口-定版',
    time: '夜',
    prompt: '狭窄巷口，霓虹冷光，潮湿反光',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceSceneId = Number(sourceSceneRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: sourceSceneId, createdAt: ts }).run()

  const sourcePropRes = db.insert(schema.props).values({
    dramaId,
    name: '旧怀表',
    type: '关键道具',
    prompt: '旧怀表特写',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetPropRes = db.insert(schema.props).values({
    dramaId,
    name: '旧怀表-定版',
    type: '关键道具',
    prompt: '磨损旧怀表特写',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourcePropId = Number(sourcePropRes.lastInsertRowid)
  const targetPropId = Number(targetPropRes.lastInsertRowid)
  db.insert(schema.episodeProps).values({ episodeId, propId: sourcePropId, createdAt: ts }).run()

  return {
    dramaId,
    episodeId,
    imageConfigId,
    sourceCharacterId,
    targetCharacterId,
    sourceSceneId,
    targetSceneId,
    sourcePropId,
    targetPropId,
  }
}

test('scene and prop batch image routes enqueue one provider task per asset', async () => {
  const fixture = seedAssetFixture()

  const { generateRequests } = await withMockedImageProvider(async () => {
    const sceneResp = await scenesRoute.request('/batch-generate-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scene_ids: fixture.sceneIds,
        episode_id: fixture.episodeId,
        size: '1024x1024',
        config_id: fixture.imageConfigId,
      }),
    })
    const scenePayload = await sceneResp.json() as any

    assert.equal(sceneResp.status, 200)
    assert.equal(scenePayload.data.count, 2)
    assert.equal(scenePayload.data.ids.length, 2)

    const propResp = await propsRoute.request('/batch-generate-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prop_ids: fixture.propIds,
        episode_id: fixture.episodeId,
        size: '1024x1024',
        config_id: fixture.imageConfigId,
      }),
    })
    const propPayload = await propResp.json() as any

    assert.equal(propResp.status, 200)
    assert.equal(propPayload.data.count, 2)
    assert.equal(propPayload.data.ids.length, 2)

    await waitForCompletedImages(4)
  })

  assert.equal(generateRequests, 4)
  const sceneRows = db.select().from(schema.imageGenerations).all()
    .filter(row => fixture.sceneIds.includes(Number(row.sceneId)))
  const propRows = db.select().from(schema.imageGenerations).all()
    .filter(row => fixture.propIds.includes(Number(row.propId)))
  assert.equal(sceneRows.length, 2)
  assert.equal(propRows.length, 2)

  for (const sceneId of fixture.sceneIds) {
    const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
    const [generation] = sceneRows.filter(row => Number(row.sceneId) === sceneId)
    assert.equal(scene.status, 'completed')
    assert.match(scene.imageUrl || '', /^static\/images\//)
    assert.equal(scene.selectedImageGenId, generation.id)
  }
  for (const propId of fixture.propIds) {
    const [prop] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
    const [generation] = propRows.filter(row => Number(row.propId) === propId)
    assert.match(prop.imageUrl || '', /^static\/images\//)
    assert.equal(prop.selectedImageGenId, generation.id)
    assert.match(generation.prompt || '', /道具：/)
    assert.doesNotMatch(generation.prompt || '', /角色：|角色立绘/)
  }
})

test('asset image routes read production Skill rules and store prompt source evidence', async () => {
  writeSkill('character_image', `---
name: character image route rule
---

ROUTEA_CHARACTER_IMAGE_ROUTE_RULE`)
  writeSkill('scene_image', `---
name: scene image route rule
---

ROUTEA_SCENE_IMAGE_ROUTE_RULE`)
  writeSkill('prop_image', `---
name: prop image route rule
---

ROUTEA_PROP_IMAGE_ROUTE_RULE`)
  const fixture = seedMergedAssetImageFixture()

  await withMockedImageProvider(async () => {
    const characterResp = await charactersRoute.request(`/${fixture.sourceCharacterId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: fixture.episodeId,
        config_id: fixture.imageConfigId,
        prompt: '用户补充：保持银色耳钉',
      }),
    })
    assert.equal(characterResp.status, 200)

    const sceneResp = await scenesRoute.request(`/${fixture.sourceSceneId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: fixture.episodeId,
        config_id: fixture.imageConfigId,
      }),
    })
    assert.equal(sceneResp.status, 200)

    const propResp = await propsRoute.request(`/${fixture.sourcePropId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: fixture.episodeId,
        config_id: fixture.imageConfigId,
      }),
    })
    assert.equal(propResp.status, 200)

    await waitForCompletedImages(3)
  })

  const generations = db.select().from(schema.imageGenerations).all()
  const characterGeneration = generations.find(row => row.characterId === fixture.sourceCharacterId)
  const sceneGeneration = generations.find(row => row.sceneId === fixture.sourceSceneId)
  const propGeneration = generations.find(row => row.propId === fixture.sourcePropId)
  assert.ok(characterGeneration)
  assert.ok(sceneGeneration)
  assert.ok(propGeneration)
  assert.equal(characterGeneration.targetType, 'character')
  assert.equal(sceneGeneration.targetType, 'scene')
  assert.equal(propGeneration.targetType, 'prop')
  assert.match(characterGeneration.prompt || '', /ROUTEA_CHARACTER_IMAGE_ROUTE_RULE/)
  assert.match(characterGeneration.prompt || '', /用户补充：保持银色耳钉/)
  assert.match(sceneGeneration.prompt || '', /ROUTEA_SCENE_IMAGE_ROUTE_RULE/)
  assert.match(propGeneration.prompt || '', /ROUTEA_PROP_IMAGE_ROUTE_RULE/)

  const characterEvidence = JSON.parse(characterGeneration.promptSourceEvidence || '{}')
  const sceneEvidence = JSON.parse(sceneGeneration.promptSourceEvidence || '{}')
  const propEvidence = JSON.parse(propGeneration.promptSourceEvidence || '{}')
  assert.equal(characterEvidence.production_action, 'character_image')
  assert.equal(sceneEvidence.production_action, 'scene_image')
  assert.equal(propEvidence.production_action, 'prop_image')
  assert.equal(characterEvidence.sources.user_override.included, true)
  assert.equal(characterEvidence.final_prompt_saved, true)
  assert.equal(characterEvidence.final_prompt_field, 'prompt')
})

test('asset image generation stays inside the current episode drama', async () => {
  const source = seedMergedAssetImageFixture()
  const other = seedAssetFixture()

  const characterResp = await charactersRoute.request(`/${source.sourceCharacterId}/generate-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: other.episodeId, config_id: other.imageConfigId }),
  })
  assert.equal(characterResp.status, 400)
  assert.match((await characterResp.json() as any).message, /episode drama/)

  const sceneResp = await scenesRoute.request(`/${source.sourceSceneId}/generate-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: other.episodeId, config_id: other.imageConfigId }),
  })
  assert.equal(sceneResp.status, 400)
  assert.match((await sceneResp.json() as any).message, /episode drama/)

  const propResp = await propsRoute.request(`/${source.sourcePropId}/generate-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: other.episodeId, config_id: other.imageConfigId }),
  })
  assert.equal(propResp.status, 400)
  assert.match((await propResp.json() as any).message, /episode drama/)

  const characterBatchResp = await charactersRoute.request('/batch-generate-images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ character_ids: [source.sourceCharacterId], episode_id: other.episodeId, config_id: other.imageConfigId }),
  })
  assert.equal(characterBatchResp.status, 200)
  assert.equal((await characterBatchResp.json() as any).data.count, 0)

  const sceneBatchResp = await scenesRoute.request('/batch-generate-images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scene_ids: [source.sourceSceneId], episode_id: other.episodeId, config_id: other.imageConfigId }),
  })
  assert.equal(sceneBatchResp.status, 200)
  assert.equal((await sceneBatchResp.json() as any).data.count, 0)

  const propBatchResp = await propsRoute.request('/batch-generate-images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prop_ids: [source.sourcePropId], episode_id: other.episodeId, config_id: other.imageConfigId }),
  })
  assert.equal(propBatchResp.status, 200)
  assert.equal((await propBatchResp.json() as any).data.count, 0)

  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('asset image generation skips same-drama assets outside the current episode', async () => {
  const fixture = seedAssetFixture()
  const ts = now()
  const episode2Id = Number(db.insert(schema.episodes).values({
    dramaId: fixture.dramaId,
    episodeNumber: 2,
    title: '第2集',
    imageConfigId: fixture.imageConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const characterId = Number(db.insert(schema.characters).values({
    dramaId: fixture.dramaId,
    name: '只属于第一集的角色',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId: fixture.episodeId, characterId, createdAt: ts }).run()

  const characterResp = await charactersRoute.request(`/${characterId}/generate-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episode2Id, config_id: fixture.imageConfigId }),
  })
  assert.equal(characterResp.status, 400)
  assert.match((await characterResp.json() as any).message, /episode/)

  const sceneResp = await scenesRoute.request(`/${fixture.sceneIds[0]}/generate-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episode2Id, config_id: fixture.imageConfigId }),
  })
  assert.equal(sceneResp.status, 400)
  assert.match((await sceneResp.json() as any).message, /episode/)

  const propResp = await propsRoute.request(`/${fixture.propIds[0]}/generate-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episode2Id, config_id: fixture.imageConfigId }),
  })
  assert.equal(propResp.status, 400)
  assert.match((await propResp.json() as any).message, /episode/)

  const characterBatchResp = await charactersRoute.request('/batch-generate-images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ character_ids: [characterId], episode_id: episode2Id, config_id: fixture.imageConfigId }),
  })
  assert.equal(characterBatchResp.status, 200)
  const characterBatchBody = await characterBatchResp.json() as any
  assert.equal(characterBatchBody.data.count, 0)
  assert.deepEqual(characterBatchBody.data.skipped.map((item: any) => item.id), [characterId])

  const sceneBatchResp = await scenesRoute.request('/batch-generate-images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scene_ids: [fixture.sceneIds[0]], episode_id: episode2Id, config_id: fixture.imageConfigId }),
  })
  assert.equal(sceneBatchResp.status, 200)
  const sceneBatchBody = await sceneBatchResp.json() as any
  assert.equal(sceneBatchBody.data.count, 0)
  assert.deepEqual(sceneBatchBody.data.skipped.map((item: any) => item.id), [fixture.sceneIds[0]])

  const propBatchResp = await propsRoute.request('/batch-generate-images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prop_ids: [fixture.propIds[0]], episode_id: episode2Id, config_id: fixture.imageConfigId }),
  })
  assert.equal(propBatchResp.status, 200)
  const propBatchBody = await propBatchResp.json() as any
  assert.equal(propBatchBody.data.count, 0)
  assert.deepEqual(propBatchBody.data.skipped.map((item: any) => item.id), [fixture.propIds[0]])
  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('scene image generation accepts a reused scene linked to the current episode', async () => {
  writeSkill('scene_image', `---
name: scene image route rule
---

ROUTEA_SCENE_IMAGE_ROUTE_RULE`)
  const fixture = seedAssetFixture()
  const ts = now()
  const episode3Id = Number(db.insert(schema.episodes).values({
    dramaId: fixture.dramaId,
    episodeNumber: 3,
    title: '第3集',
    imageConfigId: fixture.imageConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeScenes).values({
    episodeId: episode3Id,
    sceneId: fixture.sceneIds[0],
    createdAt: ts,
  }).run()

  await withMockedImageProvider(async () => {
    const response = await scenesRoute.request(`/${fixture.sceneIds[0]}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: episode3Id,
        config_id: fixture.imageConfigId,
      }),
    })
    const body = await response.json() as any

    assert.equal(response.status, 200)
    const [row] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, body.data.image_generation_id))
      .all()
    assert.equal(row.episodeId, episode3Id)
    assert.equal(row.sceneId, fixture.sceneIds[0])
  })
})

test('asset image generation rejects deleted episodes before enqueueing', async () => {
  const fixture = seedMergedAssetImageFixture()
  db.update(schema.episodes)
    .set({ deletedAt: now(), updatedAt: now() })
    .where(eq(schema.episodes.id, fixture.episodeId))
    .run()

  const singleRequests = [
    charactersRoute.request(`/${fixture.sourceCharacterId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: fixture.episodeId, config_id: fixture.imageConfigId }),
    }),
    scenesRoute.request(`/${fixture.sourceSceneId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: fixture.episodeId, config_id: fixture.imageConfigId }),
    }),
    propsRoute.request(`/${fixture.sourcePropId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: fixture.episodeId, config_id: fixture.imageConfigId }),
    }),
  ]
  const batchRequests = [
    charactersRoute.request('/batch-generate-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ character_ids: [fixture.sourceCharacterId], episode_id: fixture.episodeId, config_id: fixture.imageConfigId }),
    }),
    scenesRoute.request('/batch-generate-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scene_ids: [fixture.sourceSceneId], episode_id: fixture.episodeId, config_id: fixture.imageConfigId }),
    }),
    propsRoute.request('/batch-generate-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prop_ids: [fixture.sourcePropId], episode_id: fixture.episodeId, config_id: fixture.imageConfigId }),
    }),
  ]

  for (const response of await Promise.all([...singleRequests, ...batchRequests])) {
    assert.equal(response.status, 400)
    assert.match((await response.json() as any).message, /Episode not found/)
  }
  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('delayed image generation stops before provider call when the project is deleted', async () => {
  const fixture = seedAssetFixture()

  const { generateRequests } = await withMockedImageProvider(async () => {
    const generationId = await generateImage({
      dramaId: fixture.dramaId,
      sceneId: fixture.sceneIds[0],
      prompt: '删除项目后不应调用图片模型',
      configId: fixture.imageConfigId,
      startDelayMs: 50,
    })

    db.update(schema.dramas)
      .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
      .where(eq(schema.dramas.id, fixture.dramaId))
      .run()

    const row = await waitForImageStatus(generationId, 'failed')
    assert.match(row.errorMsg || '', /生成任务目标已失效/)
  })

  assert.equal(generateRequests, 0)
})

test('image generation rechecks target after preparing references before provider call', async () => {
  const fixture = seedAssetFixture()

  const { generateRequests } = await withMockedImageProvider(async () => {
    __setImageGenerationHook_FOR_TESTS((event) => {
      if (event !== 'after-reference-normalize') return
      db.update(schema.dramas)
        .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
        .where(eq(schema.dramas.id, fixture.dramaId))
        .run()
    })

    const generationId = await generateImage({
      dramaId: fixture.dramaId,
      sceneId: fixture.sceneIds[0],
      prompt: '参考图准备后项目被删除',
      configId: fixture.imageConfigId,
    })

    const row = await waitForImageStatus(generationId, 'failed')
    assert.match(row.errorMsg || '', /生成任务目标已失效/)
  })

  assert.equal(generateRequests, 0)
})

test('image generation rechecks target after remote download before marking completed', async () => {
  const fixture = seedAssetFixture()
  let generationId = 0
  let deletedDuringDownload = false

  const { generateRequests } = await withMockedImageProvider(async () => {
    generationId = await generateImage({
      dramaId: fixture.dramaId,
      sceneId: fixture.sceneIds[0],
      prompt: '下载完成前项目被删除',
      configId: fixture.imageConfigId,
    })

    const row = await waitForImageStatus(generationId, 'completed')
    assert.equal(deletedDuringDownload, true)
    assert.match(row.errorMsg || '', /生成任务目标已失效/)
    assert.equal(row.imageUrl, 'https://dashscope.aliyuncs.com/asset/generated.png')
    assert.match(row.localPath || '', /^static\/images\//)
    assert.ok(row.completedAt)
  }, {
    onImageDownload: () => {
      if (deletedDuringDownload) return
      deletedDuringDownload = true
      db.update(schema.dramas)
        .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
        .where(eq(schema.dramas.id, fixture.dramaId))
        .run()
    },
  })

  assert.equal(generateRequests, 1)
  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, fixture.sceneIds[0])).all()
  assert.equal(scene.imageUrl, null)
  assert.equal(scene.localPath, null)
})

test('image generation stores actual provider dimensions without resizing output', async () => {
  const fixture = seedAssetFixture()

  const { generateRequests } = await withMockedImageProvider(async () => {
    const generationId = await generateImage({
      dramaId: fixture.dramaId,
      sceneId: fixture.sceneIds[0],
      prompt: '模型返回什么就保存什么',
      size: '1024x1024',
      quality: 'high',
      configId: fixture.imageConfigId,
    })

    const row = await waitForImageStatus(generationId, 'completed')
    assert.equal(row.size, '1024x1024')
    assert.equal(row.quality, 'high')
    assert.equal(row.width, 1)
    assert.equal(row.height, 1)
  })

  assert.equal(generateRequests, 1)
})

test('asset images bypass failed storyboard gate while storyboard images remain blocked', async () => {
  const fixture = seedMergedAssetImageFixture()
  ensureEpisodeStageRuns(fixture.episodeId)
  markEpisodeStageStatus(fixture.episodeId, 'storyboard', 'failed', {
    errorMessage: 'AI 结构化输出没有返回可解析的 JSON',
  })
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId: fixture.episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    description: '镜头图仍应被分镜失败挡住',
    duration: 5,
    createdAt: now(),
    updatedAt: now(),
  }).run().lastInsertRowid)

  const { generateRequests } = await withMockedImageProvider(async () => {
    const ids = [
      await generateImage({
        dramaId: fixture.dramaId,
        episodeId: fixture.episodeId,
        characterId: fixture.sourceCharacterId,
        targetType: 'character',
        prompt: 'character image should still run',
        configId: fixture.imageConfigId,
      }),
      await generateImage({
        dramaId: fixture.dramaId,
        episodeId: fixture.episodeId,
        sceneId: fixture.sourceSceneId,
        targetType: 'scene',
        prompt: 'scene image should still run',
        configId: fixture.imageConfigId,
      }),
      await generateImage({
        dramaId: fixture.dramaId,
        episodeId: fixture.episodeId,
        propId: fixture.sourcePropId,
        targetType: 'prop',
        prompt: 'prop image should still run',
        configId: fixture.imageConfigId,
      }),
      await generateImage({
        dramaId: fixture.dramaId,
        episodeId: fixture.episodeId,
        targetType: 'custom_reference',
        imageType: 'custom_reference',
        prompt: 'custom reference image should still run',
        configId: fixture.imageConfigId,
      }),
    ]

    for (const generationId of ids) {
      await waitForImageStatus(generationId, 'completed')
    }

    await assert.rejects(
      () => generateImage({
        dramaId: fixture.dramaId,
        episodeId: fixture.episodeId,
        storyboardId,
        prompt: 'storyboard image should be blocked',
        configId: fixture.imageConfigId,
      }),
      /分镜拆解失败/,
    )
  })

  assert.equal(generateRequests, 4)
})

test('merged asset image routes enqueue against canonical target assets', async () => {
  const fixture = seedMergedAssetImageFixture()
  await syncDramaLibrary(fixture.dramaId)
  await mergeIdentity(fixture.dramaId, 'character', '林雨', '林雨-定版')
  await mergeIdentity(fixture.dramaId, 'scene', '雨夜巷口（夜）', '雨夜巷口-定版（夜）')
  await mergeIdentity(fixture.dramaId, 'prop', '旧怀表', '旧怀表-定版')

  const { generateRequests } = await withMockedImageProvider(async () => {
    const characterResp = await charactersRoute.request(`/${fixture.sourceCharacterId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: fixture.episodeId,
        size: '1024x1024',
        config_id: fixture.imageConfigId,
      }),
    })
    assert.equal(characterResp.status, 200)

    const sceneResp = await scenesRoute.request(`/${fixture.sourceSceneId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: fixture.episodeId,
        size: '1024x1024',
        config_id: fixture.imageConfigId,
      }),
    })
    assert.equal(sceneResp.status, 200)

    const propResp = await propsRoute.request(`/${fixture.sourcePropId}/generate-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: fixture.episodeId,
        size: '1024x1024',
        config_id: fixture.imageConfigId,
      }),
    })
    assert.equal(propResp.status, 200)

    await waitForCompletedImages(3)
  })

  assert.equal(generateRequests, 3)
  const generations = db.select().from(schema.imageGenerations).all()
  assert.equal(generations.filter(row => row.characterId === fixture.targetCharacterId).length, 1)
  assert.equal(generations.filter(row => row.sceneId === fixture.targetSceneId).length, 1)
  assert.equal(generations.filter(row => row.propId === fixture.targetPropId).length, 1)
  assert.equal(generations.some(row => row.characterId === fixture.sourceCharacterId), false)
  assert.equal(generations.some(row => row.sceneId === fixture.sourceSceneId), false)
  assert.equal(generations.some(row => row.propId === fixture.sourcePropId), false)

  const [sourceScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, fixture.sourceSceneId)).all()
  const [targetScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, fixture.targetSceneId)).all()
  assert.equal(sourceScene.status, 'pending')
  assert.equal(targetScene.status, 'completed')
})
