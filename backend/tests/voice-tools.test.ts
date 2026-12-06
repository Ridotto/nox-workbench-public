import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, sql } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-voice-tools-'))
process.env.DB_PATH = path.join(tempDir, 'voice-tools.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsApp = (await import('../src/routes/assets.js')).default
const assetGovernanceApp = (await import('../src/routes/assetGovernance.js')).default
const { createVoiceTools } = await import('../src/agents/tools/voice-tools.js')
const { resolveDramaCharacterVoiceStyle } = await import('../src/services/asset-library-read-bridge.js')
const { ensureEpisodeStoryboardVersion } = await import('../src/services/storyboard-versions.js')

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
  db.delete(schema.aiVoices).run()
  db.delete(schema.aiServiceConfigs).run()
})

function seedDrama() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '音色工具测试',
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
  const response = await assetGovernanceApp.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

async function withBrokenAssetOccurrencesTableAsync<T>(fn: () => Promise<T>) {
  db.run(sql.raw('ALTER TABLE asset_occurrences RENAME TO asset_occurrences_broken'))
  try {
    return await fn()
  } finally {
    db.run(sql.raw('ALTER TABLE asset_occurrences_broken RENAME TO asset_occurrences'))
  }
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
  const response = await assetGovernanceApp.request('/library/merge', {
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

test('voice tools collapse merged characters and assign voice to canonical identity', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'MiniMax Audio',
    baseUrl: 'https://api.minimax.chat',
    apiKey: 'stub-key',
    model: JSON.stringify(['speech-02-hd']),
    settings: JSON.stringify({ protocol: 'minimax' }),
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
  db.insert(schema.aiVoices).values({
    voiceId: 'nova',
    voiceName: 'Nova',
    description: JSON.stringify(['温柔', '甜润', '亲和']),
    language: '多语言',
    provider: 'minimax',
    createdAt: ts,
  }).run()

  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    voiceStyle: 'echo',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceId = Number(sourceRes.lastInsertRowid)
  const targetId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: targetId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  await mergeCharacters(dramaId, '林雨', '林雨-定版')

  const storyboardVersion = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: storyboardVersion.id,
    storyboardNumber: 1,
    title: '林雨对白',
    dialogue: '林雨：别过来。',
    videoUrl: 'static/videos/shot.mp4',
    ttsAudioUrl: 'static/audio/old.mp3',
    subtitleUrl: 'static/subtitles/old.srt',
    composedVideoUrl: 'static/composed/old.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId: sourceId }).run()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    storyboardVersionId: storyboardVersion.id,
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

  const tools = createVoiceTools(episodeId, dramaId)
  const before = await tools.getCharacters.execute({}) as any
  assert.deepEqual(before.characters.map((item: any) => item.id), [targetId])
  assert.equal(before.characters[0].current_voice, 'echo')

  await tools.assignVoice.execute({
    character_id: sourceId,
    voice_id: 'nova',
    reason: '更贴合女主',
  })

  const rows = db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId))
    .all()
  assert.equal(rows.find(item => item.id === sourceId)?.voiceStyle, 'nova')
  assert.equal(rows.find(item => item.id === targetId)?.voiceStyle, 'nova')
  assert.equal(rows.find(item => item.id === targetId)?.voiceProvider, 'minimax')

  const activeIdentity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.status === 'active')
  assert.ok(activeIdentity)
  assert.equal(JSON.parse(activeIdentity!.metadataJson || '{}').voice_style, 'nova')
  assert.equal(JSON.parse(activeIdentity!.metadataJson || '{}').voice_provider, 'minimax')

  assert.equal(resolveDramaCharacterVoiceStyle({ dramaId, speaker: '林雨' }), 'nova')
  assert.equal(resolveDramaCharacterVoiceStyle({ dramaId, speaker: '林雨-定版' }), 'nova')

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.videoUrl, 'static/videos/shot.mp4')
  assert.equal(storyboard.ttsAudioUrl, null)
  assert.equal(storyboard.subtitleUrl, null)
  assert.equal(storyboard.composedVideoUrl, null)
  const [merge] = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid))).all()
  assert.ok(merge.deletedAt)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.videoUrl, null)

  const after = await tools.getCharacters.execute({}) as any
  assert.deepEqual(after.characters.map((item: any) => item.id), [targetId])
  assert.equal(after.characters[0].current_voice, 'nova')
})

test('voice assignment rolls back when asset library sync fails', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'MiniMax Audio',
    baseUrl: 'https://api.minimax.chat',
    apiKey: 'stub-key',
    model: JSON.stringify(['speech-02-hd']),
    settings: JSON.stringify({ protocol: 'minimax' }),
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
  db.insert(schema.aiVoices).values({
    voiceId: 'nova',
    voiceName: 'Nova',
    description: JSON.stringify(['温柔']),
    language: '多语言',
    provider: 'minimax',
    createdAt: ts,
  }).run()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'echo',
    voiceProvider: 'minimax',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  const tools = createVoiceTools(episodeId, dramaId)

  await assert.rejects(
    () => withBrokenAssetOccurrencesTableAsync(() => tools.assignVoice.execute({
      character_id: characterId,
      voice_id: 'nova',
      reason: '同步失败时不应半截写入',
    }) as Promise<unknown>),
    /asset_occurrences/i,
  )

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId))
    .all()
  assert.equal(character.voiceStyle, 'echo')

  const identity = findAssetIdentity(dramaId, '林雨')
  assert.equal(JSON.parse(identity.metadataJson || '{}').voice_style, 'echo')
})

test('voice tools reject deleted projects before reading voices or assigning voice', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'echo',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  const tools = createVoiceTools(episodeId, dramaId)

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.equal((await tools.getCharacters.execute({}) as any).error, 'Episode not found')
  assert.equal((await tools.listVoices.execute({}) as any).error, 'Episode not found')
  assert.equal((await tools.assignVoice.execute({
    character_id: characterId,
    voice_id: 'nova',
    reason: '删除项目后不应写入',
  }) as any).error, 'Episode not found')

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId))
    .all()
  assert.equal(character.voiceStyle, 'echo')
})
