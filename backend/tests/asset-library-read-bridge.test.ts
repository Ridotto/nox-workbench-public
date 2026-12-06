import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-asset-library-read-bridge-'))
process.env.DB_PATH = path.join(tempDir, 'asset-library-read-bridge.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const {
  listCanonicalDramaAssets,
  listCanonicalEpisodeAssets,
  resolveDramaCharacterVoiceStyle,
} = await import('../src/services/asset-library-read-bridge.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.dramas).run()
})

function seedDrama() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '读桥接音色测试',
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
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

test('voice lookup falls back to raw character rows before any library merge', () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '顾川',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({
    episodeId,
    characterId: Number(characterRes.lastInsertRowid),
    createdAt: ts,
  }).run()

  assert.equal(
    resolveDramaCharacterVoiceStyle({ dramaId, speaker: '顾川' }),
    'alloy',
  )
})

test('voice lookup ignores deleted projects', () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '顾川',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({
    episodeId,
    characterId: Number(characterRes.lastInsertRowid),
    createdAt: ts,
  }).run()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.equal(
    resolveDramaCharacterVoiceStyle({ dramaId, speaker: '顾川' }),
    null,
  )
})

test('voice lookup resolves both canonical and legacy speaker names after merge', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    voiceStyle: 'nova',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceId = Number(sourceRes.lastInsertRowid)
  const targetId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: targetId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)

  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find(item => item.canonicalName === '林雨')
  const targetIdentity = identities.find(item => item.canonicalName === '林雨-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResp.status, 200)

  assert.equal(
    resolveDramaCharacterVoiceStyle({ dramaId, speaker: '林雨-定版' }),
    'nova',
  )
  assert.equal(
    resolveDramaCharacterVoiceStyle({ dramaId, speaker: '林雨' }),
    'nova',
  )
})

test('episode scene read bridge includes legacy scenes.episode_id links', () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧地铁站',
    time: '夜',
    prompt: '潮湿冷光地铁站',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneId = Number(sceneRes.lastInsertRowid)

  const scenes = listCanonicalEpisodeAssets({ episodeId, kind: 'scene' })
  assert.equal(scenes.length, 1)
  assert.equal(scenes[0].id, sceneId)
  assert.equal(scenes[0].location, '旧地铁站')
})

test('scene read bridge prefers canonical metadata time over legacy projection', () => {
  const { dramaId, ts } = seedDrama()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '雨巷',
    time: '旧投影时间',
    prompt: '潮湿雨巷',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneId = Number(sceneRes.lastInsertRowid)
  const identityRes = db.insert(schema.assetIdentities).values({
    dramaId,
    kind: 'scene',
    canonicalName: '雨巷',
    referenceName: '雨巷',
    scope: 'global',
    description: '潮湿雨巷',
    status: 'active',
    metadataJson: JSON.stringify({ time: 'canonical时间' }),
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const identityId = Number(identityRes.lastInsertRowid)
  db.insert(schema.assetLegacyLinks).values({
    assetIdentityId: identityId,
    legacyKind: 'scene',
    legacyId: sceneId,
    isPrimary: true,
    createdAt: ts,
  }).run()

  const scenes = listCanonicalDramaAssets({ dramaId, kind: 'scene' })
  assert.equal(scenes.length, 1)
  assert.equal(scenes[0].id, sceneId)
  assert.equal(scenes[0].time, 'canonical时间')
})
