import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-asset-library-admin-'))
process.env.DB_PATH = path.join(tempDir, 'asset-library-admin.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const customReferencesRoute = (await import('../src/routes/customReferences.js')).default
const charactersRoute = (await import('../src/routes/characters.js')).default
const dramasRoute = (await import('../src/routes/dramas.js')).default
const episodesRoute = (await import('../src/routes/episodes.js')).default
const propsRoute = (await import('../src/routes/props.js')).default
const scenesRoute = (await import('../src/routes/scenes.js')).default
const { assertUniqueReferenceName } = await import('../src/services/asset-reference-names.js')
const { recordAssetLibraryPendingConflict } = await import('../src/services/asset-library-admin.js')
const { ensureEpisodeStoryboardVersion } = await import('../src/services/storyboard-versions.js')

const JSON_HEADERS = { 'Content-Type': 'application/json' }

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.assets).run()
  db.delete(schema.imageGenerations).run()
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
    title: '资产库管理测试项目',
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

test('manual scope update persists on real asset identity and survives resync', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '女主',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.scope, 'episode')

  const patchResp = await assetGovernanceRoute.request(`/library/identities/${identity.id}/scope`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'global' }),
  })
  assert.equal(patchResp.status, 200)

  let [updatedIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identity.id)).all()
  assert.equal(updatedIdentity.scope, 'global')

  await syncDramaLibrary(dramaId)
  ;[updatedIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identity.id)).all()
  assert.equal(updatedIdentity.scope, 'global')
})

test('accepted alias candidates stay on the asset identity without rewriting legacy rows', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '女主',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()

  const candidateResp = await assetGovernanceRoute.request(`/library/identities/${identity.id}/alias-candidates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      alias_name: '女主',
      source: 'ai_extraction',
      episode_id: episodeId,
      confidence: 0.86,
    }),
  })
  assert.equal(candidateResp.status, 200)
  const candidateBody = await candidateResp.json() as any
  assert.deepEqual(candidateBody.data.aliases, [])
  assert.equal(candidateBody.data.alias_candidates[0].alias_name, '女主')
  assert.equal(candidateBody.data.alias_candidates[0].status, 'pending')

  const resolveResp = await assetGovernanceRoute.request(`/library/identities/${identity.id}/alias-candidates/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias_name: '女主', status: 'accepted' }),
  })
  assert.equal(resolveResp.status, 200)
  const resolveBody = await resolveResp.json() as any
  assert.deepEqual(resolveBody.data.aliases, ['女主'])
  assert.equal(resolveBody.data.alias_candidates[0].status, 'accepted')

  const [legacyCharacter] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(legacyCharacter.name, '林雨')
  assert.throws(() => {
    assertUniqueReferenceName({
      dramaId,
      refName: '女主',
      kind: 'prop',
    })
  }, /引用名「女主」已被角色占用/)

  await syncDramaLibrary(dramaId)
  const [resyncedIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identity.id)).all()
  const metadata = JSON.parse(resyncedIdentity.metadataJson || '{}')
  assert.deepEqual(metadata.aliases, ['女主'])
  assert.equal(metadata.alias_candidates[0].status, 'accepted')
})

test('pending keep-existing writes alias and clears the current episode pending tag', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: 'Hannah',
    description: '女主',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  recordAssetLibraryPendingConflict({
    dramaId,
    kind: 'character',
    legacyId: characterId,
    candidateName: 'Hanna',
    episodeId,
    reason: 'near_name_visual_conflict',
    evidence: {
      incoming_name: 'Hanna',
      incoming_description: '女主',
      incoming_appearance: '金发',
      incoming_personality: '坚决',
    },
  })

  const beforeResp = await episodesRoute.request(`/${episodeId}/characters`)
  assert.equal(beforeResp.status, 200)
  const beforeBody = await beforeResp.json() as any
  assert.equal(beforeBody.data[0].has_pending_conflict, true)
  assert.equal(beforeBody.data[0].pending_conflicts[0].candidate_name, 'Hanna')

  const resolveResp = await assetGovernanceRoute.request(`/episodes/${episodeId}/pending-conflicts/resolve`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      kind: 'character',
      legacy_id: characterId,
      candidate_name: 'Hanna',
      action: 'keep_existing',
    }),
  })
  assert.equal(resolveResp.status, 200)

  const afterResp = await episodesRoute.request(`/${episodeId}/characters`)
  assert.equal(afterResp.status, 200)
  const afterBody = await afterResp.json() as any
  assert.equal(afterBody.data[0].has_pending_conflict, undefined)

  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.deepEqual(metadata.aliases, ['Hanna'])
  assert.equal(metadata.alias_candidates[0].status, 'accepted')
})

