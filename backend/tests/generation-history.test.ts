import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-generation-history-'))
process.env.DB_PATH = path.join(tempDir, 'generation-history.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const {
  applyImageGenerationToTarget,
  applyVideoGenerationToStoryboard,
} = await import('../src/services/generation-history.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const imagesRoute = (await import('../src/routes/images.js')).default
const videosRoute = (await import('../src/routes/videos.js')).default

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
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedStoryboardFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '生成历史测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    videoUrl: 'static/merged/old.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    composedImage: 'static/images/old.png',
    selectedImageGenId: 100,
    videoUrl: 'static/videos/old.mp4',
    selectedVideoGenId: 200,
    composedVideoUrl: 'static/composed/old.mp4',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/old.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, v1.id)
  return { dramaId, episodeId, storyboardId, storyboardVersionId: v1.id, ts }
}

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

function findAssetIdentity(dramaId: number, canonicalName: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.kind === 'character' && item.canonicalName === canonicalName)
  if (!identity) throw new Error(`Missing character identity: ${canonicalName}`)
  return identity
}

async function mergeCharacters(dramaId: number, sourceName: string, targetName: string) {
  const source = findAssetIdentity(dramaId, sourceName)
  const target = findAssetIdentity(dramaId, targetName)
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

test('image history selection keeps history rows and clears stale downstream video outputs', async () => {
  const { dramaId, storyboardId, ts } = seedStoryboardFixture()
  const firstRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'storyboard_2x3',
    prompt: 'first image',
    localPath: 'static/images/first.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'storyboard_2x3',
    prompt: 'second image',
    localPath: 'static/images/second.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const generationId = Number(firstRes.lastInsertRowid)

  const patchResp = await imagesRoute.request(`/${generationId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: '雨夜版' }),
  })
  assert.equal(patchResp.status, 200)

  const selectResp = await imagesRoute.request(`/${generationId}/select`, { method: 'POST' })
  assert.equal(selectResp.status, 200)

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.composedImage, 'static/images/first.png')
  assert.equal(storyboard.selectedImageGenId, generationId)
  assert.equal(storyboard.videoUrl, null)
  assert.equal(storyboard.selectedVideoGenId, null)
  assert.equal(storyboard.composedVideoUrl, null)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 2)
  const mergeHistory = db.select().from(schema.videoMerges).all()
  assert.equal(mergeHistory.length, 1)
  assert.ok(mergeHistory[0].deletedAt)

  const [generation] = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.id, generationId)).all()
  assert.equal(generation.label, '雨夜版')
})

test('automatic image completion keeps older same-target generations as history only', () => {
  const { dramaId, storyboardId, ts } = seedStoryboardFixture()
  const olderRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'storyboard_2x3',
    targetType: 'storyboard_legacy',
    prompt: 'older image intent',
    localPath: 'static/images/older.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'storyboard_2x3',
    targetType: 'storyboard_legacy',
    prompt: 'newer image intent',
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(
    () => applyImageGenerationToTarget(Number(olderRes.lastInsertRowid), { respectCurrentIntent: true }),
    /最新生成意图/,
  )

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.composedImage, 'static/images/old.png')
  assert.equal(storyboard.selectedImageGenId, 100)
})

test('automatic first-frame completion does not overwrite a newer manual frame edit', () => {
  const { dramaId, storyboardId, ts } = seedStoryboardFixture()
  const olderRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'first_frame',
    targetType: 'storyboard_legacy',
    prompt: 'older first frame intent',
    localPath: 'static/images/older-first-frame.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.storyboards)
    .set({
      firstFrameImage: 'static/images/manual-first-frame.png',
      updatedAt: new Date(Date.parse(ts) + 1000).toISOString(),
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  assert.throws(
    () => applyImageGenerationToTarget(Number(olderRes.lastInsertRowid), { respectCurrentIntent: true }),
    /最新生成意图/,
  )

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.firstFrameImage, 'static/images/manual-first-frame.png')
})

test('automatic last-frame completion does not overwrite a newer manual frame edit', () => {
  const { dramaId, storyboardId, ts } = seedStoryboardFixture()
  const olderRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'last_frame',
    targetType: 'storyboard_legacy',
    prompt: 'older last frame intent',
    localPath: 'static/images/older-last-frame.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.storyboards)
    .set({
      lastFrameImage: 'static/images/manual-last-frame.png',
      updatedAt: new Date(Date.parse(ts) + 1000).toISOString(),
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  assert.throws(
    () => applyImageGenerationToTarget(Number(olderRes.lastInsertRowid), { respectCurrentIntent: true }),
    /最新生成意图/,
  )

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.lastFrameImage, 'static/images/manual-last-frame.png')
})

test('manual image history selection can still choose an older generation', async () => {
  const { dramaId, storyboardId, ts } = seedStoryboardFixture()
  const olderRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'storyboard_2x3',
    targetType: 'storyboard_legacy',
    prompt: 'older selected image',
    localPath: 'static/images/older-selected.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    frameType: 'storyboard_2x3',
    targetType: 'storyboard_legacy',
    prompt: 'newer image history',
    localPath: 'static/images/newer-history.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const olderId = Number(olderRes.lastInsertRowid)

  const selectResp = await imagesRoute.request(`/${olderId}/select`, { method: 'POST' })
  assert.equal(selectResp.status, 200)

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.composedImage, 'static/images/older-selected.png')
  assert.equal(storyboard.selectedImageGenId, olderId)
})

test('merged character image history lists and selects through the canonical target', async () => {
  const { dramaId, episodeId, ts } = seedStoryboardFixture()
  const sourceCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceCharacterId = Number(sourceCharacterRes.lastInsertRowid)
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceCharacterId, createdAt: ts }).run()

  const generationRes = db.insert(schema.imageGenerations).values({
    dramaId,
    characterId: sourceCharacterId,
    prompt: 'source character image',
    status: 'completed',
    localPath: 'static/images/source-character.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const generationId = Number(generationRes.lastInsertRowid)

  await syncDramaLibrary(dramaId)
  await mergeCharacters(dramaId, '林雨', '林雨-定版')

  const listResp = await imagesRoute.request(`/?drama_id=${dramaId}`)
  assert.equal(listResp.status, 200)
  const listBody = await listResp.json() as any
  assert.equal(listBody.data[0].characterId, targetCharacterId)

  const selectResp = await imagesRoute.request(`/${generationId}/select`, { method: 'POST' })
  assert.equal(selectResp.status, 200)
  const selectBody = await selectResp.json() as any
  assert.equal(selectBody.data.target, 'character')
  assert.equal(selectBody.data.target_id, targetCharacterId)

  const [sourceCharacter] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, sourceCharacterId)).all()
  const [targetCharacter] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, targetCharacterId)).all()
  assert.equal(sourceCharacter.selectedImageGenId, null)
  assert.equal(sourceCharacter.imageUrl, null)
  assert.equal(targetCharacter.selectedImageGenId, generationId)
  assert.equal(targetCharacter.imageUrl, 'static/images/source-character.png')
  assert.equal(db.select().from(schema.imageGenerations).all().length, 1)

  const targetIdentity = findAssetIdentity(dramaId, '林雨-定版')
  const currentVersion = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, targetIdentity.id)).all()
    .find(item => item.isCurrent && !item.deletedAt)
  assert.equal(currentVersion?.imageGenerationId, generationId)
  assert.equal(currentVersion?.localPath, 'static/images/source-character.png')
})

test('image version label edits keep synced asset versions current', async () => {
  const { dramaId, episodeId, ts } = seedStoryboardFixture()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '主角',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    characterId,
    prompt: '标准版角色图',
    label: '标准版',
    status: 'completed',
    localPath: 'static/images/lin-yu-standard.png',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run()
  const generationId = Number(imageRes.lastInsertRowid)
  db.update(schema.characters)
    .set({
      imageUrl: 'static/images/lin-yu-standard.png',
      selectedImageGenId: generationId,
      updatedAt: ts,
    })
    .where(eq(schema.characters.id, characterId))
    .run()

  const syncResp = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(syncResp.status, 200)

  let [version] = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.imageGenerationId, generationId)).all()
  assert.equal(version.label, '标准版')

  const patchResp = await imagesRoute.request(`/${generationId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: '受伤版' }),
  })
  assert.equal(patchResp.status, 200)

  ;[version] = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.imageGenerationId, generationId)).all()
  assert.equal(version.label, '受伤版')
  assert.equal(version.stateName, '受伤版')
})

