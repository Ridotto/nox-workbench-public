import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { and, eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-asset-scope-'))
process.env.DB_PATH = path.join(tempDir, 'asset-scope.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const assetsRoute = (await import('../src/routes/assets.js')).default
const charactersRoute = (await import('../src/routes/characters.js')).default
const scenesRoute = (await import('../src/routes/scenes.js')).default
const propsRoute = (await import('../src/routes/props.js')).default
const { listCanonicalDramaAssets } = await import('../src/services/asset-library-read-bridge.js')
const { recordAssetLibraryPendingConflict } = await import('../src/services/asset-library-admin.js')
const {
  createCanonicalCharacterAsset,
  createCanonicalSceneAsset,
  linkCanonicalCharacterToEpisode,
  linkCanonicalSceneToEpisode,
} = await import('../src/services/canonical-asset-service.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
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
    title: '资产范围测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return { dramaId: Number(dramaRes.lastInsertRowid), ts }
}

test('episode asset unlink removes only the current episode association', async () => {
  const { dramaId, ts } = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episode1Id = Number(ep1.lastInsertRowid)
  const episode2Id = Number(ep2.lastInsertRowid)
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '跨集角色',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId: episode1Id,
    location: '跨集场景',
    time: '夜',
    prompt: '跨集场景提示',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const propId = Number(db.insert(schema.props).values({
    dramaId,
    name: '跨集道具',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  for (const episodeId of [episode1Id, episode2Id]) {
    db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
    db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
    db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()
  }

  const characterResponse = await charactersRoute.request(`/${characterId}/episodes/${episode1Id}`, { method: 'DELETE' })
  const sceneResponse = await scenesRoute.request(`/${sceneId}/episodes/${episode1Id}`, { method: 'DELETE' })
  const propResponse = await propsRoute.request(`/${propId}/episodes/${episode1Id}`, { method: 'DELETE' })

  assert.equal(characterResponse.status, 200)
  assert.equal(sceneResponse.status, 200)
  assert.equal(propResponse.status, 200)

  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  assert.equal(character.deletedAt, null)
  assert.equal(scene.deletedAt, null)
  assert.equal(scene.episodeId, null)
  assert.equal(prop.deletedAt, null)

  assert.equal(db.select().from(schema.episodeCharacters).where(and(
    eq(schema.episodeCharacters.episodeId, episode1Id),
    eq(schema.episodeCharacters.characterId, characterId),
  )).all().length, 0)
  assert.equal(db.select().from(schema.episodeScenes).where(and(
    eq(schema.episodeScenes.episodeId, episode1Id),
    eq(schema.episodeScenes.sceneId, sceneId),
  )).all().length, 0)
  assert.equal(db.select().from(schema.episodeProps).where(and(
    eq(schema.episodeProps.episodeId, episode1Id),
    eq(schema.episodeProps.propId, propId),
  )).all().length, 0)

  assert.equal(db.select().from(schema.episodeCharacters).where(and(
    eq(schema.episodeCharacters.episodeId, episode2Id),
    eq(schema.episodeCharacters.characterId, characterId),
  )).all().length, 1)
  assert.equal(db.select().from(schema.episodeScenes).where(and(
    eq(schema.episodeScenes.episodeId, episode2Id),
    eq(schema.episodeScenes.sceneId, sceneId),
  )).all().length, 1)
  assert.equal(db.select().from(schema.episodeProps).where(and(
    eq(schema.episodeProps.episodeId, episode2Id),
    eq(schema.episodeProps.propId, propId),
  )).all().length, 1)
})

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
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

test('characters, scenes and props can be promoted to global scope without new asset tables', async () => {
  const { dramaId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '主角',
    imageUrl: 'static/characters/hero.png',
    localPath: 'static/characters/hero.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '健身房',
    time: '夜',
    prompt: '健身房夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '怀表',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)

  const characterResp = await charactersRoute.request(`/${characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_global: true }),
  })
  const sceneResp = await scenesRoute.request(`/${sceneId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_global: true }),
  })
  const propResp = await propsRoute.request(`/${propId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_global: true }),
  })

  assert.equal(characterResp.status, 200)
  assert.equal(sceneResp.status, 200)
  assert.equal(propResp.status, 200)

  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()

  assert.equal(character.isGlobal, true)
  assert.equal(scene.isGlobal, true)
  assert.equal(prop.isGlobal, true)
})

test('character auto-promotes to global after same card with current image appears in multiple episodes', async () => {
  const { dramaId, ts } = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episode1Id = Number(ep1.lastInsertRowid)
  const episode2Id = Number(ep2.lastInsertRowid)

  const created = createCanonicalCharacterAsset({
    dramaId,
    episodeId: episode1Id,
    name: '跨集主角',
    role: '主角',
    appearance: '固定形象',
    personality: '稳定',
    imageUrl: 'static/characters/hero.png',
    localPath: 'static/characters/hero.png',
    imageGenerationId: 101,
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })

  linkCanonicalCharacterToEpisode({
    characterId: created.id,
    episodeId: episode2Id,
    source: 'test_link',
  })

  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.scope, 'global')

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, created.id)).all()
  assert.equal(character.isGlobal, true)
})

test('scene auto-promotion stays episode-scoped when linked legacy scenes have conflicting times', async () => {
  const { dramaId, ts } = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episode1Id = Number(ep1.lastInsertRowid)
  const episode2Id = Number(ep2.lastInsertRowid)

  const created = createCanonicalSceneAsset({
    dramaId,
    episodeId: episode1Id,
    location: '公寓',
    time: '夜',
    prompt: '夜晚公寓',
    imageUrl: 'static/scenes/apartment.png',
    localPath: 'static/scenes/apartment.png',
    imageGenerationId: 301,
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })
  const [primaryLink] = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'scene'),
      eq(schema.assetLegacyLinks.legacyId, created.id),
    ))
    .all()
  assert.ok(primaryLink)

  const daySceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId: episode2Id,
    location: '公寓',
    time: '白天',
    prompt: '白天公寓',
    imageUrl: 'static/scenes/apartment.png',
    localPath: 'static/scenes/apartment.png',
    selectedImageGenId: 301,
    status: 'completed',
    isGlobal: false,
    isCustom: false,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.assetLegacyLinks).values({
    assetIdentityId: primaryLink.assetIdentityId,
    legacyKind: 'scene',
    legacyId: daySceneId,
    isPrimary: false,
    createdAt: ts,
  }).run()

  linkCanonicalSceneToEpisode({
    sceneId: created.id,
    episodeId: episode2Id,
    source: 'test_link',
  })

  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, primaryLink.assetIdentityId)).all()
  assert.equal(identity.scope, 'episode')

  const [scene] = db.select().from(schema.scenes)
    .where(eq(schema.scenes.id, created.id)).all()
  assert.equal(scene.isGlobal, false)
})

test('manual switch back to episode blocks later auto-promotion', async () => {
  const { dramaId, ts } = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep3 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 3,
    title: '第3集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episode1Id = Number(ep1.lastInsertRowid)
  const episode2Id = Number(ep2.lastInsertRowid)
  const episode3Id = Number(ep3.lastInsertRowid)

  const created = createCanonicalCharacterAsset({
    dramaId,
    episodeId: episode1Id,
    name: '手动覆盖主角',
    role: '主角',
    appearance: '固定形象',
    personality: '稳定',
    imageUrl: 'static/characters/manual-hero.png',
    localPath: 'static/characters/manual-hero.png',
    imageGenerationId: 201,
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })

  linkCanonicalCharacterToEpisode({
    characterId: created.id,
    episodeId: episode2Id,
    source: 'test_link',
  })

  let [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.scope, 'global')

  const switchResp = await charactersRoute.request(`/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_global: false }),
  })
  assert.equal(switchResp.status, 200)

  linkCanonicalCharacterToEpisode({
    characterId: created.id,
    episodeId: episode3Id,
    source: 'test_link',
  })

  ;[identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.scope, 'episode')
})

test('asset list routes filter active rows by drama in the database query', async () => {
  const { dramaId, ts } = seedDrama()
  const other = seedDrama()

  db.insert(schema.characters).values({
    dramaId,
    name: '本项目角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.characters).values({
    dramaId: other.dramaId,
    name: '其他项目角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.characters).values({
    dramaId,
    name: '已删除角色',
    createdAt: ts,
    updatedAt: ts,
    deletedAt: ts,
  }).run()

  db.insert(schema.scenes).values({
    dramaId,
    location: '本项目场景',
    time: '夜',
    prompt: '本项目场景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.scenes).values({
    dramaId: other.dramaId,
    location: '其他项目场景',
    time: '夜',
    prompt: '其他项目场景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.scenes).values({
    dramaId,
    location: '已删除场景',
    time: '夜',
    prompt: '已删除场景',
    createdAt: ts,
    updatedAt: ts,
    deletedAt: ts,
  }).run()

  db.insert(schema.props).values({
    dramaId,
    name: '本项目道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.props).values({
    dramaId: other.dramaId,
    name: '其他项目道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.props).values({
    dramaId,
    name: '已删除道具',
    createdAt: ts,
    updatedAt: ts,
    deletedAt: ts,
  }).run()

  const charactersResponse = await charactersRoute.request(`/?drama_id=${dramaId}`)
  const scenesResponse = await scenesRoute.request(`/?drama_id=${dramaId}`)
  const propsResponse = await propsRoute.request(`/?drama_id=${dramaId}`)

  assert.equal(charactersResponse.status, 200)
  assert.equal(scenesResponse.status, 200)
  assert.equal(propsResponse.status, 200)

  const charactersBody = await charactersResponse.json() as any
  const scenesBody = await scenesResponse.json() as any
  const propsBody = await propsResponse.json() as any

  assert.deepEqual(charactersBody.data.map((item: any) => item.name), ['本项目角色'])
  assert.deepEqual(scenesBody.data.map((item: any) => item.location), ['本项目场景'])
  assert.deepEqual(propsBody.data.map((item: any) => item.name), ['本项目道具'])
})

test('asset scope candidates suggest repeated episode assets without mutating scope', async () => {
  const { dramaId, ts } = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep40 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 40,
    title: '第40集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '主角',
    imageUrl: 'static/characters/hero.png',
    localPath: 'static/characters/hero.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const globalPropRes = db.insert(schema.props).values({
    dramaId,
    name: '已通用道具',
    isGlobal: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const duplicatePropA = db.insert(schema.props).values({
    dramaId,
    name: '怀表',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const duplicatePropB = db.insert(schema.props).values({
    dramaId,
    name: '怀表',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const characterId = Number(characterRes.lastInsertRowid)
  const globalPropId = Number(globalPropRes.lastInsertRowid)
  const duplicatePropAId = Number(duplicatePropA.lastInsertRowid)
  const duplicatePropBId = Number(duplicatePropB.lastInsertRowid)
  const episode1Id = Number(ep1.lastInsertRowid)
  const episode40Id = Number(ep40.lastInsertRowid)

  db.insert(schema.episodeCharacters).values({ episodeId: episode1Id, characterId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId: episode40Id, characterId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId: episode1Id, propId: globalPropId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId: episode40Id, propId: globalPropId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId: episode1Id, propId: duplicatePropAId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId: episode40Id, propId: duplicatePropBId, createdAt: ts }).run()

  const response = await assetsRoute.request(`/scope-candidates?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const candidates = body.data.candidates

  const characterCandidate = candidates.find((item: any) => item.kind === 'character' && item.id === characterId)
  assert.deepEqual(characterCandidate.episode_numbers, [1, 40])
  assert.equal(characterCandidate.reason, 'multi_episode_usage')

  const propCandidates = candidates.filter((item: any) => item.kind === 'prop' && item.name === '怀表')
  assert.equal(propCandidates.length, 2)
  assert.ok(propCandidates.every((item: any) => item.reason === 'duplicate_exact_name'))
  assert.ok(propCandidates.every((item: any) => item.duplicate_ids.length === 1))
  assert.equal(candidates.some((item: any) => item.kind === 'prop' && item.id === globalPropId), false)

  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.isGlobal, false)
})

test('asset scope candidates require a current image and skip pending conflicts', async () => {
  const { dramaId, ts } = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episode1Id = Number(ep1.lastInsertRowid)
  const episode2Id = Number(ep2.lastInsertRowid)

  const noImageCharacterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '没图角色',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const pendingCharacterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '待定角色',
    imageUrl: 'static/characters/pending.png',
    localPath: 'static/characters/pending.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const readyCharacterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '可通用角色',
    imageUrl: 'static/characters/ready.png',
    localPath: 'static/characters/ready.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  for (const episodeId of [episode1Id, episode2Id]) {
    db.insert(schema.episodeCharacters).values({ episodeId, characterId: noImageCharacterId, createdAt: ts }).run()
    db.insert(schema.episodeCharacters).values({ episodeId, characterId: pendingCharacterId, createdAt: ts }).run()
    db.insert(schema.episodeCharacters).values({ episodeId, characterId: readyCharacterId, createdAt: ts }).run()
  }
  await syncDramaLibrary(dramaId)
  recordAssetLibraryPendingConflict({
    dramaId,
    kind: 'character',
    legacyId: pendingCharacterId,
    candidateName: '待定角色分身',
    episodeId: episode1Id,
    reason: 'near_name_visual_conflict',
    evidence: { incoming_name: '待定角色分身' },
  })

  const response = await assetsRoute.request(`/scope-candidates?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const characterCandidates = body.data.candidates.filter((item: any) => item.kind === 'character')

  assert.deepEqual(characterCandidates.map((item: any) => item.id), [readyCharacterId])
  assert.equal(characterCandidates[0].name, '可通用角色')
})

test('duplicate scope candidate merge stays within drama and promotes canonical asset', async () => {
  const { dramaId, ts } = seedDrama()
  const other = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const duplicatePropA = db.insert(schema.props).values({
    dramaId,
    name: '怀表',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const duplicatePropB = db.insert(schema.props).values({
    dramaId,
    name: '怀表',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.props).values({
    dramaId: other.dramaId,
    name: '怀表',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const targetPropId = Number(duplicatePropA.lastInsertRowid)
  const sourcePropId = Number(duplicatePropB.lastInsertRowid)
  db.insert(schema.episodeProps).values({
    episodeId: Number(ep1.lastInsertRowid),
    propId: targetPropId,
    createdAt: ts,
  }).run()
  db.insert(schema.episodeProps).values({
    episodeId: Number(ep2.lastInsertRowid),
    propId: sourcePropId,
    createdAt: ts,
  }).run()

  const mergeResponse = await assetGovernanceRoute.request('/scope-candidates/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      kind: 'prop',
      target_legacy_id: targetPropId,
      source_legacy_ids: [sourcePropId],
      confirm_same_visual_asset: true,
      promote_to_global: true,
    }),
  })
  assert.equal(mergeResponse.status, 200)
  const mergeBody = await mergeResponse.json() as any
  assert.equal(mergeBody.data.merged_count, 1)
  assert.equal(mergeBody.data.target_legacy_id, targetPropId)
  assert.equal(mergeBody.data.scope, 'global')

  const canonicalProps = listCanonicalDramaAssets({ dramaId, kind: 'prop' })
  assert.equal(canonicalProps.length, 1)
  assert.equal(canonicalProps[0].id, targetPropId)
  assert.equal(canonicalProps[0].name, '怀表')
  assert.equal(canonicalProps[0].isGlobal, true)

  const otherCanonicalProps = listCanonicalDramaAssets({ dramaId: other.dramaId, kind: 'prop' })
  assert.equal(otherCanonicalProps.length, 1)
  assert.equal(otherCanonicalProps[0].name, '怀表')
  assert.equal(otherCanonicalProps[0].isGlobal, false)

  const scopeResponse = await assetGovernanceRoute.request(`/scope-candidates?drama_id=${dramaId}`)
  assert.equal(scopeResponse.status, 200)
  const scopeBody = await scopeResponse.json() as any
  assert.equal(scopeBody.data.candidates.some((item: any) => item.kind === 'prop' && item.name === '怀表'), false)
})

test('asset scope candidates collapse merged identities to canonical episode usage', async () => {
  const { dramaId, ts } = seedDrama()
  const ep1 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    imageUrl: 'static/characters/linyu-final.png',
    localPath: 'static/characters/linyu-final.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const sourceCharacterId = Number(sourceCharacterRes.lastInsertRowid)
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({
    episodeId: Number(ep1.lastInsertRowid),
    characterId: sourceCharacterId,
    createdAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({
    episodeId: Number(ep2.lastInsertRowid),
    characterId: sourceCharacterId,
    createdAt: ts,
  }).run()

  await syncDramaLibrary(dramaId)
  await mergeIdentity(dramaId, 'character', '林雨', '林雨-定版')

  const response = await assetsRoute.request(`/scope-candidates?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const candidates = body.data.candidates

  assert.equal(candidates.some((item: any) => item.id === sourceCharacterId), false)
  const characterCandidate = candidates.find((item: any) => item.kind === 'character' && item.id === targetCharacterId)
  assert.ok(characterCandidate)
  assert.equal(characterCandidate.name, '林雨-定版')
  assert.deepEqual(characterCandidate.episode_numbers, [1, 2])
  assert.equal(characterCandidate.reason, 'multi_episode_usage')
})

test('asset scope candidates reject deleted projects', async () => {
  const { dramaId, ts } = seedDrama()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const response = await assetsRoute.request(`/scope-candidates?drama_id=${dramaId}`)
  assert.equal(response.status, 400)
})
