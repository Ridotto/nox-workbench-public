import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, sql } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-canonical-scenes-'))
process.env.DB_PATH = path.join(tempDir, 'canonical-scenes.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const scenesRoute = (await import('../src/routes/scenes.js')).default
const { createExtractTools } = await import('../src/agents/tools/extract-tools.js')
const {
  applyImageGenerationToTarget,
} = await import('../src/services/generation-history.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.scenes).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.assets).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedDrama() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Canonical scenes 测试',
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

function sceneIdentity(dramaId: number, name: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .find(item => item.kind === 'scene' && item.referenceName === name)
  assert.ok(identity, `missing scene identity ${name}`)
  return identity!
}

function currentVersion(identityId: number) {
  return db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identityId)).all()
    .find(item => item.isCurrent && !item.deletedAt)
}

test('scene create writes canonical asset library and legacy projection', async () => {
  const { dramaId, episodeId } = seedDrama()

  const response = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      location: '医院走廊',
      time: '夜',
      prompt: '冷色调医院走廊',
      image_url: 'static/scenes/hospital-v1.png',
      local_path: 'static/scenes/hospital-v1.png',
      is_global: false,
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as any
  assert.equal(body.data.location, '医院走廊')
  assert.equal(body.data.imageUrl, 'static/scenes/hospital-v1.png')

  const identity = sceneIdentity(dramaId, '医院走廊（夜）')
  assert.equal(identity.kind, 'scene')
  assert.equal(identity.scope, 'episode')
  assert.equal(JSON.parse(identity.metadataJson || '{}').time, '夜')
  const version = currentVersion(identity.id)
  assert.equal(version?.localPath, 'static/scenes/hospital-v1.png')
  const [link] = db.select().from(schema.assetLegacyLinks)
    .where(eq(schema.assetLegacyLinks.assetIdentityId, identity.id)).all()
  assert.equal(link.legacyKind, 'scene')
  assert.equal(link.legacyId, body.data.id)
  assert.equal(link.isPrimary, true)
  const [episodeLink] = db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.episodeId, episodeId)).all()
  assert.equal(episodeLink.sceneId, body.data.id)
  const [occurrence] = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrence.episodeId, episodeId)
  assert.equal(occurrence.storyboardId, null)
})

test('custom scene draft creation avoids placeholder name collisions and draft aliases', async () => {
  const { dramaId, episodeId } = seedDrama()

  const firstResponse = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, is_custom: true, auto_name: true }),
  })
  assert.equal(firstResponse.status, 201)
  const first = (await firstResponse.json() as any).data
  assert.equal(first.location, '未命名场景-第1集-001')

  const secondResponse = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, location: '自定义场景', is_custom: true }),
  })
  assert.equal(secondResponse.status, 201)
  const second = (await secondResponse.json() as any).data
  assert.equal(second.location, '未命名场景-第1集-002')

  const renameResponse = await scenesRoute.request(`/${first.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ location: 'QA自定义场景' }),
  })
  assert.equal(renameResponse.status, 200)
  const identity = sceneIdentity(dramaId, 'QA自定义场景')
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.ok(!(metadata.aliases || []).includes('未命名场景-第1集-001'))
})

test('scene update writes identity first and projects legacy scene fields', async () => {
  const { dramaId, episodeId } = seedDrama()
  const createResponse = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, location: '旧仓库', time: '白天' }),
  })
  assert.equal(createResponse.status, 201)
  const created = (await createResponse.json() as any).data

  const updateResponse = await scenesRoute.request(`/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      location: '废弃仓库',
      time: '雨夜',
      prompt: '雨夜废弃仓库',
      is_global: true,
    }),
  })
  assert.equal(updateResponse.status, 200)

  const identity = sceneIdentity(dramaId, '废弃仓库（雨夜）')
  assert.equal(identity.scope, 'global')
  assert.equal(identity.description, '雨夜废弃仓库')
  assert.equal(JSON.parse(identity.metadataJson || '{}').time, '雨夜')
  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, created.id)).all()
  assert.equal(scene.location, '废弃仓库')
  assert.equal(scene.time, '雨夜')
  assert.equal(scene.prompt, '雨夜废弃仓库')
  assert.equal(scene.isGlobal, true)
})

