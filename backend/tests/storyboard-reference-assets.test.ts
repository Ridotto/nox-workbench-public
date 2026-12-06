import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { createServer } from 'node:http'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-storyboard-refs-'))
process.env.DB_PATH = path.join(tempDir, 'storyboard-reference-assets.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')

const onePixelPng = await sharp({
  create: {
    width: 2,
    height: 2,
    channels: 3,
    background: { r: 255, g: 255, b: 255 },
  },
}).png().toBuffer()
const imageServer = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`)

  if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      data: [{ url: 'https://dashscope.aliyuncs.com/asset/generated.png' }],
    }))
    return
  }

  if (req.method === 'GET' && url.pathname === '/asset/generated.png') {
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': String(onePixelPng.length),
    })
    res.end(onePixelPng)
    return
  }

  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'not found', path: url.pathname }))
})

await new Promise<void>((resolve) => {
  imageServer.listen(0, '127.0.0.1', () => resolve())
})
const imageServerAddress = imageServer.address()
if (!imageServerAddress || typeof imageServerAddress === 'string') throw new Error('Failed to start stub image server')
const imageServerPort = imageServerAddress.port

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const {
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const { collectStoryboardReferenceImages } = await import('../src/services/storyboard-reference-assets.js')
const imagesRoute = (await import('../src/routes/images.js')).default
const { __setRemoteAddressResolverForTests } = await import('../src/utils/storage.js')

async function withGeneratedAssetFetch<T>(run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch
  __setRemoteAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }])
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = String(url)
    if (rawUrl === 'https://dashscope.aliyuncs.com/asset/generated.png') {
      return new Response(onePixelPng, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(onePixelPng.length),
        },
      })
    }
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
    __setRemoteAddressResolverForTests()
  }
}

function writeStorageAsset(relativePath: string) {
  const clean = relativePath.replace(/^\/?static\//, '')
  const candidates = [
    path.join(process.env.STORAGE_PATH || '', clean),
    path.join(tempDir, 'static', clean),
  ]
  for (const filePath of candidates) {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, onePixelPng)
  }
}

async function waitForImageStatus(id: number, expectedStatus = 'completed', timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, id)).all()
    if (row?.status === expectedStatus) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for image generation ${id} -> ${expectedStatus}`)
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    imageServer.close((err) => {
      if (err) reject(err)
      else resolve()
    })
  })
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedStoryboardFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '参考图测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  const imageConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image',
    provider: 'openai',
    name: 'Stub Image',
    baseUrl: `http://127.0.0.1:${imageServerPort}`,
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

  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '夜市',
    time: '夜',
    prompt: '热闹夜市',
    imageUrl: 'static/scenes/night-market.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneId = Number(sceneRes.lastInsertRowid)

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '阿青',
    imageUrl: 'static/characters/aqing.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '玉佩',
    imageUrl: 'static/props/jade.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propId = Number(propRes.lastInsertRowid)

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    sceneId,
    storyboardNumber: 1,
    title: '夜市对峙',
    referenceImages: JSON.stringify([
      'static/extra/hero-pose.png',
      'static/extra/hero-pose.png',
    ]),
    firstFrameImage: 'static/frames/first.png',
    lastFrameImage: 'static/frames/last.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  writeStorageAsset('static/scenes/night-market.png')
  writeStorageAsset('static/characters/aqing.png')
  writeStorageAsset('static/props/jade.png')
  writeStorageAsset('static/extra/hero-pose.png')
  writeStorageAsset('static/frames/first.png')
  writeStorageAsset('static/frames/last.png')
  writeStorageAsset('static/custom/manual-override.png')

  db.insert(schema.storyboardCharacters).values({
    storyboardId,
    characterId,
  }).run()
  db.insert(schema.storyboardProps).values({
    storyboardId,
    propId,
  }).run()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)

  return {
    dramaId,
    episodeId,
    storyboardId,
    characterId,
    sceneId,
    propId,
    ts,
    expectedReferences: [
      'static/scenes/night-market.png',
      'static/characters/aqing.png',
      'static/props/jade.png',
      'static/extra/hero-pose.png',
      'static/frames/first.png',
      'static/frames/last.png',
    ],
  }
}

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

