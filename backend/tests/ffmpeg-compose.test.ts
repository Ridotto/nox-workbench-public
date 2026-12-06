import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-compose-'))
process.env.DB_PATH = path.join(tempDir, 'compose.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  __cleanupFailedComposeArtifacts_FOR_TESTS,
  applyComposeResultToStoryboard,
  canComposeWithInlineTTS,
  invalidateEpisodeMergeForStoryboard,
} = await import('../src/services/ffmpeg-compose.js')
const {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const { now } = await import('../src/utils/response.js')
const composeRoute = (await import('../src/routes/compose.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.videoComposes).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  db.delete(schema.aiServiceConfigs).run()
})

function seedComposeFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '合成测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    videoUrl: 'static/videos/source.mp4',
    composedVideoUrl: 'static/composed/old.mp4',
    status: 'video_completed',
    duration: 6,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, v1.id)
  return { dramaId, episodeId, storyboardId, storyboardVersionId: v1.id, ts }
}

test('compose skips inline TTS when the selected audio config is incomplete', () => {
  const ts = now()
  const result = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Broken Audio',
    baseUrl: 'https://example.com/minimax',
    apiKey: '',
    model: JSON.stringify(['speech-2.8-hd']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.equal(canComposeWithInlineTTS(Number(result.lastInsertRowid)), false)
})

test('compose keeps inline TTS enabled when the selected audio config is usable', () => {
  const ts = now()
  const result = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Usable Audio',
    baseUrl: 'https://example.com/minimax',
    apiKey: 'demo-key',
    model: JSON.stringify(['speech-2.8-hd']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.equal(canComposeWithInlineTTS(Number(result.lastInsertRowid)), true)
})

test('failed compose cleanup removes transient subtitle and output files', () => {
  const subtitlePath = path.join(tempDir, 'storage', 'subtitles', 'failed.srt')
  const outputPath = path.join(tempDir, 'storage', 'composed', 'failed.mp4')
  mkdirSync(path.dirname(subtitlePath), { recursive: true })
  mkdirSync(path.dirname(outputPath), { recursive: true })
  writeFileSync(subtitlePath, 'subtitle')
  writeFileSync(outputPath, 'partial video')

  __cleanupFailedComposeArtifacts_FOR_TESTS({ subtitlePath, outputPath })

  assert.equal(existsSync(subtitlePath), false)
  assert.equal(existsSync(outputPath), false)
})

test('completed compose result stays history when the target shot becomes historical', () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId, ts } = seedComposeFixture()
  createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: storyboardVersionId,
    rebreakInstruction: '切换到新版分镜',
  })
  const composeRes = db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId,
    storyboardVersionId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'processing',
    sourceVideoUrl: 'static/videos/source.mp4',
    createdAt: ts,
  }).run()
  const composeId = Number(composeRes.lastInsertRowid)

  assert.throws(
    () => applyComposeResultToStoryboard(composeId, storyboardId, {
      ttsAudioUrl: 'static/audio/new.mp3',
      subtitleUrl: 'static/subtitles/new.srt',
      composedVideoUrl: 'static/composed/new.mp4',
      duration: 6,
    }),
    /目标镜头已不再是当前分镜版本/,
  )

  const [compose] = db.select().from(schema.videoComposes).all()
  const [storyboard] = db.select().from(schema.storyboards).all()
  assert.equal(compose.status, 'completed')
  assert.equal(compose.composedVideoUrl, 'static/composed/new.mp4')
  assert.equal(compose.ttsAudioUrl, 'static/audio/new.mp3')
  assert.equal(storyboard.composedVideoUrl, 'static/composed/old.mp4')
  assert.equal(storyboard.status, 'video_completed')
})

test('completed compose result stays history when the project is deleted', () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId, ts } = seedComposeFixture()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '当前整集成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/current.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/current.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  const composeRes = db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId,
    storyboardVersionId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'processing',
    sourceVideoUrl: 'static/videos/source.mp4',
    createdAt: ts,
  }).run()
  const composeId = Number(composeRes.lastInsertRowid)
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.throws(
    () => applyComposeResultToStoryboard(composeId, storyboardId, {
      ttsAudioUrl: 'static/audio/deleted.mp3',
      subtitleUrl: 'static/subtitles/deleted.srt',
      composedVideoUrl: 'static/composed/deleted.mp4',
      duration: 6,
    }),
    /目标镜头已不再是当前分镜版本/,
  )
  invalidateEpisodeMergeForStoryboard(storyboardId)

  const [compose] = db.select().from(schema.videoComposes)
    .where(eq(schema.videoComposes.id, composeId))
    .all()
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid)))
    .all()

  assert.equal(compose.status, 'completed')
  assert.equal(compose.composedVideoUrl, 'static/composed/deleted.mp4')
  assert.equal(storyboard.composedVideoUrl, 'static/composed/old.mp4')
  assert.equal(storyboard.status, 'video_completed')
  assert.equal(episode.videoUrl, 'static/merged/current.mp4')
  assert.equal(merge.deletedAt, null)
})

