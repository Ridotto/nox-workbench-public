import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-asset-library-projection-'))
process.env.DB_PATH = path.join(tempDir, 'asset-library-projection.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const charactersRoute = (await import('../src/routes/characters.js')).default
const { ASSET_LIBRARY_WRITE_BRIDGE_MODE_ENV } = await import('../src/services/asset-library-write-bridge.js')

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
    title: '资产库投影测试项目',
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

test('asset library projection maps legacy assets into read-only three-layer shape', async () => {
  const { dramaId, episodeId, ts } = seedDrama()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '女主',
    imageUrl: 'static/characters/linyu.png',
    selectedImageGenId: 101,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '旧仓库',
    time: '夜',
    prompt: '冷色仓库',
    isGlobal: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '怀表',
    prompt: '旧怀表',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)

  db.insert(schema.imageGenerations).values({
    id: 101,
    dramaId,
    characterId,
    imageType: 'character',
    label: '标准版',
    prompt: '林雨标准版',
    status: 'completed',
    localPath: 'static/images/linyu-v1.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    sceneId,
    storyboardNumber: 1,
    title: '开场',
    description: '林雨进入旧仓库',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()

  const customRefRes = db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '雨夜参考',
    category: 'custom_reference',
    type: 'image',
    localPath: 'static/refs/rain.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const customRefId = Number(customRefRes.lastInsertRowid)

  const response = await assetGovernanceRoute.request(`/library-projection?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const projection = body.data

  assert.equal(projection.mode, 'read_only_projection')
  assert.deepEqual(projection.target_tables_preview, [
    'asset_identities',
    'asset_versions',
    'asset_occurrences',
    'asset_legacy_links',
  ])
  assert.equal(projection.counts.identities, 4)
  assert.equal(projection.counts.legacy_links, 4)

  const characterIdentity = projection.identities.find((item: any) => item.preview_id === `preview:character:${characterId}`)
  assert.equal(characterIdentity.reference_name, '林雨')
  assert.equal(characterIdentity.scope, 'episode')

  const sceneIdentity = projection.identities.find((item: any) => item.preview_id === `preview:scene:${sceneId}`)
  assert.equal(sceneIdentity.scope, 'global')
  assert.equal(sceneIdentity.reference_name, '旧仓库（夜）')

  const characterVersion = projection.versions.find((item: any) => item.asset_identity_preview_id === characterIdentity.preview_id)
  assert.equal(characterVersion.image_generation_id, 101)
  assert.equal(characterVersion.is_current, true)
  assert.equal(characterVersion.local_path, 'static/images/linyu-v1.png')

  const storyboardOccurrences = projection.occurrences.filter((item: any) => item.storyboard_id === storyboardId)
  assert.equal(storyboardOccurrences.length, 3)
  assert.deepEqual(storyboardOccurrences.map((item: any) => item.role_in_scene).sort(), ['character', 'prop', 'scene'])

  const customRefOccurrence = projection.occurrences.find((item: any) => item.asset_identity_preview_id === `preview:custom_reference:${customRefId}`)
  assert.equal(customRefOccurrence.episode_id, episodeId)
  assert.equal(customRefOccurrence.storyboard_id, null)
})

test('asset library sync materializes projection into real asset library tables idempotently', async () => {
  const { dramaId, episodeId, ts } = seedDrama()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '女主',
    imageUrl: 'static/characters/linyu.png',
    selectedImageGenId: 201,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.imageGenerations).values({
    id: 201,
    dramaId,
    characterId,
    imageType: 'character',
    label: '标准版',
    prompt: '林雨标准版',
    status: 'completed',
    localPath: 'static/images/linyu-v1.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)
  const syncBody = await syncResponse.json() as any
  assert.equal(syncBody.data.mode, 'legacy_projection_sync')
  assert.equal(syncBody.data.persisted_counts.identities, 1)
  assert.equal(syncBody.data.persisted_counts.versions, 1)
  assert.equal(syncBody.data.persisted_counts.occurrences, 1)
  assert.equal(syncBody.data.persisted_counts.legacy_links, 1)

  const [identity] = db.select().from(schema.assetIdentities).all()
  assert.equal(identity.dramaId, dramaId)
  assert.equal(identity.kind, 'character')
  assert.equal(identity.canonicalName, '林雨')

  const [link] = db.select().from(schema.assetLegacyLinks).all()
  assert.equal(link.assetIdentityId, identity.id)
  assert.equal(link.legacyKind, 'character')
  assert.equal(link.legacyId, characterId)

  const [version] = db.select().from(schema.assetVersions).all()
  assert.equal(version.assetIdentityId, identity.id)
  assert.equal(version.imageGenerationId, 201)
  assert.equal(version.isCurrent, true)
  assert.equal(version.localPath, 'static/images/linyu-v1.png')

  const [occurrence] = db.select().from(schema.assetOccurrences).all()
  assert.equal(occurrence.assetIdentityId, identity.id)
  assert.equal(occurrence.assetVersionId, version.id)
  assert.equal(occurrence.episodeId, episodeId)

  const secondResponse = await assetGovernanceRoute.request(`/library-sync?drama_id=${dramaId}`, { method: 'POST' })
  assert.equal(secondResponse.status, 200)
  assert.equal(db.select().from(schema.assetIdentities).all().length, 1)
  assert.equal(db.select().from(schema.assetVersions).all().length, 1)
  assert.equal(db.select().from(schema.assetLegacyLinks).all().length, 1)
  assert.equal(db.select().from(schema.assetOccurrences).all().length, 1)
})

test('asset library projection uses explicit selected image generation before path fallback', async () => {
  const { dramaId, episodeId, ts } = seedDrama()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '女主',
    imageUrl: 'static/images/linyu-current.png',
    selectedImageGenId: 302,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  for (const id of [301, 302]) {
    db.insert(schema.imageGenerations).values({
      id,
      dramaId,
      characterId,
      imageType: 'character',
      label: `历史版本 ${id}`,
      prompt: `林雨版本 ${id}`,
      status: 'completed',
      localPath: 'static/images/linyu-current.png',
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }

  const response = await assetGovernanceRoute.request(`/library-projection?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const projectedVersions = body.data.versions
    .filter((item: any) => item.asset_identity_preview_id === `preview:character:${characterId}`)

  assert.deepEqual(
    projectedVersions.filter((item: any) => item.is_current).map((item: any) => item.image_generation_id),
    [302],
  )

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)

  const persistedCurrentVersions = db.select().from(schema.assetVersions).all()
    .filter(item => item.isCurrent)
  assert.deepEqual(
    persistedCurrentVersions.map(item => item.imageGenerationId),
    [302],
  )
})

test('asset library projection treats legacy scenes.episode_id as an episode occurrence', async () => {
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

  const response = await assetGovernanceRoute.request(`/library-projection?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const projection = body.data
  const occurrence = projection.occurrences.find((item: any) =>
    item.asset_identity_preview_id === `preview:scene:${sceneId}`
      && item.episode_id === episodeId
      && item.storyboard_id === null,
  )
  assert.ok(occurrence)
  assert.equal(occurrence.metadata_json.source, 'scenes.episode_id')

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)
  const [persistedOccurrence] = db.select().from(schema.assetOccurrences).all()
  assert.equal(persistedOccurrence.episodeId, episodeId)
  assert.equal(persistedOccurrence.storyboardId, null)
})

test('persisted asset library read returns real mode with linked episode and storyboard details', async () => {
  const { dramaId, episodeId, ts } = seedDrama()

  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '天台',
    time: '夜',
    prompt: '夜色天台，城市灯光背景',
    isGlobal: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneId = Number(sceneRes.lastInsertRowid)
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    sceneId,
    storyboardNumber: 3,
    title: '夜谈',
    description: '两人在天台对话',
    duration: 6,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)

  const response = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const library = body.data

  assert.equal(library.mode, 'persisted_asset_library')
  assert.equal(library.counts.identities, 1)
  assert.equal(library.counts.occurrences, 2)

  const identity = library.identities[0]
  assert.equal(identity.kind, 'scene')
  assert.equal(identity.scope, 'global')

  const links = library.legacy_links.filter((item: any) => item.asset_identity_preview_id === identity.preview_id)
  assert.equal(links.length, 1)
  assert.equal(links[0].legacy_kind, 'scene')
  assert.equal(links[0].legacy_id, sceneId)

  const occurrences = library.occurrences.filter((item: any) => item.asset_identity_preview_id === identity.preview_id)
  assert.equal(occurrences.length, 2)
  assert.equal(occurrences.some((item: any) => item.episode_id === episodeId && item.storyboard_id === null), true)
  assert.equal(occurrences.some((item: any) => item.storyboard_id === storyboardId && item.storyboard_number === 3), true)
})

test('persisted asset library read resolves occurrence version preview from current version', async () => {
  const { dramaId, episodeId, ts } = seedDrama()

  const identityRes = db.insert(schema.assetIdentities).values({
    dramaId,
    kind: 'character',
    canonicalName: '林雨',
    referenceName: '林雨',
    scope: 'global',
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetIdentityId = Number(identityRes.lastInsertRowid)

  const versionRes = db.insert(schema.assetVersions).values({
    assetIdentityId,
    label: '标准版',
    stateName: '标准版',
    imageUrl: 'static/images/linyu.png',
    isCurrent: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const assetVersionId = Number(versionRes.lastInsertRowid)

  db.insert(schema.assetOccurrences).values({
    assetIdentityId,
    episodeId,
    roleInScene: 'character',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  const occurrence = body.data.occurrences[0]

  assert.equal(occurrence.asset_version_id, assetVersionId)
  assert.equal(occurrence.asset_version_preview_id, `asset_version:${assetVersionId}`)
})

test('persisted asset library read stays in real mode even when synced drama has zero assets', async () => {
  const { dramaId } = seedDrama()

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)

  const response = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.equal(body.data.mode, 'persisted_asset_library')
  assert.deepEqual(body.data.counts, {
    identities: 0,
    versions: 0,
    occurrences: 0,
    legacy_links: 0,
  })
})

test('shadow write bridge syncs asset library after legacy character updates', async () => {
  const { dramaId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '旧名',
    description: '女主',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  process.env[ASSET_LIBRARY_WRITE_BRIDGE_MODE_ENV] = 'shadow'
  try {
    const response = await charactersRoute.request(`/${characterId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '新名' }),
    })
    assert.equal(response.status, 200)
  } finally {
    delete process.env[ASSET_LIBRARY_WRITE_BRIDGE_MODE_ENV]
  }

  const [identity] = db.select().from(schema.assetIdentities).all()
  assert.equal(identity.dramaId, dramaId)
  assert.equal(identity.kind, 'character')
  assert.equal(identity.canonicalName, '新名')

  const [link] = db.select().from(schema.assetLegacyLinks).all()
  assert.equal(link.assetIdentityId, identity.id)
  assert.equal(link.legacyKind, 'character')
  assert.equal(link.legacyId, characterId)
})