test('collectStoryboardReferenceImages gathers bound assets in stable deduped order', () => {
  const fixture = seedStoryboardFixture()

  assert.deepEqual(
    collectStoryboardReferenceImages(fixture.storyboardId),
    fixture.expectedReferences,
  )
})

test('collectStoryboardReferenceImages returns no references for deleted projects', () => {
  const fixture = seedStoryboardFixture()
  db.update(schema.dramas)
    .set({ deletedAt: fixture.ts, updatedAt: fixture.ts })
    .where(eq(schema.dramas.id, fixture.dramaId))
    .run()

  assert.deepEqual(
    collectStoryboardReferenceImages(fixture.storyboardId, '继续参考 @阿青'),
    [],
  )
})

test('collectStoryboardReferenceImages prioritizes explicit custom reference mentions', () => {
  const fixture = seedStoryboardFixture()
  db.insert(schema.assets).values({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    name: '局部疤痕参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/custom/scar.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  writeStorageAsset('static/custom/scar.png')

  assert.deepEqual(
    collectStoryboardReferenceImages(fixture.storyboardId, '手臂特写必须参考 @局部疤痕参考'),
    [
      'static/custom/scar.png',
      'static/scenes/night-market.png',
      'static/characters/aqing.png',
      'static/props/jade.png',
      'static/extra/hero-pose.png',
      'static/frames/first.png',
    ],
  )
})

test('collectStoryboardReferenceImages ignores custom references uploaded for another shot', () => {
  const fixture = seedStoryboardFixture()
  const otherStoryboardRes = db.insert(schema.storyboards).values({
    episodeId: fixture.episodeId,
    storyboardNumber: 2,
    title: '另一个镜头',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    storyboardId: Number(otherStoryboardRes.lastInsertRowid),
    name: '另一个镜头临时参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/custom/other-shot.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  writeStorageAsset('static/custom/other-shot.png')

  assert.deepEqual(
    collectStoryboardReferenceImages(fixture.storyboardId, '手臂特写必须参考 @另一个镜头临时参考'),
    fixture.expectedReferences,
  )
})

test('collectStoryboardReferenceImages prefers merged canonical asset images', async () => {
  const fixture = seedStoryboardFixture()
  writeStorageAsset('static/characters/aqing-final.png')
  writeStorageAsset('static/scenes/night-market-final.png')

  const targetCharacterRes = db.insert(schema.characters).values({
    dramaId: fixture.dramaId,
    name: '阿青-定版',
    imageUrl: 'static/characters/aqing-final.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    location: '夜市-定版',
    time: '夜',
    prompt: '定版夜市',
    imageUrl: 'static/scenes/night-market-final.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({
    episodeId: fixture.episodeId,
    characterId: targetCharacterId,
    createdAt: fixture.ts,
  }).run()
  db.insert(schema.episodeScenes).values({
    episodeId: fixture.episodeId,
    sceneId: targetSceneId,
    createdAt: fixture.ts,
  }).run()

  await syncDramaLibrary(fixture.dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, fixture.dramaId)).all()
  const sourceCharacterIdentity = identities.find((item) => item.canonicalName === '阿青')
  const targetCharacterIdentity = identities.find((item) => item.canonicalName === '阿青-定版')
  const sourceSceneIdentity = identities.find((item) => item.canonicalName === '夜市（夜）')
  const targetSceneIdentity = identities.find((item) => item.canonicalName === '夜市-定版（夜）')
  assert.ok(sourceCharacterIdentity)
  assert.ok(targetCharacterIdentity)
  assert.ok(sourceSceneIdentity)
  assert.ok(targetSceneIdentity)

  const characterMergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      source_identity_id: sourceCharacterIdentity!.id,
      target_identity_id: targetCharacterIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(characterMergeResp.status, 200)
  const characterMergePayload = await characterMergeResp.json() as { data: { invalidated_storyboard_ids: number[] } }
  assert.deepEqual(characterMergePayload.data.invalidated_storyboard_ids, [fixture.storyboardId])

  const sceneMergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      source_identity_id: sourceSceneIdentity!.id,
      target_identity_id: targetSceneIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(sceneMergeResp.status, 200)
  const sceneMergePayload = await sceneMergeResp.json() as { data: { invalidated_storyboard_ids: number[] } }
  assert.deepEqual(sceneMergePayload.data.invalidated_storyboard_ids, [fixture.storyboardId])

  db.update(schema.storyboards).set({
    referenceImages: JSON.stringify([
      'static/extra/hero-pose.png',
      'static/extra/hero-pose.png',
    ]),
    firstFrameImage: 'static/frames/first.png',
    lastFrameImage: 'static/frames/last.png',
    updatedAt: fixture.ts,
  }).where(eq(schema.storyboards.id, fixture.storyboardId)).run()

  assert.deepEqual(
    collectStoryboardReferenceImages(fixture.storyboardId),
    [
      'static/scenes/night-market-final.png',
      'static/characters/aqing-final.png',
      'static/props/jade.png',
      'static/extra/hero-pose.png',
      'static/frames/first.png',
      'static/frames/last.png',
    ],
  )
})

test('POST /images auto-fills storyboard references when reference_images is omitted', async () => {
  const fixture = seedStoryboardFixture()

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: fixture.storyboardId,
        drama_id: fixture.dramaId,
        prompt: '请生成首帧',
        frame_type: 'first_frame',
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.deepEqual(JSON.parse(row.referenceImages || '[]'), fixture.expectedReferences)
    assert.equal(row.dramaId, fixture.dramaId)
    assert.equal(row.episodeId, fixture.episodeId)
    await waitForImageStatus(payload.data.id)
  })
})

test('POST /images rejects a storyboard generation with mismatched drama_id', async () => {
  const fixture = seedStoryboardFixture()
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '另一个项目',
    status: 'draft',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)

  const response = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: fixture.storyboardId,
      drama_id: otherDramaId,
      prompt: '请生成故事板图',
      frame_type: 'first_frame',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /storyboard drama/)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('POST /images rejects direct asset generation with mismatched drama_id before enqueue', async () => {
  const fixture = seedStoryboardFixture()
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '另一个项目',
    status: 'draft',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)
  const otherCharacterRes = db.insert(schema.characters).values({
    dramaId: otherDramaId,
    name: '跨项目角色',
    imageUrl: 'static/characters/other.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const otherCharacterId = Number(otherCharacterRes.lastInsertRowid)

  const response = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      character_id: otherCharacterId,
      prompt: '请生成角色图',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /character drama/)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('POST /images rejects direct asset targets from another episode before enqueue', async () => {
  const fixture = seedStoryboardFixture()
  const otherEpisodeRes = db.insert(schema.episodes).values({
    dramaId: fixture.dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const otherEpisodeId = Number(otherEpisodeRes.lastInsertRowid)
  const otherCharacterRes = db.insert(schema.characters).values({
    dramaId: fixture.dramaId,
    name: '别集角色',
    imageUrl: 'static/characters/other-episode.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const otherCharacterId = Number(otherCharacterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({
    episodeId: otherEpisodeId,
    characterId: otherCharacterId,
    createdAt: fixture.ts,
  }).run()

  const response = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      storyboard_id: fixture.storyboardId,
      character_id: otherCharacterId,
      prompt: '请生成别集角色图',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /current episode/)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('POST /images allows a global direct asset target and links it to the current episode', async () => {
  const fixture = seedStoryboardFixture()
  const globalCharacterRes = db.insert(schema.characters).values({
    dramaId: fixture.dramaId,
    name: '通用群演',
    imageUrl: 'static/characters/global-extra.png',
    isGlobal: true,
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const globalCharacterId = Number(globalCharacterRes.lastInsertRowid)

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drama_id: fixture.dramaId,
        storyboard_id: fixture.storyboardId,
        character_id: globalCharacterId,
        prompt: '请生成通用群演图',
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.equal(row.dramaId, fixture.dramaId)
    assert.equal(row.characterId, globalCharacterId)
    assert.equal(
      db.select().from(schema.episodeCharacters)
        .where(eq(schema.episodeCharacters.characterId, globalCharacterId)).all()
        .some(item => item.episodeId === fixture.episodeId),
      true,
    )
    const [identity] = db.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.dramaId, fixture.dramaId)).all()
      .filter(item => item.kind === 'character' && item.referenceName === '通用群演')
    assert.ok(identity)
    assert.equal(
      db.select().from(schema.assetOccurrences)
        .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
        .some(item => item.episodeId === fixture.episodeId),
      true,
    )
    await waitForImageStatus(payload.data.id)
  })

  const globalSceneRes = db.insert(schema.scenes).values({
    dramaId: fixture.dramaId,
    location: '通用远景',
    time: '',
    prompt: '通用远景图',
    imageUrl: 'static/scenes/global-establishing.png',
    isGlobal: true,
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const globalSceneId = Number(globalSceneRes.lastInsertRowid)

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drama_id: fixture.dramaId,
        storyboard_id: fixture.storyboardId,
        scene_id: globalSceneId,
        prompt: '请生成通用远景图',
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.equal(row.dramaId, fixture.dramaId)
    assert.equal(row.sceneId, globalSceneId)
    assert.equal(
      db.select().from(schema.episodeScenes)
        .where(eq(schema.episodeScenes.sceneId, globalSceneId)).all()
        .some(item => item.episodeId === fixture.episodeId),
      true,
    )
    const [sceneIdentity] = db.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.dramaId, fixture.dramaId)).all()
      .filter(item => item.kind === 'scene' && item.referenceName === '通用远景')
    assert.ok(sceneIdentity)
    assert.equal(
      db.select().from(schema.assetOccurrences)
        .where(eq(schema.assetOccurrences.assetIdentityId, sceneIdentity.id)).all()
        .some(item => item.episodeId === fixture.episodeId),
      true,
    )
    await waitForImageStatus(payload.data.id)
  })
})

test('POST /images persists direct prop target on the generation record', async () => {
  const fixture = seedStoryboardFixture()

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drama_id: fixture.dramaId,
        prop_id: fixture.propId,
        prompt: '请生成道具图',
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.equal(row.dramaId, fixture.dramaId)
    assert.equal(row.propId, fixture.propId)
    await waitForImageStatus(payload.data.id)
  })
})

