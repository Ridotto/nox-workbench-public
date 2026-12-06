import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-character-route-dubbing-'))
process.env.DB_PATH = path.join(tempDir, 'character-route-dubbing.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const charactersRoute = (await import('../src/routes/characters.js')).default
const {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')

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
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedCharacterWithTwoStoryboardVersions() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '角色编辑配音失效测试',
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
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'alloy',
    voiceSampleUrl: 'static/audio/sample.mp3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id })
  const oldStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: '历史镜头',
    videoUrl: 'static/videos/history-shot.mp4',
    ttsAudioUrl: 'static/audio/history.mp3',
    subtitleUrl: 'static/subtitles/history.srt',
    composedVideoUrl: 'static/composed/history.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const currentStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: '当前镜头',
    videoUrl: 'static/videos/current-shot.mp4',
    ttsAudioUrl: 'static/audio/current.mp3',
    subtitleUrl: 'static/subtitles/current.srt',
    composedVideoUrl: 'static/composed/current.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const oldStoryboardId = Number(oldStoryboardRes.lastInsertRowid)
  const currentStoryboardId = Number(currentStoryboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId: oldStoryboardId, characterId }).run()
  db.insert(schema.storyboardCharacters).values({ storyboardId: currentStoryboardId, characterId }).run()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    storyboardVersionId: v2.id,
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

  return {
    characterId,
    oldStoryboardId,
    currentStoryboardId,
    mergeId: Number(mergeRes.lastInsertRowid),
    episodeId,
  }
}

test('manual character voice edit invalidates current dubbing outputs without touching generated shot video', async () => {
  const fixture = seedCharacterWithTwoStoryboardVersions()

  const response = await charactersRoute.request(`/${fixture.characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice_style: 'nova' }),
  })
  assert.equal(response.status, 200)

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, fixture.characterId))
    .all()
  assert.equal(character.voiceStyle, 'nova')
  assert.equal(character.voiceSampleUrl, null)

  const [oldStoryboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.oldStoryboardId))
    .all()
  assert.equal(oldStoryboard.videoUrl, 'static/videos/history-shot.mp4')
  assert.equal(oldStoryboard.ttsAudioUrl, 'static/audio/history.mp3')
  assert.equal(oldStoryboard.subtitleUrl, 'static/subtitles/history.srt')
  assert.equal(oldStoryboard.composedVideoUrl, 'static/composed/history.mp4')

  const [currentStoryboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .all()
  assert.equal(currentStoryboard.videoUrl, 'static/videos/current-shot.mp4')
  assert.equal(currentStoryboard.ttsAudioUrl, null)
  assert.equal(currentStoryboard.subtitleUrl, null)
  assert.equal(currentStoryboard.composedVideoUrl, null)

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, fixture.mergeId))
    .all()
  assert.ok(merge.deletedAt)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, fixture.episodeId))
    .all()
  assert.equal(episode.videoUrl, null)
})

test('manual character save with unchanged voice does not invalidate current dubbing outputs', async () => {
  const fixture = seedCharacterWithTwoStoryboardVersions()

  const response = await charactersRoute.request(`/${fixture.characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '林雨定版', voice_style: 'alloy' }),
  })
  assert.equal(response.status, 200)

  const [currentStoryboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .all()
  assert.equal(currentStoryboard.videoUrl, 'static/videos/current-shot.mp4')
  assert.equal(currentStoryboard.ttsAudioUrl, 'static/audio/current.mp3')
  assert.equal(currentStoryboard.subtitleUrl, 'static/subtitles/current.srt')
  assert.equal(currentStoryboard.composedVideoUrl, 'static/composed/current.mp4')
})