test('default maintenance creates the internal asset library after legacy writes', async () => {
  const { dramaId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '同步前旧名',
    description: '女主',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  const beforeSyncResponse = await charactersRoute.request(`/${characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '同步前新名' }),
  })
  assert.equal(beforeSyncResponse.status, 200)
  let [identity] = db.select().from(schema.assetIdentities).all()
  assert.equal(identity.dramaId, dramaId)
  assert.equal(identity.kind, 'character')
  assert.equal(identity.canonicalName, '同步前新名')

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)

  const afterSyncResponse = await charactersRoute.request(`/${characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '同步后维护名' }),
  })
  assert.equal(afterSyncResponse.status, 200)

  ;[identity] = db.select().from(schema.assetIdentities).all()
  assert.equal(identity.dramaId, dramaId)
  assert.equal(identity.kind, 'character')
  assert.equal(identity.canonicalName, '同步后维护名')
})

test('asset library projection is read-only and requires drama_id', async () => {
  const missingResponse = await assetGovernanceRoute.request('/library-projection')
  assert.equal(missingResponse.status, 400)

  const { dramaId } = seedDrama()
  const response = await assetGovernanceRoute.request(`/library-projection?drama_id=${dramaId}`)
  assert.equal(response.status, 200)
  const tables = db.select({
    name: schema.dramas.title,
  }).from(schema.dramas).all()
  assert.equal(tables.length, 1)
})

test('asset library projection and persisted reads reject deleted projects', async () => {
  const { dramaId, ts } = seedDrama()
  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResponse.status, 200)

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const projectionResponse = await assetGovernanceRoute.request(`/library-projection?drama_id=${dramaId}`)
  assert.equal(projectionResponse.status, 400)

  const persistedResponse = await assetGovernanceRoute.request(`/library?drama_id=${dramaId}`)
  assert.equal(persistedResponse.status, 400)
})