test('POST /images standalone direct target uses body episode_id for scope and generation records', async () => {
  const fixture = seedStoryboardFixture()
  const globalPropRes = db.insert(schema.props).values({
    dramaId: fixture.dramaId,
    name: '全剧罗盘',
    imageUrl: 'static/props/global-compass.png',
    isGlobal: true,
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const globalPropId = Number(globalPropRes.lastInsertRowid)

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drama_id: fixture.dramaId,
        episode_id: fixture.episodeId,
        prop_id: globalPropId,
        prompt: '请生成全剧道具图',
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.equal(row.dramaId, fixture.dramaId)
    assert.equal(row.episodeId, fixture.episodeId)
    assert.equal(row.propId, globalPropId)
    assert.equal(
      db.select().from(schema.episodeProps)
        .where(eq(schema.episodeProps.propId, globalPropId)).all()
        .some(item => item.episodeId === fixture.episodeId),
      true,
    )
    const [propIdentity] = db.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.dramaId, fixture.dramaId)).all()
      .filter(item => item.kind === 'prop' && item.referenceName === '全剧罗盘')
    assert.ok(propIdentity)
    assert.equal(
      db.select().from(schema.assetOccurrences)
        .where(eq(schema.assetOccurrences.assetIdentityId, propIdentity.id)).all()
        .some(item => item.episodeId === fixture.episodeId && item.storyboardId === null),
      true,
    )
    await waitForImageStatus(payload.data.id)
  })
})