test('completed compose result writes back to the active shot', () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId, ts } = seedComposeFixture()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '旧整集成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/old.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/old.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  const composeRes = db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId,
    storyboardVersionId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'processing',
    sourceVideoUrl: 'static/videos/source.mp4',
    createdAt: ts,
  }).run()
  const composeId = Number(composeRes.lastInsertRowid)

  const result = applyComposeResultToStoryboard(composeId, storyboardId, {
    ttsAudioUrl: 'static/audio/current.mp3',
    subtitleUrl: 'static/subtitles/current.srt',
    composedVideoUrl: 'static/composed/current.mp4',
    duration: 6,
  })

  const [storyboard] = db.select().from(schema.storyboards).all()
  const [episode] = db.select().from(schema.episodes).all()
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid)))
    .all()
  assert.equal(result.composed_video_url, 'static/composed/current.mp4')
  assert.equal(storyboard.composedVideoUrl, 'static/composed/current.mp4')
  assert.equal(storyboard.status, 'compose_completed')
  assert.ok(merge.deletedAt)
  assert.equal(episode.videoUrl, null)
})

test('new compose attempt keeps the existing current compose and merge until success', async () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId, ts } = seedComposeFixture()
  const videoPath = path.join(process.env.STORAGE_PATH!, 'videos', 'source.mp4')
  mkdirSync(path.dirname(videoPath), { recursive: true })
  writeFileSync(videoPath, 'not a real mp4')
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId,
    dramaId,
    title: '当前整集成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/current.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/current.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const response = await composeRoute.request(`/storyboards/${storyboardId}/compose`, { method: 'POST' })
  assert.equal(response.status, 400)

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid)))
    .all()

  assert.equal(storyboard.status, 'compose_failed')
  assert.equal(storyboard.composedVideoUrl, 'static/composed/old.mp4')
  assert.equal(episode.videoUrl, 'static/merged/current.mp4')
  assert.equal(merge.deletedAt, null)
})

test('stale older compose failure does not replace a newer compose state', async () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId, ts } = seedComposeFixture()
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Stub Audio',
    baseUrl: 'https://audio.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const audioConfigId = Number(audioConfigRes.lastInsertRowid)
  db.update(schema.episodes)
    .set({ audioConfigId, updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  db.update(schema.storyboards)
    .set({
      dialogue: '林雨：别过来。',
      status: 'compose_completed',
      composedVideoUrl: 'static/composed/newer.mp4',
      updatedAt: ts,
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    db.update(schema.storyboards)
      .set({
        dialogue: '林雨：回来。',
        status: 'compose_completed',
        composedVideoUrl: 'static/composed/newer.mp4',
        updatedAt: now(),
      })
      .where(eq(schema.storyboards.id, storyboardId))
      .run()
    db.insert(schema.videoComposes).values({
      storyboardId,
      episodeId,
      storyboardVersionId,
      dramaId,
      provider: 'ffmpeg',
      model: 'ffmpeg-compose-h264-aac',
      status: 'completed',
      sourceVideoUrl: 'static/videos/source.mp4',
      composedVideoUrl: 'static/composed/newer.mp4',
      createdAt: now(),
      completedAt: now(),
    }).run()
    return new Response(JSON.stringify({
      base_resp: { status_code: 0, status_msg: 'ok' },
      data: {
        audio: Buffer.from('stub-audio').toString('hex'),
        extra_info: {
          audio_length: 1200,
          audio_format: 'mp3',
        },
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  try {
    const response = await composeRoute.request(`/storyboards/${storyboardId}/compose`, { method: 'POST' })
    assert.equal(response.status, 400)
  } finally {
    globalThis.fetch = originalFetch
  }

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  const composeRows = db.select().from(schema.videoComposes)
    .where(eq(schema.videoComposes.storyboardId, storyboardId))
    .all()

  assert.equal(storyboard.status, 'compose_completed')
  assert.equal(storyboard.composedVideoUrl, 'static/composed/newer.mp4')
  assert.equal(composeRows.filter(row => row.status === 'failed').length, 1)
  assert.equal(composeRows.filter(row => row.status === 'completed').length, 1)
})

test('compose status returns the latest real failed compose error truncated', async () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId, ts } = seedComposeFixture()
  const longError = `ffmpeg failed: ${'x'.repeat(700)}`
  db.update(schema.storyboards)
    .set({ status: 'compose_failed', updatedAt: ts })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId,
    storyboardVersionId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'failed',
    sourceVideoUrl: 'static/videos/source.mp4',
    errorMsg: 'older error',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId,
    storyboardVersionId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'failed',
    sourceVideoUrl: 'static/videos/source.mp4',
    errorMsg: longError,
    createdAt: ts,
    completedAt: ts,
  }).run()

  const response = await composeRoute.request(`/episodes/${episodeId}/compose-status?storyboard_version_id=${storyboardVersionId}`)
  assert.equal(response.status, 200)
  const payload = await response.json() as any
  const item = payload.data.items.find((row: any) => row.id === storyboardId)
  assert.match(item.error_msg, /^ffmpeg failed:/)
  assert.equal(item.error_msg.length, 503)
  assert.match(item.error_msg, /\.\.\.$/)
})

test('compose status treats storyboard pending as idle instead of composing', async () => {
  const { episodeId, storyboardId, storyboardVersionId } = seedComposeFixture()
  db.update(schema.storyboards)
    .set({ status: 'pending', composedVideoUrl: null })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  const response = await composeRoute.request(`/episodes/${episodeId}/compose-status?storyboard_version_id=${storyboardVersionId}`)

  assert.equal(response.status, 200)
  const payload = await response.json() as any
  assert.equal(payload.data.processing, 0)
  assert.equal(payload.data.idle, 1)
  assert.equal(payload.data.items[0].status, 'idle')
})
