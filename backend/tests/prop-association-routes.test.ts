import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-prop-association-routes-'))
process.env.DB_PATH = path.join(tempDir, 'prop-association-routes.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const propsRoute = (await import('../src/routes/props.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodes).run()
  db.delete(schema.props).run()
  db.delete(schema.dramas).run()
})

function seedMergedPropFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '道具关联 canonical 测试',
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
  const episodeId = Number(episodeRes.lastInsertRowid)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  const sourceRes = db.insert(schema.props).values({
    dramaId,
    name: '旧怀表',
    type: '关键道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.props).values({
    dramaId,
    name: '旧怀表-定版',
    type: '关键道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourcePropId = Number(sourceRes.lastInsertRowid)
  const targetPropId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeProps).values({ episodeId, propId: sourcePropId, createdAt: ts }).run()

  return { dramaId, episodeId, storyboardId, sourcePropId, targetPropId }
}

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

function findPropIdentity(dramaId: number, canonicalName: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.kind === 'prop' && item.canonicalName === canonicalName)
  if (!identity) throw new Error(`Missing prop identity: ${canonicalName}`)
  return identity
}

async function mergeProps(dramaId: number, sourceName: string, targetName: string) {
  const source = findPropIdentity(dramaId, sourceName)
  const target = findPropIdentity(dramaId, targetName)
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

test('prop episode and storyboard association routes store canonical merged prop ids', async () => {
  const fixture = seedMergedPropFixture()
  await syncDramaLibrary(fixture.dramaId)
  await mergeProps(fixture.dramaId, '旧怀表', '旧怀表-定版')

  const episodeResponse = await propsRoute.request(`/episodes/${fixture.episodeId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prop_ids: [fixture.sourcePropId] }),
  })
  assert.equal(episodeResponse.status, 200)
  const episodeBody = await episodeResponse.json() as any
  assert.deepEqual(episodeBody.data.map((item: any) => item.id), [fixture.targetPropId])

  const episodeLinks = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, fixture.episodeId)).all()
  assert.deepEqual(episodeLinks.map(item => item.propId), [fixture.targetPropId])
  const targetIdentity = findPropIdentity(fixture.dramaId, '旧怀表-定版')
  let occurrences = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, targetIdentity.id)).all()
  assert.equal(occurrences.filter(item => item.episodeId === fixture.episodeId && !item.storyboardId).length, 1)
  assert.equal(occurrences.filter(item => item.storyboardId === fixture.storyboardId).length, 0)
  const unrelatedIdentityRes = db.insert(schema.assetIdentities).values({
    dramaId: fixture.dramaId,
    kind: 'custom_reference',
    canonicalName: '同镜头临时参考',
    referenceName: '同镜头临时参考',
    scope: 'episode',
    description: '不属于道具绑定的 occurrence',
    status: 'active',
    metadataJson: '{}',
    createdAt: now(),
    updatedAt: now(),
  }).run()
  const unrelatedIdentityId = Number(unrelatedIdentityRes.lastInsertRowid)
  const sceneIdentityRes = db.insert(schema.assetIdentities).values({
    dramaId: fixture.dramaId,
    kind: 'scene',
    canonicalName: '夜市',
    referenceName: '夜市',
    scope: 'episode',
    description: 'should survive prop-only storyboard sync',
    status: 'active',
    metadataJson: '{}',
    createdAt: now(),
    updatedAt: now(),
  }).run()
  const sceneIdentityId = Number(sceneIdentityRes.lastInsertRowid)
  const characterIdentityRes = db.insert(schema.assetIdentities).values({
    dramaId: fixture.dramaId,
    kind: 'character',
    canonicalName: '阿青',
    referenceName: '阿青',
    scope: 'episode',
    description: 'should survive prop-only storyboard sync',
    status: 'active',
    metadataJson: '{}',
    createdAt: now(),
    updatedAt: now(),
  }).run()
  const characterIdentityId = Number(characterIdentityRes.lastInsertRowid)
  db.insert(schema.assetOccurrences).values({
    assetIdentityId: unrelatedIdentityId,
    assetVersionId: null,
    episodeId: fixture.episodeId,
    storyboardId: fixture.storyboardId,
    roleInScene: 'custom_reference',
    notes: '',
    metadataJson: '{}',
    createdAt: now(),
    updatedAt: now(),
  }).run()
  for (const [identityId, roleInScene] of [
    [sceneIdentityId, 'scene'],
    [characterIdentityId, 'character'],
  ] as Array<[number, string]>) {
    db.insert(schema.assetOccurrences).values({
      assetIdentityId: identityId,
      assetVersionId: null,
      episodeId: fixture.episodeId,
      storyboardId: fixture.storyboardId,
      roleInScene,
      notes: '',
      metadataJson: '{}',
      createdAt: now(),
      updatedAt: now(),
    }).run()
  }

  const v1 = ensureEpisodeStoryboardVersion(fixture.episodeId)
  db.update(schema.storyboards)
    .set({
      composedImage: 'static/images/old-grid.png',
      selectedImageGenId: 101,
      videoUrl: 'static/videos/old-ai.mp4',
      selectedVideoGenId: 102,
      composedVideoUrl: 'static/composed/old.mp4',
      ttsAudioUrl: 'static/audio/current.mp3',
      subtitleUrl: 'static/subtitles/current.srt',
      updatedAt: now(),
    })
    .where(eq(schema.storyboards.id, fixture.storyboardId))
    .run()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId: fixture.episodeId,
    dramaId: fixture.dramaId,
    storyboardVersionId: v1.id,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/old.mp4',
    createdAt: now(),
    completedAt: now(),
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/old.mp4', updatedAt: now() })
    .where(eq(schema.episodes.id, fixture.episodeId))
    .run()

  const storyboardResponse = await propsRoute.request(`/storyboards/${fixture.storyboardId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prop_ids: [fixture.sourcePropId, fixture.targetPropId] }),
  })
  assert.equal(storyboardResponse.status, 200)
  const storyboardBody = await storyboardResponse.json() as any
  assert.deepEqual(storyboardBody.data.map((item: any) => item.id), [fixture.targetPropId])

  const storyboardLinks = db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, fixture.storyboardId)).all()
  assert.deepEqual(storyboardLinks.map(item => item.propId), [fixture.targetPropId])
  occurrences = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, targetIdentity.id)).all()
  assert.equal(occurrences.filter(item => item.episodeId === fixture.episodeId && !item.storyboardId).length, 1)
  assert.equal(occurrences.filter(item => item.storyboardId === fixture.storyboardId && item.roleInScene === 'prop').length, 1)
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(eq(schema.assetOccurrences.assetIdentityId, unrelatedIdentityId)).all().length,
    1,
  )
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(eq(schema.assetOccurrences.assetIdentityId, sceneIdentityId)).all().length,
    1,
  )
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(eq(schema.assetOccurrences.assetIdentityId, characterIdentityId)).all().length,
    1,
  )

  const [updatedStoryboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.storyboardId))
    .all()
  assert.equal(updatedStoryboard.composedImage, null)
  assert.equal(updatedStoryboard.selectedImageGenId, null)
  assert.equal(updatedStoryboard.videoUrl, null)
  assert.equal(updatedStoryboard.selectedVideoGenId, null)
  assert.equal(updatedStoryboard.composedVideoUrl, null)
  assert.equal(updatedStoryboard.ttsAudioUrl, 'static/audio/current.mp3')
  assert.equal(updatedStoryboard.subtitleUrl, 'static/subtitles/current.srt')
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid)))
    .all()
  assert.ok(merge.deletedAt)
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, fixture.episodeId))
    .all()
  assert.equal(episode.videoUrl, null)
})