test('pending split creates a new asset and unlinks the old one when no storyboard references need preserving', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: 'Hannah',
    description: '女主',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  recordAssetLibraryPendingConflict({
    dramaId,
    kind: 'character',
    legacyId: characterId,
    candidateName: 'Hanna',
    episodeId,
    reason: 'near_name_visual_conflict',
    evidence: {
      incoming_name: 'Hanna',
      incoming_role: '女主',
      incoming_description: '误拼写版本',
      incoming_appearance: '金发',
      incoming_personality: '坚决',
    },
  })

  const splitResp = await assetGovernanceRoute.request(`/episodes/${episodeId}/pending-conflicts/resolve`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      kind: 'character',
      legacy_id: characterId,
      candidate_name: 'Hanna',
      action: 'split_new',
    }),
  })
  assert.equal(splitResp.status, 200)
  const splitBody = await splitResp.json() as any
  assert.equal(splitBody.data.retained_existing_binding, false)

  const characters = db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId)).all()
  assert.deepEqual(characters.map((item) => item.name).sort(), ['Hanna(新资产)', 'Hannah'])

  const episodeLinks = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId)).all()
  assert.equal(episodeLinks.length, 1)
  const linkedCharacter = characters.find((item) => item.id === episodeLinks[0].characterId)
  assert.equal(linkedCharacter?.name, 'Hanna(新资产)')

  const listResp = await episodesRoute.request(`/${episodeId}/characters`)
  const listBody = await listResp.json() as any
  assert.equal(listBody.data.length, 1)
  assert.equal(listBody.data[0].name, 'Hanna(新资产)')
})

test('pending split retains existing episode binding when storyboard references still depend on the old asset', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: 'Hannah',
    description: '女主',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '镜头 1',
    description: '角色已被引用',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboardCharacters).values({
    storyboardId: Number(storyboardRes.lastInsertRowid),
    characterId,
  }).run()

  await syncDramaLibrary(dramaId)
  recordAssetLibraryPendingConflict({
    dramaId,
    kind: 'character',
    legacyId: characterId,
    candidateName: 'Hanna',
    episodeId,
    reason: 'near_name_visual_conflict',
    evidence: {
      incoming_name: 'Hanna',
      incoming_role: '配角',
      incoming_description: '疑似另一角色',
    },
  })

  const splitResp = await assetGovernanceRoute.request(`/episodes/${episodeId}/pending-conflicts/resolve`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: dramaId,
      kind: 'character',
      legacy_id: characterId,
      candidate_name: 'Hanna',
      action: 'split_new',
    }),
  })
  assert.equal(splitResp.status, 200)
  const splitBody = await splitResp.json() as any
  assert.equal(splitBody.data.retained_existing_binding, true)

  const characters = db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId)).all()
  assert.deepEqual(characters.map((item) => item.name).sort(), ['Hanna(新资产)', 'Hannah'])

  const episodeLinks = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId)).all()
  const linkedNames = episodeLinks
    .map((link) => characters.find((item) => item.id === link.characterId)?.name || '')
    .filter(Boolean)
    .sort()
  assert.deepEqual(linkedNames, ['Hanna(新资产)', 'Hannah'])
})

test('asset library management actions reject deleted projects', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  for (const name of ['林雨', '林雨-替身']) {
    const characterRes = db.insert(schema.characters).values({
      dramaId,
      name,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    db.insert(schema.episodeCharacters).values({
      episodeId,
      characterId: Number(characterRes.lastInsertRowid),
      createdAt: ts,
    }).run()
  }

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identities.length, 2)

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const scopeResponse = await assetGovernanceRoute.request(`/library/identities/${identities[0].id}/scope`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'global' }),
  })
  assert.equal(scopeResponse.status, 400)

  const mergePreviewResponse = await assetGovernanceRoute.request('/library/merge-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: identities[0].id,
      target_identity_id: identities[1].id,
    }),
  })
  assert.equal(mergePreviewResponse.status, 400)

  const mergeResponse = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: identities[0].id,
      target_identity_id: identities[1].id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResponse.status, 400)
})