test('POST /images standalone direct target rejects asset from another episode when body episode_id is provided', async () => {
  const fixture = seedStoryboardFixture()
  const otherEpisodeRes = db.insert(schema.episodes).values({
    dramaId: fixture.dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const otherEpisodeId = Number(otherEpisodeRes.lastInsertRowid)
  const otherCharacterRes = db.insert(schema.characters).values({
    dramaId: fixture.dramaId,
    name: '别集角色',
    imageUrl: 'static/characters/other-episode-direct.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const otherCharacterId = Number(otherCharacterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({
    episodeId: otherEpisodeId,
    characterId: otherCharacterId,
    createdAt: fixture.ts,
  }).run()

  const response = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      episode_id: fixture.episodeId,
      character_id: otherCharacterId,
      prompt: '请生成别集角色图',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /current episode/)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('POST /images includes prompt-mentioned custom references when auto-filling', async () => {
  const fixture = seedStoryboardFixture()
  db.insert(schema.assets).values({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    name: '局部疤痕参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/custom/scar.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  writeStorageAsset('static/custom/scar.png')

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: fixture.storyboardId,
        drama_id: fixture.dramaId,
        prompt: '请生成 @局部疤痕参考 的手臂特写',
        frame_type: 'first_frame',
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.deepEqual(JSON.parse(row.referenceImages || '[]'), [
      'static/custom/scar.png',
      'static/scenes/night-market.png',
      'static/characters/aqing.png',
      'static/props/jade.png',
      'static/extra/hero-pose.png',
      'static/frames/first.png',
    ])
    await waitForImageStatus(payload.data.id)
  })
})

test('POST /images preserves explicit reference_images instead of auto-filling storyboard assets', async () => {
  const fixture = seedStoryboardFixture()
  const explicitReferences = ['static/custom/manual-override.png']

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: fixture.storyboardId,
        drama_id: fixture.dramaId,
        prompt: '请生成尾帧',
        frame_type: 'last_frame',
        reference_images: explicitReferences,
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.deepEqual(JSON.parse(row.referenceImages || '[]'), explicitReferences)
    await waitForImageStatus(payload.data.id)
  })
})

test('POST /images refreshes asset reference snapshots to the current selected image', async () => {
  const fixture = seedStoryboardFixture()
  writeStorageAsset('static/characters/aqing-current.png')
  db.update(schema.characters)
    .set({
      imageUrl: 'static/characters/aqing-current.png',
      updatedAt: fixture.ts,
    })
    .where(eq(schema.characters.id, fixture.characterId))
    .run()

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: fixture.storyboardId,
        drama_id: fixture.dramaId,
        prompt: '请生成尾帧，参考 @阿青',
        frame_type: 'last_frame',
        reference_images: ['static/characters/aqing.png'],
        reference_snapshot: [
          {
            sourceType: 'character',
            kind: 'character',
            refName: '阿青',
            entityId: fixture.characterId,
            imageUrl: 'static/characters/aqing.png',
            versionLabel: '旧版本',
          },
        ],
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.deepEqual(JSON.parse(row.referenceImages || '[]'), ['static/characters/aqing-current.png'])
    assert.equal(JSON.parse(row.referenceSnapshot || '[]')[0]?.imageUrl, 'static/characters/aqing-current.png')
    await waitForImageStatus(payload.data.id)
  })
})

