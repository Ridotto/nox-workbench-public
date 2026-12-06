import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-asset-visual-invalidation-'))
process.env.DB_PATH = path.join(tempDir, 'asset-visual-invalidation.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const charactersRoute = (await import('../src/routes/characters.js')).default
const scenesRoute = (await import('../src/routes/scenes.js')).default
const propsRoute = (await import('../src/routes/props.js')).default
const imagesRoute = (await import('../src/routes/images.js')).default
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const customReferencesRoute = (await import('../src/routes/customReferences.js')).default
const dramasRoute = (await import('../src/routes/dramas.js')).default
const {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const { invalidateCurrentVisualOutputsForDramaAssets } = await import('../src/services/asset-visual-invalidation.js')
const { invalidateCurrentDubbingForDramaCharacters } = await import('../src/services/dubbing-invalidation.js')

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
  db.delete(schema.imageGenerations).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.props).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedVisualFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '资产视觉失效测试',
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
    appearance: '黑色风衣',
    imageUrl: 'static/characters/old.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '天台',
    time: '夜',
    prompt: '旧天台',
    imageUrl: 'static/scenes/old.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '旧怀表',
    type: '关键道具',
    prompt: '旧怀表特写',
    imageUrl: 'static/props/old.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id })
  const historyStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    sceneId,
    storyboardNumber: 1,
    title: '历史镜头',
    firstFrameImage: 'static/frames/history-first.png',
    composedImage: 'static/images/history-grid.png',
    selectedImageGenId: 10,
    videoUrl: 'static/videos/history.mp4',
    selectedVideoGenId: 11,
    ttsAudioUrl: 'static/audio/history.mp3',
    subtitleUrl: 'static/subtitles/history.srt',
    composedVideoUrl: 'static/composed/history.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const currentStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    sceneId,
    storyboardNumber: 1,
    title: '当前镜头',
    firstFrameImage: 'static/frames/current-first.png',
    composedImage: 'static/images/current-grid.png',
    selectedImageGenId: 20,
    videoUrl: 'static/videos/current.mp4',
    selectedVideoGenId: 21,
    ttsAudioUrl: 'static/audio/current.mp3',
    subtitleUrl: 'static/subtitles/current.srt',
    composedVideoUrl: 'static/composed/current.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const historyStoryboardId = Number(historyStoryboardRes.lastInsertRowid)
  const currentStoryboardId = Number(currentStoryboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId: historyStoryboardId, characterId }).run()
  db.insert(schema.storyboardCharacters).values({ storyboardId: currentStoryboardId, characterId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId: historyStoryboardId, propId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId: currentStoryboardId, propId }).run()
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
    ts,
    dramaId,
    episodeId,
    characterId,
    sceneId,
    propId,
    historyStoryboardId,
    currentStoryboardId,
    mergeId: Number(mergeRes.lastInsertRowid),
  }
}

function assertVisualInvalidated(fixture: ReturnType<typeof seedVisualFixture>) {
  const [history] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.historyStoryboardId))
    .all()
  assert.equal(history.firstFrameImage, 'static/frames/history-first.png')
  assert.equal(history.composedImage, 'static/images/history-grid.png')
  assert.equal(history.videoUrl, 'static/videos/history.mp4')
  assert.equal(history.ttsAudioUrl, 'static/audio/history.mp3')
  assert.equal(history.subtitleUrl, 'static/subtitles/history.srt')

  const [current] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .all()
  assert.equal(current.firstFrameImage, null)
  assert.equal(current.composedImage, null)
  assert.equal(current.selectedImageGenId, null)
  assert.equal(current.videoUrl, null)
  assert.equal(current.selectedVideoGenId, null)
  assert.equal(current.composedVideoUrl, null)
  assert.equal(current.ttsAudioUrl, 'static/audio/current.mp3')
  assert.equal(current.subtitleUrl, 'static/subtitles/current.srt')

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, fixture.mergeId))
    .all()
  assert.ok(merge.deletedAt)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, fixture.episodeId))
    .all()
  assert.equal(episode.videoUrl, null)
}