test('image history delete is rejected and kept in version lists', async () => {
  const { dramaId, storyboardId, ts } = seedStoryboardFixture()
  const imageRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    prompt: '不可删除图片版本',
    status: 'completed',
    localPath: 'static/images/keep-me.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const generationId = Number(imageRes.lastInsertRowid)

  const deleteResp = await imagesRoute.request(`/${generationId}`, { method: 'DELETE' })
  assert.equal(deleteResp.status, 400)
  const deleteBody = await deleteResp.json() as any
  assert.match(deleteBody.message, /已生成图片不删除/)

  const [record] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, generationId)).all()
  assert.ok(record)
  assert.equal(record.localPath, 'static/images/keep-me.png')

  const listResp = await imagesRoute.request(`/?storyboard_id=${storyboardId}`)
  assert.equal(listResp.status, 200)
  const listBody = await listResp.json() as any
  assert.equal(listBody.data.some((item: any) => item.id === generationId), true)
})

test('video history selection switches current shot video without deleting history rows', async () => {
  const { dramaId, storyboardId, storyboardVersionId, ts } = seedStoryboardFixture()
  const videoRes = db.insert(schema.videoGenerations).values({
	    storyboardId,
	    storyboardVersionId,
	    dramaId,
    prompt: 'selected video',
    localPath: 'static/videos/selected.mp4',
    status: 'completed',
    duration: 9,
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
	    storyboardId,
	    storyboardVersionId,
	    dramaId,
    prompt: 'alternate video',
    localPath: 'static/videos/alternate.mp4',
    status: 'completed',
    duration: 7,
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run()
  const generationId = Number(videoRes.lastInsertRowid)

  const selectResp = await videosRoute.request(`/${generationId}/select`, { method: 'POST' })
  assert.equal(selectResp.status, 200)

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.videoUrl, 'static/videos/selected.mp4')
  assert.equal(storyboard.selectedVideoGenId, generationId)
  assert.equal(storyboard.duration, 5)
  assert.equal(storyboard.videoDuration, 9)
  assert.equal(storyboard.composedVideoUrl, null)
  assert.equal(db.select().from(schema.videoGenerations).all().length, 2)
  const mergeHistory = db.select().from(schema.videoMerges).all()
  assert.equal(mergeHistory.length, 1)
  assert.ok(mergeHistory[0].deletedAt)
})

test('automatic video completion keeps older same-target generations as history only', () => {
  const { dramaId, storyboardId, storyboardVersionId, ts } = seedStoryboardFixture()
  const olderRes = db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    targetType: 'storyboard_legacy',
    prompt: 'older video intent',
    localPath: 'static/videos/older.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    targetType: 'storyboard_legacy',
    prompt: 'newer video intent',
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(
    () => applyVideoGenerationToStoryboard(Number(olderRes.lastInsertRowid), { respectCurrentIntent: true }),
    /最新生成意图/,
  )

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.videoUrl, 'static/videos/old.mp4')
  assert.equal(storyboard.selectedVideoGenId, 200)
})

