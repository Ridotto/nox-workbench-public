import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-video-artifacts-'))
process.env.DB_PATH = path.join(tempDir, 'video-artifacts.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const {
  archiveEpisodeStoryboardVersionVideoMerges,
  archiveEpisodeVideoMerges,
} = await import('../src/services/video-artifacts.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.videoMerges).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedEpisodeWithMerge() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '成片归档测试',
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
  const versionRes = db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardVersionId = Number(versionRes.lastInsertRowid)
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    storyboardVersionId,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/current.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  return { dramaId, episodeId, storyboardVersionId, mergeId: Number(mergeRes.lastInsertRowid), ts }
}

test('video artifact archive helpers ignore deleted projects and episodes', () => {
  const { dramaId, episodeId, storyboardVersionId, mergeId, ts } = seedEpisodeWithMerge()

  archiveEpisodeVideoMerges(episodeId)
  let [merge] = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id, mergeId)).all()
  assert.ok(merge.deletedAt)

  db.update(schema.videoMerges)
    .set({ deletedAt: null })
    .where(eq(schema.videoMerges.id, mergeId))
    .run()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  archiveEpisodeVideoMerges(episodeId)
  archiveEpisodeStoryboardVersionVideoMerges(episodeId, storyboardVersionId)

  ;[merge] = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id, mergeId)).all()
  assert.equal(merge.deletedAt, null)
})