function assertVisualAndDubbingInvalidated(fixture: ReturnType<typeof seedVisualFixture>) {
  const [history] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.historyStoryboardId))
    .all()
  assert.equal(history.firstFrameImage, 'static/frames/history-first.png')
  assert.equal(history.composedImage, 'static/images/history-grid.png')
  assert.equal(history.videoUrl, 'static/videos/history.mp4')
  assert.equal(history.ttsAudioUrl, 'static/audio/history.mp3')
  assert.equal(history.subtitleUrl, 'static/subtitles/history.srt')

  const [current] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .all()
  assert.equal(current.firstFrameImage, null)
  assert.equal(current.composedImage, null)
  assert.equal(current.selectedImageGenId, null)
  assert.equal(current.videoUrl, null)
  assert.equal(current.selectedVideoGenId, null)
  assert.equal(current.composedVideoUrl, null)
  assert.equal(current.ttsAudioUrl, null)
  assert.equal(current.subtitleUrl, null)

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, fixture.mergeId))
    .all()
  assert.ok(merge.deletedAt)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, fixture.episodeId))
    .all()
  assert.equal(episode.videoUrl, null)
}

function assertCurrentOutputsPreserved(fixture: ReturnType<typeof seedVisualFixture>) {
  const [current] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .all()
  assert.equal(current.firstFrameImage, 'static/frames/current-first.png')
  assert.equal(current.composedImage, 'static/images/current-grid.png')
  assert.equal(current.selectedImageGenId, 20)
  assert.equal(current.videoUrl, 'static/videos/current.mp4')
  assert.equal(current.selectedVideoGenId, 21)
  assert.equal(current.composedVideoUrl, 'static/composed/current.mp4')
  assert.equal(current.ttsAudioUrl, 'static/audio/current.mp3')
  assert.equal(current.subtitleUrl, 'static/subtitles/current.srt')

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, fixture.mergeId))
    .all()
  assert.equal(merge.deletedAt, null)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, fixture.episodeId))
    .all()
  assert.equal(episode.videoUrl, 'static/merged/current.mp4')
}

test('visual and dubbing invalidation helpers ignore deleted projects', () => {
  const fixture = seedVisualFixture()
  db.update(schema.dramas)
    .set({ deletedAt: fixture.ts, updatedAt: fixture.ts })
    .where(eq(schema.dramas.id, fixture.dramaId))
    .run()

  const visual = invalidateCurrentVisualOutputsForDramaAssets({
    dramaId: fixture.dramaId,
    kind: 'character',
    assetIds: [fixture.characterId],
  })
  const dubbing = invalidateCurrentDubbingForDramaCharacters({
    dramaId: fixture.dramaId,
    characterIds: [fixture.characterId],
  })

  assert.deepEqual(visual, [])
  assert.deepEqual(dubbing, [])

  const [current] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .all()
  assert.equal(current.firstFrameImage, 'static/frames/current-first.png')
  assert.equal(current.composedImage, 'static/images/current-grid.png')
  assert.equal(current.videoUrl, 'static/videos/current.mp4')
  assert.equal(current.ttsAudioUrl, 'static/audio/current.mp3')
  assert.equal(current.subtitleUrl, 'static/subtitles/current.srt')
  assert.equal(current.composedVideoUrl, 'static/composed/current.mp4')

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, fixture.mergeId))
    .all()
  assert.equal(merge.deletedAt, null)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, fixture.episodeId))
    .all()
  assert.equal(episode.videoUrl, 'static/merged/current.mp4')
})

test('manual character visual edits invalidate current storyboard images and shot video only', async () => {
  const fixture = seedVisualFixture()
  const response = await charactersRoute.request(`/${fixture.characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appearance: '白色风衣' }),
  })
  assert.equal(response.status, 200)
  assertVisualInvalidated(fixture)
})

test('asset identity merge invalidates current storyboard images and shot video only', async () => {
  const fixture = seedVisualFixture()
  const duplicateId = Number(db.insert(schema.characters).values({
    dramaId: fixture.dramaId,
    name: '林雨-同形象备份',
    appearance: '黑色风衣',
    imageUrl: 'static/characters/duplicate.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeCharacters).values({
    episodeId: fixture.episodeId,
    characterId: duplicateId,
    createdAt: fixture.ts,
  }).run()

  const syncResponse = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: fixture.dramaId }),
  })
  assert.equal(syncResponse.status, 200)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, fixture.dramaId)).all()
  const sourceIdentity = identities.find(item => item.canonicalName === '林雨-同形象备份')
  const targetIdentity = identities.find(item => item.canonicalName === '林雨')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResponse = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResponse.status, 200)
  const mergeBody = await mergeResponse.json() as any
  assert.deepEqual(mergeBody.data.invalidated_storyboard_ids, [fixture.currentStoryboardId])
  assertVisualInvalidated(fixture)
})

test('manual scene visual edits invalidate current storyboard images and shot video only', async () => {
  const fixture = seedVisualFixture()
  const response = await scenesRoute.request(`/${fixture.sceneId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: '新天台，冷雨霓虹' }),
  })
  assert.equal(response.status, 200)
  assertVisualInvalidated(fixture)
})