test('automatic storyboard and shot-repair video completions share one current intent', () => {
  const { dramaId, storyboardId, storyboardVersionId, ts } = seedStoryboardFixture()
  db.update(schema.storyboards)
    .set({
      videoUrl: null,
      selectedVideoGenId: null,
      composedVideoUrl: null,
      updatedAt: ts,
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  const primaryRes = db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    targetType: 'storyboard_legacy',
    prompt: 'primary video intent',
    localPath: 'static/videos/primary.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const repairRes = db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    targetType: 'shot_repair',
    prompt: 'newer repair intent',
    localPath: 'static/videos/repair.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(
    () => applyVideoGenerationToStoryboard(Number(primaryRes.lastInsertRowid), { respectCurrentIntent: true }),
    /最新生成意图/,
  )
  assert.doesNotThrow(
    () => applyVideoGenerationToStoryboard(Number(repairRes.lastInsertRowid), { respectCurrentIntent: true }),
  )

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.videoUrl, 'static/videos/repair.mp4')
  assert.equal(storyboard.selectedVideoGenId, Number(repairRes.lastInsertRowid))
})

test('image and video history selection refuse historical storyboard versions', async () => {
  const { dramaId, episodeId, storyboardId: v1ShotId, ts } = seedStoryboardFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '改成新版本' })
  lockEpisodeStoryboardVersion(episodeId, v2.id)

  const v2ShotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v2ShotId = Number(v2ShotRes.lastInsertRowid)

  const v1ImageRes = db.insert(schema.imageGenerations).values({
    storyboardId: v1ShotId,
    dramaId,
    prompt: 'v1 image',
    localPath: 'static/images/v1.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
	  const v1VideoRes = db.insert(schema.videoGenerations).values({
	    storyboardId: v1ShotId,
	    storyboardVersionId: v1.id,
	    dramaId,
    prompt: 'v1 video',
    localPath: 'static/videos/v1.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const imageResp = await imagesRoute.request(`/${Number(v1ImageRes.lastInsertRowid)}/select`, { method: 'POST' })
  assert.equal(imageResp.status, 400)
  const imageBody = await imageResp.json() as any
  assert.match(imageBody.message, /历史分镜版本 V1 为只读/)

  const videoResp = await videosRoute.request(`/${Number(v1VideoRes.lastInsertRowid)}/select`, { method: 'POST' })
  assert.equal(videoResp.status, 400)
  const videoBody = await videoResp.json() as any
  assert.match(videoBody.message, /历史分镜版本 V1 为只读/)

  let [v1Shot] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, v1ShotId)).all()
  assert.equal(v1Shot.composedImage, 'static/images/old.png')
  assert.equal(v1Shot.videoUrl, 'static/videos/old.mp4')

  const v2ImageRes = db.insert(schema.imageGenerations).values({
    storyboardId: v2ShotId,
    dramaId,
    prompt: 'v2 image',
    localPath: 'static/images/v2.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v2ImageResp = await imagesRoute.request(`/${Number(v2ImageRes.lastInsertRowid)}/select`, { method: 'POST' })
  assert.equal(v2ImageResp.status, 200)

	  const v2VideoRes = db.insert(schema.videoGenerations).values({
	    storyboardId: v2ShotId,
	    storyboardVersionId: v2.id,
	    dramaId,
    prompt: 'v2 video',
    localPath: 'static/videos/v2.mp4',
    status: 'completed',
    duration: 6,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v2VideoResp = await videosRoute.request(`/${Number(v2VideoRes.lastInsertRowid)}/select`, { method: 'POST' })
  assert.equal(v2VideoResp.status, 200)

  const [v2Shot] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, v2ShotId)).all()
  assert.equal(v2Shot.composedImage, 'static/images/v2.png')
  assert.equal(v2Shot.videoUrl, 'static/videos/v2.mp4')
  assert.equal(v2Shot.selectedImageGenId, Number(v2ImageRes.lastInsertRowid))
  assert.equal(v2Shot.selectedVideoGenId, Number(v2VideoRes.lastInsertRowid))

  ;[v1Shot] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, v1ShotId)).all()
  assert.equal(v1Shot.composedImage, 'static/images/old.png')
  assert.equal(v1Shot.videoUrl, 'static/videos/old.mp4')
})

