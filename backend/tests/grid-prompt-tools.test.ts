import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-grid-prompt-tools-'))
process.env.DB_PATH = path.join(tempDir, 'grid-prompt-tools.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsApp = (await import('../src/routes/assets.js')).default
const assetGovernanceApp = (await import('../src/routes/assetGovernance.js')).default
const { createGridPromptTools } = await import('../src/agents/tools/grid-prompt-tools.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedDrama() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '图片提示词工具测试',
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

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceApp.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

function findAssetIdentity(dramaId: number, kind: string, canonicalName: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.kind === kind && item.canonicalName === canonicalName)
  if (!identity) throw new Error(`Missing ${kind} identity: ${canonicalName}`)
  return identity
}

async function mergeIdentity(dramaId: number, kind: string, sourceName: string, targetName: string) {
  const source = findAssetIdentity(dramaId, kind, sourceName)
  const target = findAssetIdentity(dramaId, kind, targetName)
  const response = await assetGovernanceApp.request('/library/merge', {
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

test('grid prompt tools read and generate prompts from canonical merged assets', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '顾川',
    description: '旧角色描述',
    appearance: '旧外观',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '顾川-定版',
    description: '定版角色描述',
    appearance: '定版外观',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧天台',
    time: '夜',
    prompt: '旧天台夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '定版天台',
    time: '夜',
    prompt: '定版天台夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceCharacterId = Number(sourceCharacterRes.lastInsertRowid)
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  const sourceSceneId = Number(sourceSceneRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)

  for (const characterId of [sourceCharacterId, targetCharacterId]) {
    db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  }
  for (const sceneId of [sourceSceneId, targetSceneId]) {
    db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  }

  await syncDramaLibrary(dramaId)
  await mergeIdentity(dramaId, 'character', '顾川', '顾川-定版')
  await mergeIdentity(dramaId, 'scene', '旧天台（夜）', '定版天台（夜）')

  const tools = createGridPromptTools(episodeId, dramaId)
  const characters = await tools.readCharacters.execute({}) as any
  assert.deepEqual(characters.characters.map((item: any) => item.id), [targetCharacterId])

  const characterPrompt = await tools.generateCharacterPrompt.execute({ character_id: sourceCharacterId }) as any
  assert.equal(characterPrompt.character_id, targetCharacterId)
  assert.equal(characterPrompt.character_name, '顾川-定版')
  assert.match(characterPrompt.prompt, /定版外观/)

  const scenes = await tools.readScenes.execute({}) as any
  assert.deepEqual(scenes.scenes.map((item: any) => item.id), [targetSceneId])

  const scenePrompt = await tools.generateScenePrompt.execute({ scene_id: sourceSceneId }) as any
  assert.equal(scenePrompt.scene_id, targetSceneId)
  assert.equal(scenePrompt.location, '定版天台')
  assert.match(scenePrompt.prompt, /定版天台夜景/)
})

test('grid prompt tools reject deleted projects before reading assets or shots', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '顾川',
    description: '角色描述',
    appearance: '角色外观',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '天台',
    time: '夜',
    prompt: '天台夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  const versionRes = db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: Number(versionRes.lastInsertRowid),
    storyboardNumber: 1,
    title: '天台对峙',
    description: '顾川站在天台边缘。',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await syncDramaLibrary(dramaId)
  const tools = createGridPromptTools(episodeId, dramaId)

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.equal((await tools.readCharacters.execute({}) as any).error, 'Episode not found')
  assert.equal((await tools.generateCharacterPrompt.execute({ character_id: characterId }) as any).error, 'Episode not found')
  assert.equal((await tools.readScenes.execute({}) as any).error, 'Episode not found')
  assert.equal((await tools.generateScenePrompt.execute({ scene_id: sceneId }) as any).error, 'Episode not found')
  assert.equal((await tools.readShotsForGrid.execute({ shot_ids: [Number(storyboardRes.lastInsertRowid)] }) as any).error, 'Episode not found')
  assert.equal((await tools.generateGridPrompt.execute({
    shots: [{ shot_number: 1, description: '删除项目后的镜头' }],
    rows: 2,
    cols: 3,
    mode: 'first_frame',
  }) as any).error, 'Episode not found')
})