test('manual prop visual edits invalidate current storyboard images and shot video only', async () => {
  const fixture = seedVisualFixture()
  const response = await propsRoute.request(`/${fixture.propId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: '裂开的旧怀表特写' }),
  })
  assert.equal(response.status, 200)
  assertVisualInvalidated(fixture)
})

test('selecting a new asset image version invalidates current storyboard images and shot video only', async () => {
  const fixture = seedVisualFixture()
  const genRes = db.insert(schema.imageGenerations).values({
    dramaId: fixture.dramaId,
    characterId: fixture.characterId,
    imageType: 'character',
    status: 'completed',
    localPath: 'static/images/character-new.png',
    prompt: '新角色图',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
    completedAt: fixture.ts,
  }).run()
  const generationId = Number(genRes.lastInsertRowid)

  const response = await imagesRoute.request(`/${generationId}/select`, {
    method: 'POST',
  })
  assert.equal(response.status, 200)
  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, fixture.characterId))
    .all()
  assert.equal(character.imageUrl, 'static/images/character-new.png')
  assert.equal(character.selectedImageGenId, generationId)
  assertVisualInvalidated(fixture)
})

test('custom reference visual edits invalidate only current storyboards that mention the reference', async () => {
  const fixture = seedVisualFixture()
  const assetRes = db.insert(schema.assets).values({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    name: '疤痕参考',
    category: 'custom_reference',
    type: 'image',
    url: 'static/custom/old-scar.png',
    localPath: 'static/custom/old-scar.png',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()
  const assetId = Number(assetRes.lastInsertRowid)
  db.update(schema.storyboards)
    .set({ imagePrompt: '手臂特写，参考 @疤痕参考', updatedAt: fixture.ts })
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .run()
  db.update(schema.storyboards)
    .set({ imagePrompt: '历史镜头也曾参考 @疤痕参考', updatedAt: fixture.ts })
    .where(eq(schema.storyboards.id, fixture.historyStoryboardId))
    .run()

  const response = await customReferencesRoute.request(`/${assetId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ url: 'static/custom/new-scar.png' }),
  })
  assert.equal(response.status, 200)

  const [asset] = db.select().from(schema.assets)
    .where(eq(schema.assets.id, assetId))
    .all()
  assert.equal(asset.url, 'static/custom/new-scar.png')
  assertVisualInvalidated(fixture)
})