test('generation apply keeps stale storyboard-version results as history without writing current shot', () => {
  const { dramaId, episodeId, storyboardId: v1ShotId, ts } = seedStoryboardFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '切到新版本' })

  const imageRes = db.insert(schema.imageGenerations).values({
    storyboardId: v1ShotId,
    dramaId,
    prompt: 'late historical image',
    localPath: 'static/images/late-historical.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
	  const videoRes = db.insert(schema.videoGenerations).values({
	    storyboardId: v1ShotId,
	    storyboardVersionId: v1.id,
	    dramaId,
    prompt: 'late historical video',
    localPath: 'static/videos/late-historical.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(
    () => applyImageGenerationToTarget(Number(imageRes.lastInsertRowid)),
    /目标镜头已不再是当前分镜版本/,
  )
  assert.throws(
    () => applyVideoGenerationToStoryboard(Number(videoRes.lastInsertRowid)),
    /目标镜头已不再是当前分镜版本/,
  )

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, v1ShotId)).all()
  assert.equal(storyboard.composedImage, 'static/images/old.png')
  assert.equal(storyboard.videoUrl, 'static/videos/old.mp4')
  assert.equal(storyboard.selectedImageGenId, 100)
  assert.equal(storyboard.selectedVideoGenId, 200)
})