test('asset merges require explicit same visual asset confirmation', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  for (const name of ['林雨', '林雨-定版']) {
    const characterRes = db.insert(schema.characters).values({
      dramaId,
      name,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    db.insert(schema.episodeCharacters).values({
      episodeId,
      characterId: Number(characterRes.lastInsertRowid),
      createdAt: ts,
    }).run()
  }

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find(item => item.canonicalName === '林雨')
  const targetIdentity = identities.find(item => item.canonicalName === '林雨-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResponse = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
    }),
  })

  assert.equal(mergeResponse.status, 400)
  const mergeBody = await mergeResponse.json() as { message: string }
  assert.match(mergeBody.message, /同一生产形象/)
})

test('scene creation validates episode drama and writes current episode occurrence', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '其他项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)
  const otherEpisodeRes = db.insert(schema.episodes).values({
    dramaId: otherDramaId,
    episodeNumber: 1,
    title: '其他第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherEpisodeId = Number(otherEpisodeRes.lastInsertRowid)

  const missingDramaResp = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, location: '无项目场景' }),
  })
  assert.equal(missingDramaResp.status, 400)

  const crossEpisodeResp = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: otherEpisodeId, location: '串项目场景' }),
  })
  assert.equal(crossEpisodeResp.status, 400)

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, otherDramaId))
    .run()
  const deletedDramaResp = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: otherDramaId, location: '已删除项目场景' }),
  })
  assert.equal(deletedDramaResp.status, 400)

  const createResp = await scenesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, location: '新建街角', time: '夜' }),
  })
  assert.equal(createResp.status, 201)
  const createBody = await createResp.json() as any
  const sceneId = createBody.data.id

  const [episodeScene] = db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.sceneId, sceneId)).all()
  assert.equal(episodeScene.episodeId, episodeId)

  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.kind, 'scene')
  const [occurrence] = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrence.episodeId, episodeId)
})

test('legacy character scene and prop deletes archive synced asset identities', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '待删除角色',
    description: '旧主表软删后不应留在真实资产库',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '待删除场景',
    time: '夜',
    prompt: '旧主表删除后不应留在真实资产库',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '待删除道具',
    type: '关键道具',
    description: '旧主表软删后不应留在真实资产库',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)

  let persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  let persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 3)

  const deleteCharacterResp = await charactersRoute.request(`/${characterId}`, { method: 'DELETE' })
  assert.equal(deleteCharacterResp.status, 200)
  const [deletedCharacter] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.ok(deletedCharacter.deletedAt)

  persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 2)
  assert.deepEqual(persistedBody.data.identities.map((item: any) => item.kind).sort(), ['prop', 'scene'])

  const deleteSceneResp = await scenesRoute.request(`/${sceneId}`, { method: 'DELETE' })
  assert.equal(deleteSceneResp.status, 200)
  const [deletedScene] = db.select().from(schema.scenes)
    .where(eq(schema.scenes.id, sceneId)).all()
  assert.ok(deletedScene.deletedAt)

  persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 1)
  assert.equal(persistedBody.data.identities[0].kind, 'prop')

  const deletePropResp = await propsRoute.request(`/${propId}`, { method: 'DELETE' })
  assert.equal(deletePropResp.status, 200)
  const [deletedProp] = db.select().from(schema.props)
    .where(eq(schema.props.id, propId)).all()
  assert.ok(deletedProp.deletedAt)

  const missingCharacterResp = await charactersRoute.request('/999999', { method: 'DELETE' })
  assert.equal(missingCharacterResp.status, 400)
  const missingSceneResp = await scenesRoute.request('/999999', { method: 'DELETE' })
  assert.equal(missingSceneResp.status, 400)
  const missingPropResp = await propsRoute.request('/999999', { method: 'DELETE' })
  assert.equal(missingPropResp.status, 400)

  persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 0)

  const archivedIdentities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(archivedIdentities.length, 3)
  assert.deepEqual(archivedIdentities.map(item => item.status).sort(), ['archived', 'archived', 'archived'])
})

test('custom reference soft delete archives synced asset identity', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const assetRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '可移除参考',
    category: 'custom_reference',
    type: 'image',
    localPath: 'static/refs/remove-me.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetId = Number(assetRes.lastInsertRowid)

  await syncDramaLibrary(dramaId)

  let persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  let persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 1)
  assert.equal(persistedBody.data.identities[0].kind, 'custom_reference')

  const deleteResp = await customReferencesRoute.request(`/${assetId}`, { method: 'DELETE', headers: JSON_HEADERS })
  assert.equal(deleteResp.status, 200)

  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  assert.ok(asset.deletedAt)

  persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 0)

  const [archivedIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(archivedIdentity.status, 'archived')
})

