import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-current-generation-intent-'))
process.env.DB_PATH = path.join(tempDir, 'current-generation-intent.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const {
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const {
  applyImageGenerationToTarget,
  applyVideoGenerationToStoryboard,
} = await import('../src/services/generation-history.js')
const imagesRoute = (await import('../src/routes/images.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedStoryboardFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '当前生成意图测试项目',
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
    composedImage: 'static/images/current.png',
    selectedImageGenId: 100,
    videoUrl: 'static/videos/current.mp4',
    selectedVideoGenId: 200,
    composedVideoUrl: 'static/composed/current.mp4',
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
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)
  return { dramaId, episodeId, storyboardId, storyboardVersionId: version.id, ts }
}

test('automatic image completion keeps an older same-target generation as history only', () => {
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
  assert.equal(storyboard.composedImage, 'static/images/current.png')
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

test('automatic video completion keeps an older same-target generation as history only', () => {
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
  assert.equal(storyboard.videoUrl, 'static/videos/current.mp4')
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