test('canonical custom reference local path edits invalidate mentioned current storyboards', async () => {
  const fixture = seedVisualFixture()
  const createResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      episode_id: fixture.episodeId,
      name: '贴纸参考',
      category: 'custom_reference',
      type: 'image',
      local_path: 'static/custom/sticker-old.png',
    }),
  })
  assert.equal(createResponse.status, 201)
  const createBody = await createResponse.json() as any
  const assetId = Number(createBody.data.id)
  db.update(schema.storyboards)
    .set({ imagePrompt: '手臂特写，参考 @贴纸参考', updatedAt: fixture.ts })
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .run()
  db.update(schema.storyboards)
    .set({ imagePrompt: '历史镜头也曾参考 @贴纸参考', updatedAt: fixture.ts })
    .where(eq(schema.storyboards.id, fixture.historyStoryboardId))
    .run()

  const response = await customReferencesRoute.request(`/${assetId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ local_path: 'static/custom/sticker-new.png' }),
  })
  assert.equal(response.status, 200)

  const [asset] = db.select().from(schema.assets)
    .where(eq(schema.assets.id, assetId))
    .all()
  assert.equal(asset.localPath, 'static/custom/sticker-new.png')
  assertVisualInvalidated(fixture)
})

test('deleting a character invalidates current visual and dubbing outputs while keeping history', async () => {
  const fixture = seedVisualFixture()
  const response = await charactersRoute.request(`/${fixture.characterId}`, {
    method: 'DELETE',
  })
  assert.equal(response.status, 200)

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, fixture.characterId))
    .all()
  assert.ok(character.deletedAt)
  assertVisualAndDubbingInvalidated(fixture)
})

test('failed character archive does not invalidate current visual or dubbing outputs', async () => {
  const fixture = seedVisualFixture()
  db.insert(schema.assetIdentities).values({
    dramaId: fixture.dramaId,
    kind: 'character',
    canonicalName: '林雨',
    referenceName: '林雨',
    scope: 'episode',
    status: 'active',
    metadataJson: '{}',
    createdAt: fixture.ts,
    updatedAt: fixture.ts,
  }).run()

  const response = await charactersRoute.request(`/${fixture.characterId}`, {
    method: 'DELETE',
  })
  assert.equal(response.status, 400)

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, fixture.characterId))
    .all()
  assert.equal(character.deletedAt, null)
  assertCurrentOutputsPreserved(fixture)
})

test('deleting a scene invalidates current storyboard images and shot video only', async () => {
  const fixture = seedVisualFixture()
  const response = await scenesRoute.request(`/${fixture.sceneId}`, {
    method: 'DELETE',
  })
  assert.equal(response.status, 200)

  const [scene] = db.select().from(schema.scenes)
    .where(eq(schema.scenes.id, fixture.sceneId))
    .all()
  assert.ok(scene.deletedAt)
  assertVisualInvalidated(fixture)
})

test('deleting a prop invalidates current storyboard images and shot video only', async () => {
  const fixture = seedVisualFixture()
  const response = await propsRoute.request(`/${fixture.propId}`, {
    method: 'DELETE',
  })
  assert.equal(response.status, 200)

  const [prop] = db.select().from(schema.props)
    .where(eq(schema.props.id, fixture.propId))
    .all()
  assert.ok(prop.deletedAt)
  assertVisualInvalidated(fixture)
})

test('deleting a custom reference invalidates direct current storyboard references before archiving', async () => {
  const fixture = seedVisualFixture()
  const createResponse = await customReferencesRoute.request('/', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      drama_id: fixture.dramaId,
      episode_id: fixture.episodeId,
      name: '纹身参考',
      category: 'custom_reference',
      type: 'image',
      local_path: 'static/custom/tattoo.png',
    }),
  })
  assert.equal(createResponse.status, 201)
  const assetId = Number((await createResponse.json() as any).data.id)
  db.update(schema.storyboards)
    .set({ imagePrompt: '手臂特写，参考 @纹身参考', updatedAt: fixture.ts })
    .where(eq(schema.storyboards.id, fixture.currentStoryboardId))
    .run()

  const response = await customReferencesRoute.request(`/${assetId}`, {
    method: 'DELETE',
  })
  assert.equal(response.status, 200)

  const [asset] = db.select().from(schema.assets)
    .where(eq(schema.assets.id, assetId))
    .all()
  assert.ok(asset.deletedAt)
  assertVisualInvalidated(fixture)
})

test('drama character batch save invalidates visual and dubbing outputs when character production fields change', async () => {
  const fixture = seedVisualFixture()
  const response = await dramasRoute.request(`/${fixture.dramaId}/characters`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      characters: [{
        id: fixture.characterId,
        name: '林雨',
        appearance: '白色风衣',
        voiceStyle: 'echo',
      }],
    }),
  })
  assert.equal(response.status, 200)

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, fixture.characterId))
    .all()
  assert.equal(character.appearance, '白色风衣')
  assert.equal(character.voiceStyle, 'echo')
  assert.equal(character.voiceSampleUrl, null)
  assertVisualAndDubbingInvalidated(fixture)
})

test('drama character batch save accepts snake_case production fields for downstream invalidation', async () => {
  const fixture = seedVisualFixture()
  db.update(schema.characters)
    .set({ voiceSampleUrl: 'static/audio/old-sample.mp3', updatedAt: fixture.ts })
    .where(eq(schema.characters.id, fixture.characterId))
    .run()

  const response = await dramasRoute.request(`/${fixture.dramaId}/characters`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      characters: [{
        id: fixture.characterId,
        name: '林雨',
        image_url: 'static/characters/new.png',
        local_path: 'static/characters/new.png',
        voice_style: 'nova',
        voice_provider: 'minimax',
      }],
    }),
  })
  assert.equal(response.status, 200)

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, fixture.characterId))
    .all()
  assert.equal(character.imageUrl, 'static/characters/new.png')
  assert.equal(character.localPath, 'static/characters/new.png')
  assert.equal(character.voiceStyle, 'nova')
  assert.equal(character.voiceProvider, 'minimax')
  assert.equal(character.voiceSampleUrl, null)
  assertVisualAndDubbingInvalidated(fixture)
})