test('legacy drama character batch save maintains synced asset library', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '原角色名',
    description: '旧描述',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)

  const saveResp = await dramasRoute.request(`/${dramaId}/characters`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      characters: [
        { id: characterId, name: '改后角色名', description: '新描述' },
        { name: '新增角色', description: '批量保存新增' },
      ],
    }),
  })
  assert.equal(saveResp.status, 200)

  const persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  const persistedBody = await persistedResp.json() as any
  const names = new Set(persistedBody.data.identities.map((item: any) => item.canonical_name))
  assert.equal(names.size, 2)
  assert.ok(names.has('改后角色名'))
  assert.ok(names.has('新增角色'))
})

test('legacy drama character batch save rejects character ids from another drama without partial writes', async () => {
  const { dramaId, ts } = seedDrama()
  const other = seedDrama()
  const ownedRes = db.insert(schema.characters).values({
    dramaId,
    name: '本项目角色',
    description: '原描述',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const foreignRes = db.insert(schema.characters).values({
    dramaId: other.dramaId,
    name: '其他项目角色',
    description: '不能被当前项目改',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const ownedId = Number(ownedRes.lastInsertRowid)
  const foreignId = Number(foreignRes.lastInsertRowid)

  const saveResp = await dramasRoute.request(`/${dramaId}/characters`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      characters: [
        { id: ownedId, name: '不应半途写入', description: '不应被写入' },
        { id: foreignId, name: '串项目改名' },
      ],
    }),
  })

  assert.equal(saveResp.status, 400)
  const [owned] = db.select().from(schema.characters).where(eq(schema.characters.id, ownedId)).all()
  const [foreign] = db.select().from(schema.characters).where(eq(schema.characters.id, foreignId)).all()
  assert.equal(owned.name, '本项目角色')
  assert.equal(owned.description, '原描述')
  assert.equal(foreign.name, '其他项目角色')
})

test('legacy drama character batch save updates canonical target after merge', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '批量旧角色',
    description: '旧版本',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '批量角色定版',
    description: '定版',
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
  const sourceIdentity = identities.find(item => item.canonicalName === '批量旧角色')
  const targetIdentity = identities.find(item => item.canonicalName === '批量角色定版')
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

  const saveResp = await dramasRoute.request(`/${dramaId}/characters`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      characters: [
        { id: sourceId, name: '批量角色改名后定版', description: '从旧 id 写入' },
      ],
    }),
  })
  assert.equal(saveResp.status, 200)

  const [sourceChar] = db.select().from(schema.characters).where(eq(schema.characters.id, sourceId)).all()
  const [targetChar] = db.select().from(schema.characters).where(eq(schema.characters.id, targetId)).all()
  assert.equal(sourceChar.name, '批量旧角色')
  assert.equal(targetChar.name, '批量角色改名后定版')

  const persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  const persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 1)
  assert.equal(persistedBody.data.identities[0].canonical_name, '批量角色改名后定版')
})

test('merge preview and confirm move legacy links and survive later resync', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '女主版本A',
    imageUrl: 'static/characters/a.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-雨夜',
    description: '女主版本B',
    imageUrl: 'static/characters/b.png',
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
  const targetIdentity = identities.find(item => item.canonicalName === '林雨-雨夜')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const previewResp = await assetGovernanceRoute.request('/library/merge-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
    }),
  })
  assert.equal(previewResp.status, 200)
  const previewBody = await previewResp.json() as any
  assert.equal(previewBody.data.effect_preview.move_legacy_links, 1)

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

  let links = db.select().from(schema.assetLegacyLinks).all()
  assert.equal(links.filter(item => item.assetIdentityId === targetIdentity!.id).length, 2)
  let [archivedSource] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, sourceIdentity!.id)).all()
  assert.equal(archivedSource.status, 'archived')

  await syncDramaLibrary(dramaId)

  links = db.select().from(schema.assetLegacyLinks).all()
  assert.equal(links.filter(item => item.assetIdentityId === targetIdentity!.id).length, 2)
  ;[archivedSource] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, sourceIdentity!.id)).all()
  assert.equal(archivedSource.status, 'archived')

  const persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  const persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 1)
  assert.equal(persistedBody.data.counts.legacy_links, 2)
})