test('late storyboard generation results do not write back after the shot is removed', () => {
  const { dramaId, storyboardId, storyboardVersionId, ts } = seedStoryboardFixture()
  const imageRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'late deleted shot image',
    localPath: 'static/images/late-deleted-shot.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
	  const videoRes = db.insert(schema.videoGenerations).values({
	    storyboardId,
	    storyboardVersionId,
	    dramaId,
    prompt: 'late deleted shot video',
    localPath: 'static/videos/late-deleted-shot.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.delete(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).run()

  assert.throws(
    () => applyImageGenerationToTarget(Number(imageRes.lastInsertRowid)),
    /目标镜头已不再是当前分镜版本/,
  )
  assert.throws(
    () => applyVideoGenerationToStoryboard(Number(videoRes.lastInsertRowid)),
    /目标镜头已不再是当前分镜版本/,
  )

  const [imageRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, Number(imageRes.lastInsertRowid))).all()
  const [videoRecord] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, Number(videoRes.lastInsertRowid))).all()
  assert.equal(imageRecord.localPath, 'static/images/late-deleted-shot.png')
  assert.equal(videoRecord.localPath, 'static/videos/late-deleted-shot.mp4')
})

test('late storyboard generation results do not write back after the project is deleted', () => {
  const { dramaId, storyboardId, storyboardVersionId, ts } = seedStoryboardFixture()
  const imageRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'late deleted project image',
    localPath: 'static/images/late-deleted-project.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
	  const videoRes = db.insert(schema.videoGenerations).values({
	    storyboardId,
	    storyboardVersionId,
	    dramaId,
    prompt: 'late deleted project video',
    localPath: 'static/videos/late-deleted-project.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.throws(
    () => applyImageGenerationToTarget(Number(imageRes.lastInsertRowid)),
    /目标镜头已不再是当前分镜版本/,
  )
  assert.throws(
    () => applyVideoGenerationToStoryboard(Number(videoRes.lastInsertRowid)),
    /目标镜头已不再是当前分镜版本/,
  )

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.composedImage, 'static/images/old.png')
  assert.equal(storyboard.videoUrl, 'static/videos/old.mp4')
})