test('scene explicit description stays separate from legacy generation prompt', async () => {
  const { dramaId, episodeId } = seedDrama()
  const createResponse = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      location: '玻璃花房',
      time: '清晨',
      description: '透明玻璃房，潮湿安静',
      prompt: '清晨柔光穿过玻璃花房',
    }),
  })
  assert.equal(createResponse.status, 201)
  const created = (await createResponse.json() as any).data

  let identity = sceneIdentity(dramaId, '玻璃花房（清晨）')
  assert.equal(identity.description, '透明玻璃房，潮湿安静')
  let [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, created.id)).all()
  assert.equal(scene.prompt, '清晨柔光穿过玻璃花房')

  const updateResponse = await scenesRoute.request(`/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      description: '透明玻璃房，植物压迫感强',
      prompt: '镜头贴近玻璃水珠，人物从植物阴影中走出',
    }),
  })
  assert.equal(updateResponse.status, 200)

  identity = sceneIdentity(dramaId, '玻璃花房（清晨）')
  assert.equal(identity.description, '透明玻璃房，植物压迫感强')
  const [updatedScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, created.id)).all()
  assert.equal(updatedScene.prompt, '镜头贴近玻璃水珠，人物从植物阴影中走出')
})

test('scene image history selection switches asset version and projects current fields', () => {
  const { dramaId, ts } = seedDrama()
  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    location: '天台',
    time: '夜',
    prompt: '天台旧版本',
    imageUrl: 'static/scenes/roof-v1.png',
    localPath: 'static/scenes/roof-v1.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const firstGenId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    sceneId,
    prompt: '天台旧版本',
    localPath: 'static/scenes/roof-v1.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run().lastInsertRowid)
  db.update(schema.scenes)
    .set({ selectedImageGenId: firstGenId, updatedAt: ts })
    .where(eq(schema.scenes.id, sceneId))
    .run()
  const secondGenId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    sceneId,
    prompt: '生产动作：场景图生成（scene_image）\n【本环节 Skill 规则】\n## Skill: scene_image',
    localPath: 'static/scenes/roof-v2.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run().lastInsertRowid)

  const result = applyImageGenerationToTarget(secondGenId)
  assert.equal(result.target, 'scene')
  assert.equal(result.target_id, sceneId)

  const identity = sceneIdentity(dramaId, '天台（夜）')
  const versions = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identity.id)).all()
  assert.equal(versions.filter(item => item.isCurrent).length, 1)
  const version = versions.find(item => item.isCurrent)!
  assert.equal(version.imageGenerationId, secondGenId)
  assert.equal(version.localPath, 'static/scenes/roof-v2.png')
  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  assert.equal(scene.selectedImageGenId, secondGenId)
  assert.equal(scene.imageUrl, 'static/scenes/roof-v2.png')
  assert.equal(scene.localPath, 'static/scenes/roof-v2.png')
  assert.equal(scene.prompt, '天台旧版本')
  assert.equal(version.prompt, '天台旧版本')
})

test('scene image history selection can use failed records that still have an image file', () => {
  const { dramaId, ts } = seedDrama()
  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    location: '卧室',
    time: '夜',
    prompt: '卧室',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const failedWithFileId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    sceneId,
    prompt: '失败但图片已落地',
    localPath: 'static/scenes/bedroom-failed-but-usable.png',
    status: 'failed',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const runningWithFileId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    sceneId,
    prompt: '仍在处理，不允许切换',
    localPath: 'static/scenes/bedroom-running.png',
    status: 'running',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const result = applyImageGenerationToTarget(failedWithFileId)
  assert.equal(result.target, 'scene')
  assert.equal(result.target_id, sceneId)

  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  assert.equal(scene.selectedImageGenId, failedWithFileId)
  assert.equal(scene.imageUrl, 'static/scenes/bedroom-failed-but-usable.png')
  assert.equal(scene.localPath, 'static/scenes/bedroom-failed-but-usable.png')

  assert.throws(
    () => applyImageGenerationToTarget(runningWithFileId),
    /Image generation is not ready/,
  )
})

test('unlinking and archiving scenes update canonical occurrence and legacy projection', async () => {
  const { dramaId, episodeId } = seedDrama()
  const createResponse = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, location: '地铁站' }),
  })
  assert.equal(createResponse.status, 201)
  const scene = (await createResponse.json() as any).data
  const identity = sceneIdentity(dramaId, '地铁站')

  const unlinkResponse = await scenesRoute.request(`/${scene.id}/episodes/${episodeId}`, { method: 'DELETE' })
  assert.equal(unlinkResponse.status, 200)
  assert.equal(db.select().from(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, episodeId)).all().length, 0)
  assert.equal(db.select().from(schema.assetOccurrences).where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all().length, 0)

  const deleteResponse = await scenesRoute.request(`/${scene.id}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 200)
  const [deletedScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, scene.id)).all()
  assert.ok(deletedScene.deletedAt)
  const [archivedIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identity.id)).all()
  assert.equal(archivedIdentity.status, 'archived')
  assert.ok(archivedIdentity.deletedAt)
})

test('extract save scenes writes canonical scene asset and occurrence', async () => {
  const { dramaId, episodeId } = seedDrama()
  const tools = createExtractTools(episodeId, dramaId)

  const result = await tools.saveDedupScenes.execute({
    scenes: [{ location: '急诊室', time: '夜', prompt: '繁忙急诊室' }],
  }) as any
  assert.equal(result.created, 1)
  assert.equal(result.reused, 0)

  const identity = sceneIdentity(dramaId, '急诊室（夜）')
  assert.equal(JSON.parse(identity.metadataJson || '{}').source, 'extract')
  const [scene] = db.select().from(schema.scenes)
    .where(eq(schema.scenes.dramaId, dramaId)).all()
  assert.equal(scene.location, '急诊室')
  assert.equal(scene.isCustom, false)
  const [episodeLink] = db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.episodeId, episodeId)).all()
  assert.equal(episodeLink.sceneId, scene.id)
  const [occurrence] = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrence.episodeId, episodeId)
})

test('legacy projection failure rolls back canonical scene creation', async () => {
  const { dramaId } = seedDrama()
  db.run(sql.raw('ALTER TABLE scenes RENAME TO scenes_broken'))
  try {
    const response = await scenesRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drama_id: dramaId, location: '坏投影场景' }),
    })
    assert.equal(response.status, 400)
    assert.equal(db.select().from(schema.assetIdentities).all().length, 0)
  } finally {
    db.run(sql.raw('ALTER TABLE scenes_broken RENAME TO scenes'))
  }
})