test('merge dedupes duplicate image generations and resync does not recreate removed version', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const imageGenerationRes = db.insert(schema.imageGenerations).values({
    dramaId,
    type: 'character',
    refId: 0,
    prompt: '同一角色参考图',
    status: 'completed',
    imageUrl: 'static/generated/shared.png',
    localPath: 'static/generated/shared.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sharedImageGenerationId = Number(imageGenerationRes.lastInsertRowid)

  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '顾川',
    description: '主角标准版',
    imageUrl: 'static/generated/shared.png',
    selectedImageGenId: sharedImageGenerationId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '顾川-夜戏',
    description: '主角夜戏版',
    imageUrl: 'static/generated/shared.png',
    selectedImageGenId: sharedImageGenerationId,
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
  const sourceIdentity = identities.find(item => item.canonicalName === '顾川')
  const targetIdentity = identities.find(item => item.canonicalName === '顾川-夜戏')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const previewResp = await assetGovernanceRoute.request('/library/merge-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
    }),
  })
  assert.equal(previewResp.status, 200)
  const previewBody = await previewResp.json() as any
  assert.deepEqual(previewBody.data.effect_preview.duplicate_image_generation_ids, [sharedImageGenerationId])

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

  let targetVersions = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, targetIdentity!.id)).all()
  assert.equal(targetVersions.filter(item => !item.deletedAt).length, 1)
  assert.equal(targetVersions.filter(item => !item.deletedAt)[0]?.imageGenerationId, sharedImageGenerationId)

  await syncDramaLibrary(dramaId)

  targetVersions = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, targetIdentity!.id)).all()
  assert.equal(targetVersions.filter(item => !item.deletedAt).length, 1)
  assert.equal(targetVersions.filter(item => !item.deletedAt)[0]?.imageGenerationId, sharedImageGenerationId)

  const persistedResp = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResp.status, 200)
  const persistedBody = await persistedResp.json() as any
  assert.equal(persistedBody.data.counts.identities, 1)
  assert.equal(persistedBody.data.counts.versions, 1)
})

test('episode, storyboard and drama reads collapse merged asset ids to canonical legacy ids', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '陈默',
    description: '角色旧版本',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '陈默-定版',
    description: '角色定版',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceId = Number(sourceRes.lastInsertRowid)
  const targetId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: targetId, createdAt: ts }).run()
  const sourceSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧营地',
    time: '夜',
    prompt: '旧营地夜景',
    imageUrl: 'static/scenes/old-camp.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '新营地',
    time: '夜',
    prompt: '新营地夜景',
    imageUrl: 'static/scenes/new-camp.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceSceneId = Number(sourceSceneRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: sourceSceneId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: targetSceneId, createdAt: ts }).run()
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    sceneId: sourceSceneId,
    storyboardNumber: 1,
    title: '角色出场',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId: sourceId }).run()
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId: targetId }).run()

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find(item => item.canonicalName === '陈默')
  const targetIdentity = identities.find(item => item.canonicalName === '陈默-定版')
  const sourceSceneIdentity = identities.find(item => item.canonicalName === '旧营地（夜）')
  const targetSceneIdentity = identities.find(item => item.canonicalName === '新营地（夜）')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)
  assert.ok(sourceSceneIdentity)
  assert.ok(targetSceneIdentity)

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
  const sceneMergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceSceneIdentity!.id,
      target_identity_id: targetSceneIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(sceneMergeResp.status, 200)

  const episodeCharactersResp = await episodesRoute.request(`/${episodeId}/characters`)
  assert.equal(episodeCharactersResp.status, 200)
  const episodeCharactersBody = await episodeCharactersResp.json() as any
  assert.equal(episodeCharactersBody.data.length, 1)
  assert.equal(episodeCharactersBody.data[0].id, targetId)
  assert.equal(episodeCharactersBody.data[0].name, '陈默-定版')

  const storyboardsResp = await episodesRoute.request(`/${episodeId}/storyboards`)
  assert.equal(storyboardsResp.status, 200)
  const storyboardsBody = await storyboardsResp.json() as any
  assert.equal(storyboardsBody.data.length, 1)
  assert.equal(storyboardsBody.data[0].scene_id, targetSceneId)
  assert.deepEqual(storyboardsBody.data[0].character_ids, [targetId])
  assert.equal(storyboardsBody.data[0].characters.length, 1)
  assert.equal(storyboardsBody.data[0].characters[0].id, targetId)

  const pipelineStatusResp = await episodesRoute.request(`/${episodeId}/pipeline-status`)
  assert.equal(pipelineStatusResp.status, 200)
  const pipelineStatusBody = await pipelineStatusResp.json() as any
  assert.equal(pipelineStatusBody.data.steps.extract_characters.count, 1)
  assert.equal(pipelineStatusBody.data.steps.extract_scenes.count, 1)

  const dramaDetailResp = await dramasRoute.request(`/${dramaId}`)
  assert.equal(dramaDetailResp.status, 200)
  const dramaDetailBody = await dramaDetailResp.json() as any
  assert.equal(dramaDetailBody.data.characters.length, 1)
  assert.equal(dramaDetailBody.data.characters[0].id, targetId)
  assert.equal(dramaDetailBody.data.scenes.length, 1)
  assert.equal(dramaDetailBody.data.scenes[0].id, targetSceneId)
})

