import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-prompt-references-'))
process.env.DB_PATH = path.join(tempDir, 'prompt-references.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const promptReferencesRoute = (await import('../src/routes/promptReferences.js')).default
const assetsRoute = (await import('../src/routes/assets.js')).default
const { applyImageGenerationToTarget } = await import('../src/services/generation-history.js')
const {
  buildReferenceAssetsByPrompt,
  buildStoryboardReferenceAssetsByPrompt,
} = await import('../src/services/asset-reference-names.js')

after(() => {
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
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Prompt 临时参考测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardVersionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId,
    storyboardNumber: 1,
    title: '雨夜追逐',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const segmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId,
    segmentNumber: 1,
    title: '雨夜段落',
    status: 'ready',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.segmentStoryboards).values({
    segmentId,
    storyboardId,
    position: 1,
    createdAt: ts,
  }).run()
  const customRepairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId,
    title: '补救镜头',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  return { dramaId, episodeId, storyboardVersionId, storyboardId, segmentId, customRepairShotId, ts }
}

test('prompt references create, list, and soft-delete outside the production asset library', async () => {
  const { dramaId, episodeId, storyboardId, segmentId, customRepairShotId } = seedFixture()

  const createResponse = await promptReferencesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      storyboard_id: storyboardId,
      name: '雨夜镜头参考',
      description: '雨水反光，低角度',
      local_path: '/static/refs/rain-shot.png',
    }),
  })

  assert.equal(createResponse.status, 201)
  const createBody = await createResponse.json() as any
  assert.equal(createBody.data.kind, 'prompt_reference')
  assert.equal(createBody.data.category, 'prompt_reference')
  assert.equal(createBody.data.source_type, 'prompt_reference')
  assert.equal(createBody.data.local_path, 'static/refs/rain-shot.png')

  const listResponse = await promptReferencesRoute.request(`/?drama_id=${dramaId}&storyboard_id=${storyboardId}`)
  assert.equal(listResponse.status, 200)
  const listBody = await listResponse.json() as any
  assert.deepEqual(listBody.data.map((item: any) => item.name), ['雨夜镜头参考'])

  const reusableResponse = await assetsRoute.request(`/?drama_id=${dramaId}&episode_id=${episodeId}&category=custom_reference`)
  assert.equal(reusableResponse.status, 200)
  assert.deepEqual((await reusableResponse.json() as any).data, [])
  assert.equal(db.select().from(schema.assetIdentities).where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)
  assert.deepEqual(buildReferenceAssetsByPrompt(dramaId, '@雨夜镜头参考').assets, [])

  await promptReferencesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      segment_id: segmentId,
      name: '片段专属参考',
      local_path: 'static/refs/segment-only.png',
    }),
  })
  await promptReferencesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      custom_repair_shot_id: customRepairShotId,
      name: '补救专属参考',
      local_path: 'static/refs/repair-only.png',
    }),
  })

  const episodeScopedResponse = await promptReferencesRoute.request(`/?drama_id=${dramaId}&episode_id=${episodeId}`)
  assert.equal(episodeScopedResponse.status, 200)
  const episodeScopedBody = await episodeScopedResponse.json() as any
  assert.deepEqual(episodeScopedBody.data.map((item: any) => item.name), [])

  const deleteResponse = await promptReferencesRoute.request(`/${createBody.data.id}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 200)

  const afterDeleteResponse = await promptReferencesRoute.request(`/?drama_id=${dramaId}&storyboard_id=${storyboardId}`)
  assert.equal(afterDeleteResponse.status, 200)
  assert.deepEqual((await afterDeleteResponse.json() as any).data, [])
})

test('storyboard prompt parsing reads new prompt references and ignores legacy prompt-scoped assets', async () => {
  const { dramaId, episodeId, storyboardId, ts } = seedFixture()

  const newRefResponse = await promptReferencesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      storyboard_id: storyboardId,
      name: '雨夜手电',
      local_path: 'static/refs/flashlight.png',
    }),
  })
  assert.equal(newRefResponse.status, 201)

  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '旧壳参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/legacy.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@雨夜手电 和 @旧壳参考')
  assert.deepEqual(
    resolved.assets.map(item => ({ kind: item.kind, refName: item.refName, imageUrl: item.imageUrl })),
    [
      { kind: 'prompt_reference', refName: '雨夜手电', imageUrl: 'static/refs/flashlight.png' },
    ],
  )
  assert.deepEqual(resolved.unknown, ['旧壳参考'])

  const routeResponse = await promptReferencesRoute.request(`/?drama_id=${dramaId}&storyboard_id=${storyboardId}`)
  assert.equal(routeResponse.status, 200)
  const routeBody = await routeResponse.json() as any
  assert.deepEqual(
    routeBody.data.map((item: any) => ({ id: item.id, name: item.name, source: item.source_type })).sort((a: any, b: any) => a.name.localeCompare(b.name, 'zh-Hans-CN')),
    [
      { id: (await newRefResponse.json() as any).data.id, name: '雨夜手电', source: 'prompt_reference' },
    ],
  )
})

test('prompt references can reuse names from ignored legacy prompt-scoped assets', async () => {
  const { dramaId, episodeId, storyboardId, ts } = seedFixture()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '旧壳同名参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/refs/legacy-name.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await promptReferencesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      storyboard_id: storyboardId,
      name: '旧壳同名参考',
      local_path: 'static/refs/new-name.png',
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as any
  assert.equal(body.data.name, '旧壳同名参考')
  assert.equal(body.data.source_type, 'prompt_reference')
  assert.equal(db.select().from(schema.promptReferences).where(eq(schema.promptReferences.dramaId, dramaId)).all().length, 1)
})

test('completed image generation can be applied to a prompt reference target', () => {
  const { dramaId, episodeId, storyboardId, ts } = seedFixture()
  const promptReferenceId = Number(db.insert(schema.promptReferences).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '生成后参考',
    type: 'image',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const generationId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    episodeId,
    imageType: 'prompt_reference',
    frameType: `prompt_reference:${promptReferenceId}`,
    prompt: '生成临时参考',
    status: 'completed',
    localPath: 'static/images/generated-prompt-ref.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const result = applyImageGenerationToTarget(generationId)

  assert.deepEqual(result, {
    target: 'prompt_reference',
    target_id: promptReferenceId,
    image_url: 'static/images/generated-prompt-ref.png',
  })
  const [ref] = db.select().from(schema.promptReferences).where(eq(schema.promptReferences.id, promptReferenceId)).all()
  assert.equal(ref.localPath, 'static/images/generated-prompt-ref.png')
  assert.equal(ref.imageGenId, generationId)
  assert.equal(db.select().from(schema.assetIdentities).where(eq(schema.assetIdentities.dramaId, dramaId)).all().length, 0)
})

test('prompt references can be promoted to production assets on explicit request', async () => {
  const { dramaId, episodeId } = seedFixture()
  const createResponse = await promptReferencesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '少年阿明参考',
      description: '少年阿明，校服，雨夜湿发',
      local_path: 'static/refs/aming-prompt-ref.png',
    }),
  })
  assert.equal(createResponse.status, 201)
  const ref = (await createResponse.json() as any).data

  const promoteResponse = await promptReferencesRoute.request(`/${ref.id}/save-as-production-asset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_kind: 'character',
      episode_id: episodeId,
      name: '少年阿明',
    }),
  })

  assert.equal(promoteResponse.status, 201)
  const promoted = (await promoteResponse.json() as any).data
  assert.equal(promoted.name, '少年阿明')
  assert.equal(promoted.localPath || promoted.local_path, 'static/refs/aming-prompt-ref.png')

  const [link] = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.characterId, promoted.id)).all()
  assert.equal(link.episodeId, episodeId)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.kind, 'character')
  assert.equal(identity.referenceName, '少年阿明')

  const [sourceRef] = db.select().from(schema.promptReferences).where(eq(schema.promptReferences.id, ref.id)).all()
  assert.equal(sourceRef.deletedAt, null)
})
