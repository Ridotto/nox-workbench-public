import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-merge-'))
process.env.DB_PATH = path.join(tempDir, 'merge.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  __cleanupFailedMergeArtifacts_FOR_TESTS,
  applyMergeResultToEpisode,
  mergeEpisodeVideos,
} = await import('../src/services/ffmpeg-merge.js')
const {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const { now } = await import('../src/utils/response.js')
const mergeApp = (await import('../src/routes/merge.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.videoMerges).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedMergeFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '拼接测试项目',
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
    videoUrl: 'static/merged/old.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    composedImage: 'static/images/shot.png',
    videoUrl: 'static/videos/shot.mp4',
    composedVideoUrl: 'static/composed/shot.mp4',
    status: 'compose_completed',
    duration: 6,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, v1.id)
  return { dramaId, episodeId, storyboardVersionId: v1.id, ts }
}

test('completed merge result stays history when the target storyboard version becomes historical', () => {
  const { dramaId, episodeId, storyboardVersionId, ts } = seedMergeFixture()
  createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: storyboardVersionId,
    rebreakInstruction: '切换到新版分镜',
  })
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '旧版本拼接',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'processing',
    scenes: JSON.stringify(['static/composed/shot.mp4']),
    createdAt: ts,
  }).run()
  const mergeId = Number(mergeRes.lastInsertRowid)

  assert.throws(
    () => applyMergeResultToEpisode(mergeId, episodeId, {
      mergedUrl: 'static/merged/new.mp4',
      duration: 6,
      clips: 1,
    }),
    /目标分镜版本已不再是当前版本/,
  )

  const [merge] = db.select().from(schema.videoMerges).all()
  const [episode] = db.select().from(schema.episodes).all()
  assert.equal(merge.status, 'completed')
  assert.equal(merge.mergedUrl, 'static/merged/new.mp4')
  assert.equal(episode.videoUrl, 'static/merged/old.mp4')
})

test('failed merge cleanup removes concat list and partial output files', () => {
  const listPath = path.join(tempDir, 'storage', 'temp', 'failed.txt')
  const outputPath = path.join(tempDir, 'storage', 'merged', 'failed.mp4')
  mkdirSync(path.dirname(listPath), { recursive: true })
  mkdirSync(path.dirname(outputPath), { recursive: true })
  writeFileSync(listPath, "file 'static/composed/a.mp4'")
  writeFileSync(outputPath, 'partial video')

  __cleanupFailedMergeArtifacts_FOR_TESTS({ listPath, outputPath })

  assert.equal(existsSync(listPath), false)
  assert.equal(existsSync(outputPath), false)
})

test('completed merge result stays history when the project is deleted', () => {
  const { dramaId, episodeId, storyboardVersionId, ts } = seedMergeFixture()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '已删除项目拼接',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'processing',
    scenes: JSON.stringify(['static/composed/shot.mp4']),
    createdAt: ts,
  }).run()
  const mergeId = Number(mergeRes.lastInsertRowid)
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.throws(
    () => applyMergeResultToEpisode(mergeId, episodeId, {
      mergedUrl: 'static/merged/deleted.mp4',
      duration: 6,
      clips: 1,
    }),
    /目标分镜版本已不再是当前版本/,
  )

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, mergeId))
    .all()
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(merge.status, 'completed')
  assert.equal(merge.mergedUrl, 'static/merged/deleted.mp4')
  assert.equal(episode.videoUrl, 'static/merged/old.mp4')
})

test('merge service rejects deleted projects before creating a merge task', async () => {
  const { dramaId, episodeId, ts } = seedMergeFixture()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  await assert.rejects(
    () => mergeEpisodeVideos(episodeId, dramaId),
    /Episode not found/,
  )

  const merges = db.select().from(schema.videoMerges).all()
  assert.equal(merges.length, 0)
})

test('completed merge result writes back to the active episode version', () => {
  const { dramaId, episodeId, storyboardVersionId, ts } = seedMergeFixture()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '当前版本拼接',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'processing',
    scenes: JSON.stringify(['static/composed/shot.mp4']),
    createdAt: ts,
  }).run()
  const mergeId = Number(mergeRes.lastInsertRowid)

  const result = applyMergeResultToEpisode(mergeId, episodeId, {
    mergedUrl: 'static/merged/current.mp4',
    duration: 6,
    clips: 1,
  })

  const [merge] = db.select().from(schema.videoMerges).all()
  const [episode] = db.select().from(schema.episodes).all()
  assert.equal(result.merged_url, 'static/merged/current.mp4')
  assert.equal(merge.status, 'completed')
  assert.equal(episode.videoUrl, 'static/merged/current.mp4')
})

test('merge status reports the newest task while keeping current selected output', async () => {
  const { dramaId, episodeId, storyboardVersionId, ts } = seedMergeFixture()
  const currentRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '当前可用成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    scenes: JSON.stringify(['static/composed/shot.mp4']),
    mergedUrl: 'static/merged/current.mp4',
    duration: 6,
    createdAt: ts,
    completedAt: ts,
  }).run()
  const failedRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '后来的失败成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'failed',
    scenes: JSON.stringify(['static/composed/shot.mp4']),
    errorMsg: 'ffmpeg failed after retry',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/current.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const response = await mergeApp.request(`/episodes/${episodeId}/merge?storyboard_version_id=${storyboardVersionId}`)

  assert.equal(response.status, 200)
  const json = await response.json() as any
  assert.equal(json.data.id, Number(failedRes.lastInsertRowid))
  assert.equal(json.data.status, 'failed')
  assert.equal(json.data.error_msg, 'ffmpeg failed after retry')
  assert.equal(json.data.current_merge_id, Number(currentRes.lastInsertRowid))
  assert.equal(json.data.current_merged_url, 'static/merged/current.mp4')
  assert.equal(json.data.current_status, 'completed')
  assert.equal(json.data.selected, false)
  assert.equal(json.data.latest, true)
})