test('POST /images refreshes only asset references and keeps fixed custom references', async () => {
  const fixture = seedStoryboardFixture()
  writeStorageAsset('static/scenes/night-market-current.png')
  writeStorageAsset('static/props/jade-current.png')
  db.update(schema.scenes)
    .set({
      imageUrl: 'static/scenes/night-market-current.png',
      updatedAt: fixture.ts,
    })
    .where(eq(schema.scenes.id, fixture.sceneId))
    .run()
  db.update(schema.props)
    .set({
      imageUrl: 'static/props/jade-current.png',
      updatedAt: fixture.ts,
    })
    .where(eq(schema.props.id, fixture.propId))
    .run()

  await withGeneratedAssetFetch(async () => {
    const response = await imagesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: fixture.storyboardId,
        drama_id: fixture.dramaId,
        prompt: '请生成首帧，参考 @夜市 和 @玉佩',
        frame_type: 'first_frame',
        reference_images: [
          'static/custom/manual-override.png',
          'static/scenes/night-market.png',
          'static/props/jade.png',
        ],
        reference_snapshot: [
          {
            sourceType: 'custom_reference',
            kind: 'custom_reference',
            refName: '固定参考',
            entityId: 10001,
            imageUrl: 'static/custom/manual-override.png',
          },
          {
            sourceType: 'scene',
            kind: 'scene',
            refName: '夜市',
            entityId: fixture.sceneId,
            imageUrl: 'static/scenes/night-market.png',
          },
          {
            sourceType: 'prop',
            kind: 'prop',
            refName: '玉佩',
            entityId: fixture.propId,
            imageUrl: 'static/props/jade.png',
          },
        ],
      }),
    })

    assert.equal(response.status, 201)
    const payload = await response.json() as { data: { id: number } }
    const [row] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, payload.data.id)).all()

    assert.deepEqual(JSON.parse(row.referenceImages || '[]'), [
      'static/custom/manual-override.png',
      'static/scenes/night-market-current.png',
      'static/props/jade-current.png',
    ])
    await waitForImageStatus(payload.data.id)
  })
})