test('legacy source asset edit routes update canonical primary rows after merge', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '旧角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '角色定版',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧场景',
    time: '夜',
    prompt: '旧场景 prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '场景定版',
    time: '夜',
    prompt: '场景定版 prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourcePropRes = db.insert(schema.props).values({
    dramaId,
    name: '旧道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetPropRes = db.insert(schema.props).values({
    dramaId,
    name: '道具定版',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const sourceCharId = Number(sourceCharRes.lastInsertRowid)
  const targetCharId = Number(targetCharRes.lastInsertRowid)
  const sourceSceneId = Number(sourceSceneRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)
  const sourcePropId = Number(sourcePropRes.lastInsertRowid)
  const targetPropId = Number(targetPropRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceCharId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: targetCharId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: sourceSceneId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: targetSceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId: sourcePropId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId: targetPropId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const mergePairs = [
    ['旧角色', '角色定版'],
    ['旧场景（夜）', '场景定版（夜）'],
    ['旧道具', '道具定版'],
  ] as const
  for (const [sourceName, targetName] of mergePairs) {
    const sourceIdentity = identities.find(item => item.canonicalName === sourceName)
    const targetIdentity = identities.find(item => item.canonicalName === targetName)
    assert.ok(sourceIdentity)
    assert.ok(targetIdentity)
    const response = await assetGovernanceRoute.request('/library/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drama_id: dramaId,
        source_identity_id: sourceIdentity!.id,
        target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
      }),
    })
    assert.equal(response.status, 200)
  }

  const charEditResp = await charactersRoute.request(`/${sourceCharId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '角色改名后定版', voice_style: 'nova' }),
  })
  assert.equal(charEditResp.status, 200)
  const sceneEditResp = await scenesRoute.request(`/${sourceSceneId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ location: '场景改名后定版', prompt: '新场景 prompt' }),
  })
  assert.equal(sceneEditResp.status, 200)
  const propEditResp = await propsRoute.request(`/${sourcePropId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '道具改名后定版', prompt: '新道具 prompt' }),
  })
  assert.equal(propEditResp.status, 200)

  const [sourceChar] = db.select().from(schema.characters).where(eq(schema.characters.id, sourceCharId)).all()
  const [targetChar] = db.select().from(schema.characters).where(eq(schema.characters.id, targetCharId)).all()
  const [sourceScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sourceSceneId)).all()
  const [targetScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, targetSceneId)).all()
  const [sourceProp] = db.select().from(schema.props).where(eq(schema.props.id, sourcePropId)).all()
  const [targetProp] = db.select().from(schema.props).where(eq(schema.props.id, targetPropId)).all()

  assert.equal(sourceChar.name, '旧角色')
  assert.equal(targetChar.name, '角色改名后定版')
  assert.equal(targetChar.voiceStyle, 'nova')
  assert.equal(sourceScene.location, '旧场景')
  assert.equal(targetScene.location, '场景改名后定版')
  assert.equal(targetScene.prompt, '新场景 prompt')
  assert.equal(sourceProp.name, '旧道具')
  assert.equal(targetProp.name, '道具改名后定版')
  assert.equal(targetProp.prompt, '新道具 prompt')

  const refreshedIdentities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.ok(refreshedIdentities.find(item => item.kind === 'character' && item.canonicalName === '角色改名后定版'))
  assert.ok(refreshedIdentities.find(item => item.kind === 'scene' && item.canonicalName === '场景改名后定版（夜）'))
  assert.ok(refreshedIdentities.find(item => item.kind === 'prop' && item.canonicalName === '道具改名后定版'))
})