test('prop episode unlink removes merged legacy aliases for the canonical prop', async () => {
  const fixture = seedMergedPropFixture()
  await syncDramaLibrary(fixture.dramaId)
  await mergeProps(fixture.dramaId, '旧怀表', '旧怀表-定版')

  const targetIdentity = findPropIdentity(fixture.dramaId, '旧怀表-定版')
  db.insert(schema.episodeProps).values({
    episodeId: fixture.episodeId,
    propId: fixture.targetPropId,
    createdAt: now(),
  }).run()

  const response = await propsRoute.request(`/${fixture.sourcePropId}/episodes/${fixture.episodeId}`, { method: 'DELETE' })
  assert.equal(response.status, 200)

  const episodeLinks = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, fixture.episodeId)).all()
  assert.equal(episodeLinks.some(item => (
    item.propId === fixture.sourcePropId || item.propId === fixture.targetPropId
  )), false)
  const occurrences = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, targetIdentity.id)).all()
  assert.equal(occurrences.filter(item => item.episodeId === fixture.episodeId && !item.storyboardId).length, 0)
})

test('prop storyboard association route rejects historical storyboard versions', async () => {
  const fixture = seedMergedPropFixture()
  const v1 = ensureEpisodeStoryboardVersion(fixture.episodeId)
  createEpisodeStoryboardVersion(fixture.episodeId, { sourceVersionId: v1.id, rebreakInstruction: '新版分镜' })

  const response = await propsRoute.request(`/storyboards/${fixture.storyboardId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prop_ids: [fixture.sourcePropId] }),
  })

  assert.equal(response.status, 400)
  assert.match(await response.text(), /历史分镜版本/)
  const links = db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, fixture.storyboardId)).all()
  assert.equal(links.length, 0)
})