test('storyboard history selection refuses cross-drama generation records', async () => {
  const first = seedStoryboardFixture()
  const second = seedStoryboardFixture()

  const imageRes = db.insert(schema.imageGenerations).values({
    storyboardId: first.storyboardId,
    dramaId: second.dramaId,
    prompt: 'wrong drama image',
    localPath: 'static/images/wrong-drama.png',
    status: 'completed',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()
	  const videoRes = db.insert(schema.videoGenerations).values({
	    storyboardId: first.storyboardId,
	    storyboardVersionId: first.storyboardVersionId,
	    dramaId: second.dramaId,
    prompt: 'wrong drama video',
    localPath: 'static/videos/wrong-drama.mp4',
    status: 'completed',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()

  const imageResp = await imagesRoute.request(`/${Number(imageRes.lastInsertRowid)}/select`, { method: 'POST' })
  assert.equal(imageResp.status, 400)
  const imageBody = await imageResp.json() as any
  assert.match(imageBody.message, /does not belong to this storyboard drama/)

  const videoResp = await videosRoute.request(`/${Number(videoRes.lastInsertRowid)}/select`, { method: 'POST' })
  assert.equal(videoResp.status, 400)
  const videoBody = await videoResp.json() as any
  assert.match(videoBody.message, /does not belong to this storyboard drama/)

  const imageListResp = await imagesRoute.request(`/?storyboard_id=${first.storyboardId}`)
  assert.equal(imageListResp.status, 200)
  const imageListBody = await imageListResp.json() as any
  assert.equal(imageListBody.data.some((item: any) => item.id === Number(imageRes.lastInsertRowid)), false)

  const videoListResp = await videosRoute.request(`/?storyboard_id=${first.storyboardId}`)
  assert.equal(videoListResp.status, 200)
  const videoListBody = await videoListResp.json() as any
  assert.equal(videoListBody.data.some((item: any) => item.id === Number(videoRes.lastInsertRowid)), false)

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, first.storyboardId)).all()
  assert.equal(storyboard.composedImage, 'static/images/old.png')
  assert.equal(storyboard.videoUrl, 'static/videos/old.mp4')
})

test('async generation target apply refuses cross-drama dirty records', () => {
  const first = seedStoryboardFixture()
  const second = seedStoryboardFixture()
  const characterRes = db.insert(schema.characters).values({
    dramaId: first.dramaId,
    name: '第一项目角色',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  const imageStoryboardRes = db.insert(schema.imageGenerations).values({
    storyboardId: first.storyboardId,
    dramaId: second.dramaId,
    prompt: 'wrong storyboard drama image',
    localPath: 'static/images/wrong-storyboard-drama.png',
    status: 'completed',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()
  assert.throws(
    () => applyImageGenerationToTarget(Number(imageStoryboardRes.lastInsertRowid)),
    /Image generation does not belong to this storyboard drama/,
  )

  const imageCharacterRes = db.insert(schema.imageGenerations).values({
    characterId,
    dramaId: second.dramaId,
    prompt: 'wrong character drama image',
    localPath: 'static/images/wrong-character-drama.png',
    status: 'completed',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()
  assert.throws(
    () => applyImageGenerationToTarget(Number(imageCharacterRes.lastInsertRowid)),
    /Image generation does not belong to this character drama/,
  )

  const videoRes = db.insert(schema.videoGenerations).values({
    storyboardId: first.storyboardId,
    storyboardVersionId: first.storyboardVersionId,
    dramaId: second.dramaId,
    prompt: 'wrong storyboard drama video',
    localPath: 'static/videos/wrong-storyboard-drama.mp4',
    status: 'completed',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()
  assert.throws(
    () => applyVideoGenerationToStoryboard(Number(videoRes.lastInsertRowid)),
    /Video generation does not belong to this storyboard drama/,
  )

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, first.storyboardId)).all()
  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(storyboard.composedImage, 'static/images/old.png')
  assert.equal(storyboard.videoUrl, 'static/videos/old.mp4')
  assert.equal(character.imageUrl, null)
  assert.equal(character.selectedImageGenId, null)
})

test('late asset image results do not write back to deleted assets', () => {
  const { dramaId, ts } = seedStoryboardFixture()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '已移除角色',
    deletedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '已移除场景',
    time: '夜晚',
    prompt: '已移除场景提示词',
    deletedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '已移除道具',
    deletedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)

  const characterImageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    characterId,
    prompt: 'late deleted character image',
    localPath: 'static/images/deleted-character.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneImageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    sceneId,
    prompt: 'late deleted scene image',
    localPath: 'static/images/deleted-scene.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propImageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    propId,
    prompt: 'late deleted prop image',
    localPath: 'static/images/deleted-prop.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  for (const generationId of [
    Number(characterImageRes.lastInsertRowid),
    Number(sceneImageRes.lastInsertRowid),
    Number(propImageRes.lastInsertRowid),
  ]) {
    assert.throws(
      () => applyImageGenerationToTarget(generationId),
      /目标资产已删除/,
    )
  }

  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  assert.equal(character.imageUrl, null)
  assert.equal(character.selectedImageGenId, null)
  assert.equal(scene.imageUrl, null)
  assert.equal(scene.selectedImageGenId, null)
  assert.equal(prop.imageUrl, null)
  assert.equal(prop.selectedImageGenId, null)
})

test('late asset image results do not write back after the project is deleted', () => {
  const { dramaId, ts } = seedStoryboardFixture()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '项目删除后的角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '项目删除后的场景',
    time: '夜晚',
    prompt: '项目删除后的场景提示词',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '项目删除后的道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)

  const characterImageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    characterId,
    prompt: 'late deleted project character image',
    localPath: 'static/images/deleted-project-character.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneImageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    sceneId,
    prompt: 'late deleted project scene image',
    localPath: 'static/images/deleted-project-scene.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propImageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    propId,
    prompt: 'late deleted project prop image',
    localPath: 'static/images/deleted-project-prop.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  for (const generationId of [
    Number(characterImageRes.lastInsertRowid),
    Number(sceneImageRes.lastInsertRowid),
    Number(propImageRes.lastInsertRowid),
  ]) {
    assert.throws(
      () => applyImageGenerationToTarget(generationId),
      /目标资产已删除/,
    )
  }

  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  const [scene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  assert.equal(character.imageUrl, null)
  assert.equal(character.selectedImageGenId, null)
  assert.equal(scene.imageUrl, null)
  assert.equal(scene.selectedImageGenId, null)
  assert.equal(prop.imageUrl, null)
  assert.equal(prop.selectedImageGenId, null)
})

test('image and video history lists filter by drama and storyboard while keeping retained video rows visible', async () => {
  const first = seedStoryboardFixture()
  const second = seedStoryboardFixture()

  db.insert(schema.imageGenerations).values({
    storyboardId: first.storyboardId,
    dramaId: first.dramaId,
    prompt: 'first drama image',
    status: 'completed',
    localPath: 'static/images/first-drama.png',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()
  db.insert(schema.imageGenerations).values({
    storyboardId: second.storyboardId,
    dramaId: second.dramaId,
    prompt: 'second drama image',
    status: 'completed',
    localPath: 'static/images/second-drama.png',
    createdAt: second.ts,
    updatedAt: second.ts,
  }).run()

  db.insert(schema.videoGenerations).values({
    storyboardId: first.storyboardId,
    storyboardVersionId: first.storyboardVersionId,
    dramaId: first.dramaId,
    prompt: 'first drama video',
    status: 'completed',
    localPath: 'static/videos/first-drama.mp4',
    createdAt: first.ts,
    updatedAt: first.ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId: first.storyboardId,
    storyboardVersionId: first.storyboardVersionId,
    dramaId: first.dramaId,
    prompt: 'deleted first drama video',
    status: 'completed',
    localPath: 'static/videos/deleted-first-drama.mp4',
    createdAt: first.ts,
    updatedAt: first.ts,
    deletedAt: first.ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId: second.storyboardId,
    storyboardVersionId: second.storyboardVersionId,
    dramaId: second.dramaId,
    prompt: 'second drama video',
    status: 'completed',
    localPath: 'static/videos/second-drama.mp4',
    createdAt: second.ts,
    updatedAt: second.ts,
  }).run()

  const imagesByDrama = await imagesRoute.request(`/?drama_id=${first.dramaId}`)
  const imagesByStoryboard = await imagesRoute.request(`/?storyboard_id=${first.storyboardId}`)
  const videosByDrama = await videosRoute.request(`/?drama_id=${first.dramaId}`)
  const videosByStoryboard = await videosRoute.request(`/?storyboard_id=${first.storyboardId}`)

  assert.equal(imagesByDrama.status, 200)
  assert.equal(imagesByStoryboard.status, 200)
  assert.equal(videosByDrama.status, 200)
  assert.equal(videosByStoryboard.status, 200)

  const imagesByDramaBody = await imagesByDrama.json() as any
  const imagesByStoryboardBody = await imagesByStoryboard.json() as any
  const videosByDramaBody = await videosByDrama.json() as any
  const videosByStoryboardBody = await videosByStoryboard.json() as any

  assert.deepEqual(imagesByDramaBody.data.map((item: any) => item.prompt), ['first drama image'])
  assert.deepEqual(imagesByStoryboardBody.data.map((item: any) => item.prompt), ['first drama image'])
  assert.deepEqual(videosByDramaBody.data.map((item: any) => item.prompt), ['deleted first drama video', 'first drama video'])
  assert.deepEqual(videosByStoryboardBody.data.map((item: any) => item.prompt), ['deleted first drama video', 'first drama video'])
})

test('image and video history routes reject deleted projects while retaining rows', async () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId, ts } = seedStoryboardFixture()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '删除项目角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  const imageRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'deleted project image',
    status: 'completed',
    localPath: 'static/images/deleted-project.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const imageId = Number(imageRes.lastInsertRowid)
  const videoRes = db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    prompt: 'deleted project video',
    status: 'completed',
    localPath: 'static/videos/deleted-project.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const videoId = Number(videoRes.lastInsertRowid)

  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const imageGetResp = await imagesRoute.request(`/${imageId}`)
  assert.equal(imageGetResp.status, 400)

  const imagePatchResp = await imagesRoute.request(`/${imageId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: '不应写入' }),
  })
  assert.equal(imagePatchResp.status, 400)

  const imageSelectResp = await imagesRoute.request(`/${imageId}/select`, { method: 'POST' })
  assert.equal(imageSelectResp.status, 400)

  const imagesByDramaResp = await imagesRoute.request(`/?drama_id=${dramaId}`)
  assert.equal(imagesByDramaResp.status, 400)

  const imagesByStoryboardResp = await imagesRoute.request(`/?storyboard_id=${storyboardId}`)
  assert.equal(imagesByStoryboardResp.status, 400)

  const imageGenerateResp = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: dramaId,
      prompt: '删除项目不应生成图片',
    }),
  })
  assert.equal(imageGenerateResp.status, 400)

  const directImageGenerateResp = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      character_id: characterId,
      prompt: '删除项目角色不应生成图片',
    }),
  })
  assert.equal(directImageGenerateResp.status, 400)

  const videoGetResp = await videosRoute.request(`/${videoId}`)
  assert.equal(videoGetResp.status, 400)

  const videoSelectResp = await videosRoute.request(`/${videoId}/select`, { method: 'POST' })
  assert.equal(videoSelectResp.status, 400)

  const videosByDramaResp = await videosRoute.request(`/?drama_id=${dramaId}`)
  assert.equal(videosByDramaResp.status, 400)

  const videosByStoryboardResp = await videosRoute.request(`/?storyboard_id=${storyboardId}`)
  assert.equal(videosByStoryboardResp.status, 400)

  const videoGenerateResp = await videosRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: dramaId,
      prompt: '删除项目不应生成视频',
    }),
  })
  assert.equal(videoGenerateResp.status, 400)

  const [image] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, imageId)).all()
  const [video] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, videoId)).all()
  assert.equal(image.localPath, 'static/images/deleted-project.png')
  assert.equal(image.label, null)
  assert.equal(video.localPath, 'static/videos/deleted-project.mp4')
})

test('video history delete is rejected and kept in version lists', async () => {
  const { dramaId, storyboardId, storyboardVersionId, ts } = seedStoryboardFixture()
  const videoRes = db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    prompt: '可隐藏视频版本',
    status: 'completed',
    localPath: 'static/videos/hide-me.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const generationId = Number(videoRes.lastInsertRowid)

  const deleteResp = await videosRoute.request(`/${generationId}`, { method: 'DELETE' })
  assert.equal(deleteResp.status, 400)
  const deleteBody = await deleteResp.json() as any
  assert.match(deleteBody.message, /已生成视频不删除/)

  const [record] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, generationId)).all()
  assert.equal(record.deletedAt, null)
  assert.equal(record.localPath, 'static/videos/hide-me.mp4')

  const listResp = await videosRoute.request(`/?storyboard_id=${storyboardId}`)
  assert.equal(listResp.status, 200)
  const listBody = await listResp.json() as any
  assert.equal(listBody.data.some((item: any) => item.id === generationId), true)
})
