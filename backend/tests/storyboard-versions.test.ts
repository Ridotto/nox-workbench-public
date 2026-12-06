import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, isNull } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-storyboard-versions-'))
process.env.DB_PATH = path.join(tempDir, 'storyboard-versions.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  buildEpisodeStoryboardVersionSummaries,
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
  getStoryboardAgentFailureMessage,
  inspectStoryboardAgentResult,
  listEpisodeStoryboardVersions,
  lockEpisodeStoryboardVersion,
  requireActiveEpisodeStoryboardVersion,
  requireStoryboardsInActiveVersion,
  syncEpisodeMergedVideoUrl,
} = await import('../src/services/storyboard-versions.js')
const { createStoryboardTools } = await import('../src/agents/tools/storyboard-tools.js')
const { now } = await import('../src/utils/response.js')
const episodesApp = (await import('../src/routes/episodes.js')).default
const composeApp = (await import('../src/routes/compose.js')).default
const gridApp = (await import('../src/routes/grid.js')).default
const mergeApp = (await import('../src/routes/merge.js')).default
const segmentsApp = (await import('../src/routes/segments.js')).default
const storyboardsApp = (await import('../src/routes/storyboards.js')).default
const assetsApp = (await import('../src/routes/assets.js')).default
const assetGovernanceApp = (await import('../src/routes/assetGovernance.js')).default
const customRepairShotsApp = (await import('../src/routes/customRepairShots.js')).default
const promptCompileApp = (await import('../src/routes/promptCompile.js')).default
const videosApp = (await import('../src/routes/videos.js')).default
const { __setSegmentStoryContextGenerateText_FOR_TESTS } = await import('../src/services/segment-story-context.js')
const {
  __resetVideoPromptCompiler_FOR_TESTS,
  __setVideoPromptCompilerGenerateText_FOR_TESTS,
} = await import('../src/services/video-prompt-compiler.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS()
  __setSegmentStoryContextGenerateText_FOR_TESTS()
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.videoComposes).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedEpisodeFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '分镜版本测试项目',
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

  return {
    dramaId,
    episodeId: Number(episodeRes.lastInsertRowid),
    ts,
  }
}

function attachSeedanceDurationConfig(episodeId: number, minDurationSeconds = 4, maxDurationSeconds = 15) {
  const ts = now()
  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'Seedance UI Label',
    name: 'Seedance duration config',
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    model: JSON.stringify(['doubao-seedance']),
    settings: JSON.stringify({
      protocol: 'volcengine',
      video_capabilities: {
        min_duration_seconds: minDurationSeconds,
        max_duration_seconds: maxDurationSeconds,
      },
    }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const videoConfigId = Number(configRes.lastInsertRowid)
  db.update(schema.episodes)
    .set({ videoConfigId, updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  return videoConfigId
}

function attachTextConfig(ts: string) {
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Stub Text',
    baseUrl: 'https://text.example.com/v1',
    apiKey: 'test-key',
    model: JSON.stringify(['stub-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceApp.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

function findAssetIdentity(dramaId: number, kind: string, canonicalName: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.kind === kind && item.canonicalName === canonicalName)
  if (!identity) throw new Error(`Missing ${kind} asset identity: ${canonicalName}`)
  return identity
}

async function mergeAssetIdentity(dramaId: number, kind: string, sourceName: string, targetName: string) {
  const source = findAssetIdentity(dramaId, kind, sourceName)
  const target = findAssetIdentity(dramaId, kind, targetName)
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

test('manual storyboard create rejects missing or deleted episodes before writing versions', async () => {
  const missingResponse = await storyboardsApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: 999999,
      storyboard_number: 1,
      title: '孤儿镜头',
      duration: 8,
    }),
  })
  assert.equal(missingResponse.status, 400)

  const { episodeId, ts } = seedEpisodeFixture()
  db.update(schema.episodes)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const deletedResponse = await storyboardsApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_number: 1,
      title: '已删除集镜头',
      duration: 8,
    }),
  })
  assert.equal(deletedResponse.status, 400)

  assert.equal(db.select().from(schema.storyboardVersions).all().length, 0)
  assert.equal(db.select().from(schema.storyboards).all().length, 0)
})

test('legacy storyboards and merges are backfilled into V1', () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '旧分镜',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    title: '旧成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/legacy.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const versions = listEpisodeStoryboardVersions(episodeId)
  assert.equal(versions.length, 1)
  assert.equal(versions[0].label, 'V1')
  assert.equal(versions[0].versionNumber, 1)

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, Number(storyboardRes.lastInsertRowid)))
    .all()
  assert.equal(storyboard.storyboardVersionId, versions[0].id)

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.episodeId, episodeId))
    .all()
  assert.equal(merge.storyboardVersionId, versions[0].id)

  const summaries = buildEpisodeStoryboardVersionSummaries(episodeId)
  assert.equal(summaries[0].storyboardCount, 1)
  assert.equal(summaries[0].mergeStatus, 'completed')
})

test('active storyboard version guards reject deleted episodes', () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '待保护镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  db.update(schema.episodes)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  assert.throws(
    () => requireActiveEpisodeStoryboardVersion(episodeId, version.id),
    /Episode not found/,
  )
  assert.throws(
    () => requireStoryboardsInActiveVersion([storyboardId]),
    /Episode not found/,
  )
})

test('storyboard routes reject deleted projects before mutating current shots', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const firstRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '镜头1',
    dialogue: '主角：别过来。',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 2,
    title: '镜头2',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const firstId = Number(firstRes.lastInsertRowid)
  const secondId = Number(secondRes.lastInsertRowid)

  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const createResponse = await storyboardsApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_number: 3,
      title: '不应新增',
      duration: 8,
    }),
  })
  assert.equal(createResponse.status, 400)

  const updateResponse = await storyboardsApp.request(`/${firstId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '不应更新' }),
  })
  assert.equal(updateResponse.status, 400)

  const ttsResponse = await storyboardsApp.request(`/${firstId}/generate-tts`, {
    method: 'POST',
  })
  assert.equal(ttsResponse.status, 400)

  const reorderResponse = await storyboardsApp.request('/reorder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyboard_ids: [secondId, firstId] }),
  })
  assert.equal(reorderResponse.status, 400)

  const deleteResponse = await storyboardsApp.request(`/${firstId}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 400)

  const rows = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()
    .sort((a, b) => a.storyboardNumber - b.storyboardNumber)
  assert.deepEqual(rows.map(item => item.title), ['镜头1', '镜头2'])
  assert.deepEqual(rows.map(item => item.storyboardNumber), [1, 2])
})

test('older storyboard TTS completion is retained without replacing edited dialogue audio', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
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
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '镜头1',
    dialogue: '林雨：别过来。',
    ttsAudioUrl: 'static/audio/current.mp3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  const originalFetch = globalThis.fetch
  let fetchCount = 0
  globalThis.fetch = (async () => {
    fetchCount += 1
    db.update(schema.storyboards)
      .set({
        dialogue: '林雨：回来。',
        ttsAudioUrl: 'static/audio/newer-current.mp3',
        updatedAt: now(),
      })
      .where(eq(schema.storyboards.id, storyboardId))
      .run()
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
    const response = await storyboardsApp.request(`/${storyboardId}/generate-tts`, { method: 'POST' })
    assert.equal(response.status, 200)
    const body = await response.json() as any
    assert.equal(body.data.retained_history_only, true)
    assert.match(body.data.reason, /晚于当前最新生成意图/)
    assert.match(body.data.tts_audio_url, /^static\/audio\//)
    assert.equal(fetchCount, 1)
  } finally {
    globalThis.fetch = originalFetch
  }

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.dialogue, '林雨：回来。')
  assert.equal(storyboard.ttsAudioUrl, 'static/audio/newer-current.mp3')
})

test('storyboard version summaries ignore cross-drama merge rows', () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)

  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: version.id,
    dramaId: dramaId + 999,
    title: '串项目成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/wrong-drama.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const summaries = buildEpisodeStoryboardVersionSummaries(episodeId)
  assert.equal(summaries[0].mergeStatus, 'pending')
  assert.equal(summaries[0].mergedUrl, null)
  assert.equal(syncEpisodeMergedVideoUrl(episodeId), null)
})

test('save_storyboards only replaces the target version while keeping generation history', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '节奏更快' })

  const sb1Res = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sb1Id = Number(sb1Res.lastInsertRowid)

  const sb2Res = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 旧镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sb2Id = Number(sb2Res.lastInsertRowid)

  db.insert(schema.imageGenerations).values({
    storyboardId: sb1Id,
    dramaId,
    imageType: 'storyboard',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.imageGenerations).values({
    storyboardId: sb2Id,
    dramaId,
    imageType: 'storyboard',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId: sb1Id,
    dramaId,
    provider: 'stub',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId: sb2Id,
    dramaId,
    provider: 'stub',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v1.id,
    dramaId,
    title: 'V1 成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v1.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    title: 'V2 成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v2.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/v2.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v2.id })
  await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: 'V2 新镜头',
      description: '新的整集重拆结果',
      video_prompt: 'Agent 旧字段应保存',
      duration: 12,
    } as any],
  })

  const rows = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .orderBy(schema.storyboards.storyboardNumber)
    .all()
  assert.equal(rows.length, 2)
  assert.equal(rows.filter(item => item.storyboardVersionId === v1.id).length, 1)
  assert.equal(rows.filter(item => item.storyboardVersionId === v2.id).length, 1)
  assert.equal(rows.find(item => item.storyboardVersionId === v1.id)?.title, 'V1 镜头')
  assert.equal(rows.find(item => item.storyboardVersionId === v2.id)?.title, 'V2 新镜头')
  assert.equal(rows.find(item => item.storyboardVersionId === v2.id)?.videoPrompt || '', 'Agent 旧字段应保存')

  const imageRows = db.select().from(schema.imageGenerations).all()
  assert.equal(imageRows.length, 2)
  assert.deepEqual(
    new Set(imageRows.map(item => item.storyboardId)),
    new Set([sb1Id, sb2Id]),
  )

  const videoRows = db.select().from(schema.videoGenerations).all()
  assert.equal(videoRows.length, 2)
  assert.deepEqual(
    new Set(videoRows.map(item => item.storyboardId)),
    new Set([sb1Id, sb2Id]),
  )

  const merges = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.episodeId, episodeId))
    .all()
  const activeMerges = merges.filter(item => !item.deletedAt)
  const archivedMerges = merges.filter(item => item.deletedAt)
  assert.equal(merges.length, 2)
  assert.equal(activeMerges.length, 1)
  assert.equal(archivedMerges.length, 1)
  assert.equal(activeMerges[0].storyboardVersionId, v1.id)
  assert.equal(activeMerges[0].mergedUrl, 'static/merged/v1.mp4')

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(episode.videoUrl, 'static/merged/v1.mp4')
})

test('versioned storyboard and merge routes return only the selected version data', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '增加镜头' })
  lockEpisodeStoryboardVersion(episodeId, v2.id)

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v1.id,
    dramaId,
    title: 'V1 成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v1.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    title: 'V2 成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'processing',
    createdAt: ts,
  }).run()

  const storyboardResp = await episodesApp.request(`/${episodeId}/storyboards?storyboard_version_id=${v2.id}`)
  assert.equal(storyboardResp.status, 200)
  const storyboardJson = await storyboardResp.json()
  assert.equal(storyboardJson.data.length, 1)
  assert.equal(storyboardJson.data[0].title, 'V2 镜头')
  assert.equal(storyboardJson.data[0].storyboard_version_id, v2.id)

  const mergeResp = await mergeApp.request(`/episodes/${episodeId}/merge?storyboard_version_id=${v1.id}`)
  assert.equal(mergeResp.status, 200)
  const mergeJson = await mergeResp.json()
  assert.equal(mergeJson.data.storyboard_version_id, v1.id)
  assert.equal(mergeJson.data.merged_url, 'static/merged/v1.mp4')
  assert.equal(mergeJson.data.status, 'completed')
})

test('merge history lists retained outputs and can reselect a completed current-version merge', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '增加镜头' })
  lockEpisodeStoryboardVersion(episodeId, v2.id)

  const historicalV1Res = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v1.id,
    dramaId,
    title: 'V1 旧成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v1-history.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  const archivedV2Res = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    title: 'V2 旧成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v2-old.mp4',
    createdAt: ts,
    completedAt: ts,
    deletedAt: ts,
  }).run()
  const currentV2Res = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    title: 'V2 当前成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v2-current.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  const wrongDramaMergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId: dramaId + 999,
    title: 'V2 串项目成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/wrong-drama.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/v2-current.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const historyResponse = await mergeApp.request(`/episodes/${episodeId}/merge-history?storyboard_version_id=${v2.id}`)
  assert.equal(historyResponse.status, 200)
  const historyJson = await historyResponse.json() as any
  assert.equal(historyJson.data.length, 2)
  assert.equal(historyJson.data.some((item: any) => item.id === Number(wrongDramaMergeRes.lastInsertRowid)), false)
  assert.equal(historyJson.data.find((item: any) => item.id === Number(currentV2Res.lastInsertRowid))?.selected, true)
  assert.equal(historyJson.data.find((item: any) => item.id === Number(archivedV2Res.lastInsertRowid))?.archived, true)

  const statusResponse = await mergeApp.request(`/episodes/${episodeId}/merge?storyboard_version_id=${v2.id}`)
  assert.equal(statusResponse.status, 200)
  const statusJson = await statusResponse.json() as any
  assert.equal(statusJson.data.merged_url, 'static/merged/v2-current.mp4')
  assert.equal(statusJson.data.selected, true)

  const selectResponse = await mergeApp.request(`/episodes/${episodeId}/merge-history/${Number(archivedV2Res.lastInsertRowid)}/select`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyboard_version_id: v2.id }),
  })
  assert.equal(selectResponse.status, 200)
  const selectJson = await selectResponse.json() as any
  assert.equal(selectJson.data.selected, true)
  assert.equal(selectJson.data.merged_url, 'static/merged/v2-old.mp4')

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.videoUrl, 'static/merged/v2-old.mp4')
  const merges = db.select().from(schema.videoMerges).all()
  assert.equal(merges.find(item => item.id === Number(archivedV2Res.lastInsertRowid))?.deletedAt, null)
  assert.ok(merges.find(item => item.id === Number(currentV2Res.lastInsertRowid))?.deletedAt)
  assert.equal(merges.find(item => item.id === Number(historicalV1Res.lastInsertRowid))?.deletedAt, null)
  assert.equal(merges.find(item => item.id === Number(wrongDramaMergeRes.lastInsertRowid))?.deletedAt, null)

  const selectedStatusResponse = await mergeApp.request(`/episodes/${episodeId}/merge?storyboard_version_id=${v2.id}`)
  assert.equal(selectedStatusResponse.status, 200)
  const selectedStatusJson = await selectedStatusResponse.json() as any
  assert.equal(selectedStatusJson.data.id, Number(archivedV2Res.lastInsertRowid))
  assert.equal(selectedStatusJson.data.merged_url, 'static/merged/v2-old.mp4')
  assert.equal(selectedStatusJson.data.current_merge_id, Number(archivedV2Res.lastInsertRowid))
  assert.equal(selectedStatusJson.data.current_merged_url, 'static/merged/v2-old.mp4')
  assert.equal(selectedStatusJson.data.selected, true)

  const failedLaterMergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    title: 'V2 后来的失败成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'failed',
    errorMsg: 'ffmpeg failed',
    createdAt: ts,
    completedAt: ts,
  }).run()
  const afterFailedStatusResponse = await mergeApp.request(`/episodes/${episodeId}/merge?storyboard_version_id=${v2.id}`)
  assert.equal(afterFailedStatusResponse.status, 200)
  const afterFailedStatusJson = await afterFailedStatusResponse.json() as any
  assert.equal(afterFailedStatusJson.data.id, Number(failedLaterMergeRes.lastInsertRowid))
  assert.equal(afterFailedStatusJson.data.status, 'failed')
  assert.equal(afterFailedStatusJson.data.merged_url, null)
  assert.equal(afterFailedStatusJson.data.current_merge_id, Number(archivedV2Res.lastInsertRowid))
  assert.equal(afterFailedStatusJson.data.current_merged_url, 'static/merged/v2-old.mp4')
  assert.equal(afterFailedStatusJson.data.selected, false)
  assert.equal(afterFailedStatusJson.data.latest, true)

  const historicalSelectResponse = await mergeApp.request(`/episodes/${episodeId}/merge-history/${Number(historicalV1Res.lastInsertRowid)}/select`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyboard_version_id: v1.id }),
  })
  assert.equal(historicalSelectResponse.status, 400)

  const wrongDramaSelectResponse = await mergeApp.request(`/episodes/${episodeId}/merge-history/${Number(wrongDramaMergeRes.lastInsertRowid)}/select`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyboard_version_id: v2.id }),
  })
  assert.equal(wrongDramaSelectResponse.status, 400)
})

test('merge routes reject deleted episodes before reading or writing current output', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: version.id,
    dramaId,
    title: '删除集成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/deleted-episode.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const statusResponse = await mergeApp.request(`/episodes/${episodeId}/merge?storyboard_version_id=${version.id}`)
  assert.equal(statusResponse.status, 400)
  assert.match((await statusResponse.json() as any).message, /Episode not found/)

  const historyResponse = await mergeApp.request(`/episodes/${episodeId}/merge-history?storyboard_version_id=${version.id}`)
  assert.equal(historyResponse.status, 400)
  assert.match((await historyResponse.json() as any).message, /Episode not found/)

  const selectResponse = await mergeApp.request(`/episodes/${episodeId}/merge-history/${Number(mergeRes.lastInsertRowid)}/select`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyboard_version_id: version.id }),
  })
  assert.equal(selectResponse.status, 400)
  assert.match((await selectResponse.json() as any).message, /Episode not found/)

  const mergeResponse = await mergeApp.request(`/episodes/${episodeId}/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyboard_version_id: version.id }),
  })
  assert.equal(mergeResponse.status, 400)
  assert.match((await mergeResponse.json() as any).message, /Episode not found/)

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.videoUrl, null)
})

test('compose history lists retained shot outputs and can reselect a completed current-version compose', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '增加镜头' })
  lockEpisodeStoryboardVersion(episodeId, v2.id)

  const v1ShotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    videoUrl: 'static/videos/v1.mp4',
    composedVideoUrl: 'static/composed/v1-current.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v2ShotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头',
    videoUrl: 'static/videos/v2.mp4',
    ttsAudioUrl: 'static/audio/current.mp3',
    subtitleUrl: 'static/subtitles/current.srt',
    composedVideoUrl: 'static/composed/v2-current.mp4',
    status: 'compose_completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v1ShotId = Number(v1ShotRes.lastInsertRowid)
  const v2ShotId = Number(v2ShotRes.lastInsertRowid)

  const v1ComposeRes = db.insert(schema.videoComposes).values({
    storyboardId: v1ShotId,
    episodeId,
    storyboardVersionId: v1.id,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'completed',
    sourceVideoUrl: 'static/videos/v1.mp4',
    composedVideoUrl: 'static/composed/v1-current.mp4',
    duration: 8,
    createdAt: ts,
    completedAt: ts,
  }).run()
  const oldV2ComposeRes = db.insert(schema.videoComposes).values({
    storyboardId: v2ShotId,
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'completed',
    sourceVideoUrl: 'static/videos/v2.mp4',
    ttsAudioUrl: 'static/audio/old.mp3',
    subtitleUrl: 'static/subtitles/old.srt',
    composedVideoUrl: 'static/composed/v2-old.mp4',
    duration: 8,
    createdAt: ts,
    completedAt: ts,
  }).run()
  const currentV2ComposeRes = db.insert(schema.videoComposes).values({
    storyboardId: v2ShotId,
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'completed',
    sourceVideoUrl: 'static/videos/v2.mp4',
    ttsAudioUrl: 'static/audio/current.mp3',
    subtitleUrl: 'static/subtitles/current.srt',
    composedVideoUrl: 'static/composed/v2-current.mp4',
    duration: 8,
    createdAt: ts,
    completedAt: ts,
  }).run()
  const wrongDramaComposeRes = db.insert(schema.videoComposes).values({
    storyboardId: v2ShotId,
    episodeId,
    storyboardVersionId: v2.id,
    dramaId: dramaId + 999,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'completed',
    sourceVideoUrl: 'static/videos/v2.mp4',
    composedVideoUrl: 'static/composed/wrong-drama.mp4',
    duration: 8,
    createdAt: ts,
    completedAt: ts,
  }).run()
  const currentMergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    title: 'V2 当前整集成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v2-current.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/v2-current.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const historyResponse = await composeApp.request(`/storyboards/${v2ShotId}/compose-history`)
  assert.equal(historyResponse.status, 200)
  const historyJson = await historyResponse.json() as any
  assert.equal(historyJson.data.length, 2)
  assert.equal(historyJson.data.some((item: any) => item.id === Number(wrongDramaComposeRes.lastInsertRowid)), false)
  assert.equal(historyJson.data.find((item: any) => item.id === Number(currentV2ComposeRes.lastInsertRowid))?.selected, true)

  const selectResponse = await composeApp.request(`/storyboards/${v2ShotId}/compose-history/${Number(oldV2ComposeRes.lastInsertRowid)}/select`, {
    method: 'POST',
  })
  assert.equal(selectResponse.status, 200)
  const selectJson = await selectResponse.json() as any
  assert.equal(selectJson.data.selected, true)
  assert.equal(selectJson.data.composed_video_url, 'static/composed/v2-old.mp4')

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, v2ShotId)).all()
  assert.equal(storyboard.composedVideoUrl, 'static/composed/v2-old.mp4')
  assert.equal(storyboard.ttsAudioUrl, 'static/audio/old.mp3')
  assert.equal(storyboard.subtitleUrl, 'static/subtitles/old.srt')
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(currentMergeRes.lastInsertRowid)))
    .all()
  assert.ok(merge.deletedAt)
  assert.equal(episode.videoUrl, null)

  const historicalSelectResponse = await composeApp.request(`/storyboards/${v1ShotId}/compose-history/${Number(v1ComposeRes.lastInsertRowid)}/select`, {
    method: 'POST',
  })
  assert.equal(historicalSelectResponse.status, 400)

  const wrongDramaSelectResponse = await composeApp.request(`/storyboards/${v2ShotId}/compose-history/${Number(wrongDramaComposeRes.lastInsertRowid)}/select`, {
    method: 'POST',
  })
  assert.equal(wrongDramaSelectResponse.status, 400)
})

test('compose history rejects deleted episodes before reading or selecting output', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '删除集合成镜头',
    videoUrl: 'static/videos/current.mp4',
    composedVideoUrl: 'static/composed/current.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  const composeRes = db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId,
    storyboardVersionId: version.id,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'completed',
    sourceVideoUrl: 'static/videos/current.mp4',
    composedVideoUrl: 'static/composed/current.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const historyResponse = await composeApp.request(`/storyboards/${storyboardId}/compose-history`)
  assert.equal(historyResponse.status, 400)
  assert.match((await historyResponse.json() as any).message, /Episode not found/)

  const selectResponse = await composeApp.request(`/storyboards/${storyboardId}/compose-history/${Number(composeRes.lastInsertRowid)}/select`, {
    method: 'POST',
  })
  assert.equal(selectResponse.status, 400)
  assert.match((await selectResponse.json() as any).message, /Episode not found|历史分镜版本/)

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.composedVideoUrl, 'static/composed/current.mp4')
})

test('historical storyboard versions reject mutating routes while reads still work', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '增加镜头' })

  const v1ShotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    videoUrl: 'static/videos/v1.mp4',
    composedVideoUrl: 'static/composed/v1.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头',
    videoUrl: 'static/videos/v2.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'completed',
    inputSnapshot: JSON.stringify({ storyboard_version_id: v2.id }),
    outputSnapshot: JSON.stringify({ storyboard_version_id: v2.id }),
    verificationStatus: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const readResp = await mergeApp.request(`/episodes/${episodeId}/merge?storyboard_version_id=${v1.id}`)
  assert.equal(readResp.status, 200)

  const updateResp = await storyboardsApp.request(`/${Number(v1ShotRes.lastInsertRowid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '不该改旧版本' }),
  })
  assert.equal(updateResp.status, 400)
  const updateJson = await updateResp.json()
  assert.match(updateJson.message, /历史分镜版本 V1 为只读/)

  const composeResp = await composeApp.request(`/storyboards/${Number(v1ShotRes.lastInsertRowid)}/compose`, {
    method: 'POST',
  })
  assert.equal(composeResp.status, 400)

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, Number(v1ShotRes.lastInsertRowid)))
    .all()
  assert.equal(storyboard.title, 'V1 镜头')
})

test('storyboard rebreak returns immediately and leaves the new version running in the background', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  db.update(schema.episodes)
    .set({ content: 'Wing enters the alley. Wing sees the silver key.', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  attachTextConfig(ts)

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    imagePrompt: 'Wing in alley',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Promise<Response>(() => {})) as typeof fetch
  try {
    const response = await withTimeout(episodesApp.request(`/${episodeId}/storyboard-versions/rebreak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_storyboard_version_id: v1.id,
        instruction: '节奏更快，增加反应镜头',
      }),
    }), 300)

    assert.equal(response.status, 200)
    const body = await response.json() as any
    assert.equal(body.data.queued, true)
    assert.equal(body.data.storyboard_version.source_version_id, v1.id)

    const [stageRun] = db.select().from(schema.episodeStageRuns)
      .where(eq(schema.episodeStageRuns.episodeId, episodeId))
      .all()
      .filter(item => item.stageType === 'storyboard')
    assert.equal(stageRun.status, 'processing')
    assert.match(stageRun.inputSnapshot || '', /source_storyboard_version_id/)

    const versions = listEpisodeStoryboardVersions(episodeId)
    assert.equal(versions.length, 2)
    assert.equal(versions[1].sourceVersionId, v1.id)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('full storyboard rebreak accepts empty instructions and does not send source shots to the model', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  db.update(schema.episodes)
    .set({ content: 'Wing enters the alley. Wing sees the silver key.', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  attachTextConfig(ts)

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'SOURCE_SHOT_SHOULD_NOT_BE_SENT',
    description: 'SOURCE_DESCRIPTION_SHOULD_NOT_BE_SENT',
    imagePrompt: 'old source prompt',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  let capturedRequestBody = ''
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedRequestBody = String(init?.body || '')
    return new Promise<Response>(() => {})
  }) as typeof fetch
  try {
    const response = await withTimeout(episodesApp.request(`/${episodeId}/storyboard-versions/rebreak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'full_rebreak_from_script',
        source_storyboard_version_id: v1.id,
      }),
    }), 300)

    assert.equal(response.status, 200)
    const body = await response.json() as any
    assert.equal(body.data.queued, true)
    assert.equal(body.data.storyboard_version.source_version_id, v1.id)

    const [stageRun] = db.select().from(schema.episodeStageRuns)
      .where(eq(schema.episodeStageRuns.episodeId, episodeId))
      .all()
      .filter(item => item.stageType === 'storyboard')
    assert.match(stageRun.inputSnapshot || '', /full_rebreak_from_script/)
    assert.doesNotMatch(capturedRequestBody, /SOURCE_SHOT_SHOULD_NOT_BE_SENT/)
    assert.doesNotMatch(capturedRequestBody, /SOURCE_DESCRIPTION_SHOULD_NOT_BE_SENT/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('optimize storyboard rebreak can use a historical version as the source', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  db.update(schema.episodes)
    .set({ content: 'Wing enters the alley. Wing sees the silver key.', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  attachTextConfig(ts)

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 历史好版本镜头',
    imagePrompt: 'Wing in alley',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: v1.id,
    rebreakInstruction: '让 V1 成为历史版本',
  })

  let capturedRequestBody = ''
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedRequestBody = String(init?.body || '')
    return new Promise<Response>(() => {})
  }) as typeof fetch
  try {
    const response = await withTimeout(episodesApp.request(`/${episodeId}/storyboard-versions/rebreak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'optimize_from_version',
        source_storyboard_version_id: v1.id,
        instruction: '保留这版密度，只增强情绪推进',
      }),
    }), 300)

    assert.equal(response.status, 200)
    const body = await response.json() as any
    assert.equal(body.data.queued, true)
    assert.equal(body.data.storyboard_version.source_version_id, v1.id)
    assert.match(capturedRequestBody, /V1 历史好版本镜头/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('grid split refuses to write cells back into a historical storyboard version', async () => {
  const { episodeId, ts } = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '改节奏' })

  const v1ShotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'completed',
    inputSnapshot: JSON.stringify({ storyboard_version_id: v2.id }),
    outputSnapshot: JSON.stringify({ storyboard_version_id: v2.id }),
    verificationStatus: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const imageRes = db.insert(schema.imageGenerations).values({
    status: 'completed',
    localPath: 'static/images/grid.png',
    imageType: 'grid',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resp = await gridApp.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: Number(imageRes.lastInsertRowid),
      rows: 1,
      cols: 1,
      assignments: [{
        storyboard_id: Number(v1ShotRes.lastInsertRowid),
        frame_type: 'first_frame',
      }],
    }),
  })

  assert.equal(resp.status, 400)
  const json = await resp.json()
  assert.match(json.message, /历史分镜版本 V1 为只读/)
})

test('storyboard sv query resolves version_number instead of storyboard_version_id', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const anotherFixture = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  ensureEpisodeStoryboardVersion(anotherFixture.episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '增加镜头' })

  assert.notEqual(v2.id, v2.versionNumber)

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resp = await episodesApp.request(`/${episodeId}/storyboards?sv=${v2.versionNumber}`)
  assert.equal(resp.status, 200)
  const json = await resp.json()

  assert.equal(json.data.length, 1)
  assert.equal(json.data[0].title, 'V2 镜头')
  assert.equal(json.data[0].storyboard_version_id, v2.id)
})

test('invalid storyboard version queries return a client error', async () => {
  const { episodeId } = seedEpisodeFixture()
  ensureEpisodeStoryboardVersion(episodeId)

  const resp = await episodesApp.request(`/${episodeId}/stage-runs?storyboard_version_id=999999`)
  assert.equal(resp.status, 400)
  const json = await resp.json()
  assert.match(json.message, /不属于当前集/)
})

test('locked storyboard versions block shot edits but allow repair production fields', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const shotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '锁定前标题',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(shotRes.lastInsertRowid)

  const lockResp = await episodesApp.request(`/${episodeId}/storyboard-versions/${version.id}/lock`, { method: 'POST' })
  assert.equal(lockResp.status, 200)

  const editResp = await storyboardsApp.request(`/${storyboardId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '锁定后不应直接改镜头' }),
  })
  assert.equal(editResp.status, 400)

  const repairResp = await storyboardsApp.request(`/${storyboardId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      marked_for_repair: true,
      repair_video_prompt: '补救这个镜头',
      repair_reference_mode: 'first_last',
    }),
  })
  assert.equal(repairResp.status, 200)
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.title, '锁定前标题')
  assert.equal(storyboard.markedForRepair, true)
  assert.equal(storyboard.repairVideoPrompt, '补救这个镜头')
})

test('locked storyboard versions allow prompt-only video prompt saves without clearing video outputs', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const shotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '锁定前标题',
    duration: 5,
    videoPrompt: '旧视频 prompt',
    videoUrl: 'static/videos/shot-old.mp4',
    selectedVideoGenId: 456,
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(shotRes.lastInsertRowid)

  const lockResp = await episodesApp.request(`/${episodeId}/storyboard-versions/${version.id}/lock`, { method: 'POST' })
  assert.equal(lockResp.status, 200)

  const savePromptResp = await storyboardsApp.request(`/${storyboardId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      video_prompt: '新视频 prompt',
      preserve_video_outputs: true,
    }),
  })
  assert.equal(savePromptResp.status, 200)
  let [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.videoPrompt, '新视频 prompt')
  assert.equal(storyboard.videoUrl, 'static/videos/shot-old.mp4')
  assert.equal(storyboard.selectedVideoGenId, 456)
  assert.equal(storyboard.status, 'completed')

  const mixedEditResp = await storyboardsApp.request(`/${storyboardId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      video_prompt: '不应保存',
      title: '锁定后不应改标题',
      preserve_video_outputs: true,
    }),
  })
  assert.equal(mixedEditResp.status, 400)
  ;[storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.videoPrompt, '新视频 prompt')
  assert.equal(storyboard.title, '锁定前标题')
})

test('duplicating a locked storyboard version copies shots and bindings but not segment outputs', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '复制场景',
    time: '夜',
    prompt: '复制场景夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '复制角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '复制道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({
    episodeId,
    characterId: Number(characterRes.lastInsertRowid),
    createdAt: ts,
  }).run()
  db.insert(schema.episodeProps).values({
    episodeId,
    propId: Number(propRes.lastInsertRowid),
    createdAt: ts,
  }).run()
  db.insert(schema.episodeScenes).values({
    episodeId,
    sceneId: Number(sceneRes.lastInsertRowid),
    createdAt: ts,
  }).run()
  const shotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    sceneId: Number(sceneRes.lastInsertRowid),
    storyboardNumber: 1,
    title: '原版本镜头',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(shotRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({
    storyboardId,
    characterId: Number(characterRes.lastInsertRowid),
  }).run()
  db.insert(schema.storyboardProps).values({
    storyboardId,
    propId: Number(propRes.lastInsertRowid),
  }).run()
  const segmentRes = db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: version.id,
    segmentNumber: 1,
    title: '旧片段',
    duration: 10,
    videoUrl: 'static/videos/segment.mp4',
    selectedVideoGenId: 123,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.segmentStoryboards).values({
    segmentId: Number(segmentRes.lastInsertRowid),
    storyboardId,
    position: 1,
    createdAt: ts,
  }).run()
  lockEpisodeStoryboardVersion(episodeId, version.id)

  const duplicateResp = await episodesApp.request(`/${episodeId}/storyboard-versions/${version.id}/duplicate`, { method: 'POST' })
  assert.equal(duplicateResp.status, 200)
  const duplicateJson = await duplicateResp.json() as any
  const nextVersionId = duplicateJson.data.storyboard_version.id
  assert.ok(nextVersionId)
  assert.equal(duplicateJson.data.storyboard_version.locked_at, null)

  const copiedShots = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, nextVersionId))
    .all()
  assert.equal(copiedShots.length, 1)
  assert.equal(copiedShots[0].title, '原版本镜头')
  assert.equal(copiedShots[0].sceneId, Number(sceneRes.lastInsertRowid))
  assert.equal(db.select().from(schema.storyboardCharacters).where(eq(schema.storyboardCharacters.storyboardId, copiedShots[0].id)).all().length, 1)
  assert.equal(db.select().from(schema.storyboardProps).where(eq(schema.storyboardProps.storyboardId, copiedShots[0].id)).all().length, 1)
  assert.deepEqual(
    db.select().from(schema.assetOccurrences)
      .where(eq(schema.assetOccurrences.storyboardId, copiedShots[0].id)).all()
      .map(item => item.roleInScene)
      .sort(),
    ['character', 'prop', 'scene'],
  )
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(isNull(schema.assetOccurrences.storyboardId)).all().length,
    3,
  )
  assert.equal(db.select().from(schema.segments).where(eq(schema.segments.storyboardVersionId, nextVersionId)).all().length, 0)

  const editCopyResp = await storyboardsApp.request(`/${copiedShots[0].id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '复制后可编辑' }),
  })
  assert.equal(editCopyResp.status, 200)
})

test('duplicating a historical storyboard version creates a new editable copy without mutating the source', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v1ShotRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 保留镜头',
    description: '旧版本镜头描述',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v1ShotId = Number(v1ShotRes.lastInsertRowid)

  createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: v1.id,
    rebreakInstruction: '创建 V2 让 V1 变成历史版本',
  })

  const duplicateResp = await episodesApp.request(`/${episodeId}/storyboard-versions/${v1.id}/duplicate`, { method: 'POST' })
  assert.equal(duplicateResp.status, 200)
  const duplicateJson = await duplicateResp.json() as any
  const copiedVersion = duplicateJson.data.storyboard_version
  assert.ok(copiedVersion.id)
  assert.equal(copiedVersion.source_version_id, v1.id)
  assert.equal(copiedVersion.locked_at, null)

  const copiedShots = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, copiedVersion.id))
    .all()
  assert.equal(copiedShots.length, 1)
  assert.equal(copiedShots[0].title, 'V1 保留镜头')

  const editCopyResp = await storyboardsApp.request(`/${copiedShots[0].id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '复制后可编辑' }),
  })
  assert.equal(editCopyResp.status, 200)

  const [sourceShot] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, v1ShotId))
    .all()
  assert.equal(sourceShot.title, 'V1 保留镜头')
})

test('segment preview is read-only before lock and auto arrange persists only after lock', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  for (let i = 0; i < 3; i += 1) {
    db.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: i + 1,
      title: `镜头 ${i + 1}`,
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }

  const previewResp = await segmentsApp.request(`/preview?episode_id=${episodeId}&storyboard_version_id=${version.id}`)
  assert.equal(previewResp.status, 200)
  const previewJson = await previewResp.json() as any
  assert.equal(previewJson.data.length, 1)
  assert.equal(previewJson.data[0].draft, true)
  assert.equal(previewJson.data[0].video_prompt || '', '')
  assert.equal(previewJson.data[0].story_context || '', '')
  assert.equal(db.select().from(schema.segments).all().length, 0)

  const unlockedArrangeResp = await segmentsApp.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, storyboard_version_id: version.id }),
  })
  assert.equal(unlockedArrangeResp.status, 400)

  lockEpisodeStoryboardVersion(episodeId, version.id)
  const lockedArrangeResp = await segmentsApp.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, storyboard_version_id: version.id }),
  })
  assert.equal(lockedArrangeResp.status, 201)
  assert.equal(db.select().from(schema.segments).all().length, 1)
  assert.equal(db.select().from(schema.segments).all()[0].videoPrompt || '', '')
  assert.equal(db.select().from(schema.segments).all()[0].storyContext || '', '')
})

test('storyboard version lock refuses in-flight storyboard generation', () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'processing',
    inputSnapshot: JSON.stringify({ storyboard_version_id: version.id }),
    createdAt: ts,
    updatedAt: ts,
    startedAt: ts,
  }).run()

  assert.throws(
    () => lockEpisodeStoryboardVersion(episodeId, version.id),
    /分镜拆解仍在处理中/,
  )
})

test('storyboard version lock ignores stale unscoped storyboard runs from older versions', () => {
  const { episodeId } = seedEpisodeFixture()
  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'failed',
    errorMessage: '旧分镜失败记录',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:00:00.000Z',
  }).run()
  const version = ensureEpisodeStoryboardVersion(episodeId)

  assert.doesNotThrow(() => lockEpisodeStoryboardVersion(episodeId, version.id))
})

test('auto arrange refuses failed storyboard stage even when the version is locked', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  for (let i = 0; i < 3; i += 1) {
    db.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: i + 1,
      title: `镜头 ${i + 1}`,
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }
  lockEpisodeStoryboardVersion(episodeId, version.id)
  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'failed',
    inputSnapshot: JSON.stringify({ storyboard_version_id: version.id }),
    errorMessage: 'AI 分镜拆解场景绑定明显不足',
    verificationStatus: 'failed',
    createdAt: ts,
    updatedAt: ts,
    startedAt: ts,
    completedAt: ts,
  }).run()

  const response = await segmentsApp.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, storyboard_version_id: version.id }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.error || body.message || '', /场景绑定明显不足|分镜拆解/)
  assert.equal(db.select().from(schema.segments).all().length, 0)
})

test('failed storyboard stage blocks segment context, prompt compile, and video submit', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  db.update(schema.episodes)
    .set({
      content: '林雨拿起旧钥匙，走进旧走廊。',
      scriptContent: '林雨拿起旧钥匙，走进旧走廊。',
      updatedAt: ts,
    })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  for (let i = 0; i < 3; i += 1) {
    db.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: i + 1,
      title: `镜头 ${i + 1}`,
      description: `林雨在旧走廊推进动作 ${i + 1}`,
      action: `动作 ${i + 1}`,
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }
  lockEpisodeStoryboardVersion(episodeId, version.id)
  const arrangeResp = await segmentsApp.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, storyboard_version_id: version.id }),
  })
  assert.equal(arrangeResp.status, 201)
  const [segment] = db.select().from(schema.segments).all()
  assert.ok(segment)

  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'failed',
    inputSnapshot: JSON.stringify({ storyboard_version_id: version.id }),
    errorMessage: 'AI 分镜拆解场景绑定明显不足',
    verificationStatus: 'failed',
    createdAt: ts,
    updatedAt: ts,
    startedAt: ts,
    completedAt: ts,
  }).run()

  let storyContextCalls = 0
  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => {
    storyContextCalls += 1
    return '林雨拿起旧钥匙走进旧走廊，紧张地寻找出口。'
  })
  let promptCompilerCalls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    promptCompilerCalls += 1
    return '画面：林雨在旧走廊握住旧钥匙。'
  })

  const contextResp = await segmentsApp.request(`/${segment.id}/story-context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force: true }),
  })
  assert.equal(contextResp.status, 400)
  const contextBody = await contextResp.json() as any
  assert.match(contextBody.error || contextBody.message || '', /场景绑定明显不足|分镜拆解/)
  assert.equal(storyContextCalls, 0)

  const compileResp = await promptCompileApp.request('/compile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, target_type: 'segment', segment_id: segment.id }),
  })
  assert.equal(compileResp.status, 400)
  const compileBody = await compileResp.json() as any
  assert.match(compileBody.error || compileBody.message || '', /场景绑定明显不足|分镜拆解/)
  assert.equal(storyContextCalls, 0)
  assert.equal(promptCompilerCalls, 0)

  const videoResp = await videosApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      target_type: 'segment',
      segment_id: segment.id,
      prompt: '画面：林雨在旧走廊握住旧钥匙。',
    }),
  })
  assert.equal(videoResp.status, 400)
  const videoBody = await videoResp.json() as any
  assert.match(videoBody.error || videoBody.message || '', /场景绑定明显不足|分镜拆解/)
  assert.equal(db.select().from(schema.videoGenerations).all().length, 0)
})

test('save_storyboards refuses to replace a locked version and preserves existing segments', async () => {
  const { dramaId, episodeId } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: version.id })

  await tools.saveStoryboards.execute({
    storyboards: [
      { shot_number: 1, title: '旧镜头 1', description: '旧镜头 1', duration: 5 },
      { shot_number: 2, title: '旧镜头 2', description: '旧镜头 2', duration: 5 },
    ] as any,
  })
  lockEpisodeStoryboardVersion(episodeId, version.id)

  const arrangeResp = await segmentsApp.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, storyboard_version_id: version.id }),
  })
  assert.equal(arrangeResp.status, 201)
  const [segment] = db.select().from(schema.segments).all()
  assert.ok(segment)

  await assert.rejects(
    () => tools.saveStoryboards.execute({
      storyboards: [
        { shot_number: 1, title: '新镜头 1', description: '新镜头 1', duration: 5 },
        { shot_number: 2, title: '新镜头 2', description: '新镜头 2', duration: 5 },
      ] as any,
    }),
    /已锁定/,
  )

  const [updatedSegment] = db.select().from(schema.segments).where(eq(schema.segments.id, segment.id)).all()
  assert.equal(updatedSegment.status, 'pending')
  assert.equal(updatedSegment.deletedAt, null)
  const savedTitles = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, version.id))
    .all()
    .map(item => item.title)
  assert.deepEqual(savedTitles, ['旧镜头 1', '旧镜头 2'])
})

test('auto-arrange rebuilds stale segments whose links no longer resolve to live storyboards', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const oldStoryboardIds = [1, 2].map((num) => Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: num,
    title: `旧镜头 ${num}`,
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid))
  lockEpisodeStoryboardVersion(episodeId, version.id)

  const firstArrangeResp = await segmentsApp.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, storyboard_version_id: version.id }),
  })
  assert.equal(firstArrangeResp.status, 201)
  const [staleSegment] = db.select().from(schema.segments).all()
  assert.ok(staleSegment)

  db.delete(schema.storyboards).where(eq(schema.storyboards.id, oldStoryboardIds[0])).run()
  db.delete(schema.storyboards).where(eq(schema.storyboards.id, oldStoryboardIds[1])).run()
  ;[1, 2].forEach((num) => {
    db.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: num,
      title: `新镜头 ${num}`,
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    }).run()
  })

  const rebuildResp = await segmentsApp.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episodeId, storyboard_version_id: version.id }),
  })
  const rebuildJson = await rebuildResp.json() as any
  assert.equal(rebuildResp.status, 201, rebuildJson.message || JSON.stringify(rebuildJson))
  assert.equal(rebuildJson.data.length, 1)
  assert.equal(rebuildJson.data[0].storyboards.length, 2)

  const [oldSegment] = db.select().from(schema.segments).where(eq(schema.segments.id, staleSegment.id)).all()
  assert.equal(oldSegment.status, 'outdated')
  assert.ok(oldSegment.deletedAt)
})

test('segment split replaces the edited segment and keeps the old version as outdated history', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardIds = [1, 2, 3].map((num) => {
    const res = db.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: num,
      title: `镜头 ${num}`,
      duration: 4,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    return Number(res.lastInsertRowid)
  })
  lockEpisodeStoryboardVersion(episodeId, version.id)
  const segmentRes = db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: version.id,
    segmentNumber: 1,
    title: '原片段',
    duration: 12,
    status: 'active',
    videoUrl: 'static/videos/old-segment.mp4',
    selectedVideoGenId: 123,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const segmentId = Number(segmentRes.lastInsertRowid)
  storyboardIds.forEach((storyboardId, index) => {
    db.insert(schema.segmentStoryboards).values({
      segmentId,
      storyboardId,
      position: index + 1,
      createdAt: ts,
    }).run()
  })

  const splitResp = await segmentsApp.request(`/${segmentId}/split`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyboard_id: storyboardIds[1] }),
  })
  assert.equal(splitResp.status, 200)
  const splitJson = await splitResp.json() as any
  assert.equal(splitJson.data.segments.length, 2)
  assert.equal(splitJson.data.segments[0].duration, 4)
  assert.equal(splitJson.data.segments[1].duration, 8)
  assert.equal(splitJson.data.segments[0].storyboards.map((item: any) => item.id).join(','), String(storyboardIds[0]))
  assert.equal(splitJson.data.segments[1].storyboards.map((item: any) => item.id).join(','), storyboardIds.slice(1).join(','))
  assert.ok(splitJson.data.warnings.length >= 1)

  const [oldSegment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(oldSegment.status, 'outdated')
  assert.ok(oldSegment.deletedAt)
  assert.equal(oldSegment.videoUrl, 'static/videos/old-segment.mp4')

  const activeSegments = db.select().from(schema.segments)
    .where(eq(schema.segments.storyboardVersionId, version.id))
    .all()
    .filter((row) => !row.deletedAt && row.status !== 'outdated')
  assert.equal(activeSegments.length, 2)
  assert.deepEqual(activeSegments.map((row) => row.segmentNumber), [1, 2])
  assert.deepEqual(activeSegments.map((row) => row.videoPrompt || ''), ['', ''])
  assert.deepEqual(activeSegments.map((row) => row.storyContext || ''), ['', ''])
})

test('segment merge respects the 15s hard limit and preserves shot order on valid merges', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardIds = [1, 2, 3, 4].map((num) => {
    const res = db.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: num,
      title: `镜头 ${num}`,
      duration: num < 3 ? 8 : 5,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    return Number(res.lastInsertRowid)
  })
  lockEpisodeStoryboardVersion(episodeId, version.id)

  const makeSegment = (segmentNumber: number, ids: number[], duration: number) => {
    const res = db.insert(schema.segments).values({
      episodeId,
      storyboardVersionId: version.id,
      segmentNumber,
      title: `片段 ${segmentNumber}`,
      duration,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    }).run()
    const segmentId = Number(res.lastInsertRowid)
    ids.forEach((storyboardId, index) => {
      db.insert(schema.segmentStoryboards).values({
        segmentId,
        storyboardId,
        position: index + 1,
        createdAt: ts,
      }).run()
    })
    return segmentId
  }

  const tooLongA = makeSegment(1, [storyboardIds[0]], 8)
  const tooLongB = makeSegment(2, [storyboardIds[1]], 8)
  const tooLongResp = await segmentsApp.request(`/${tooLongB}/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ direction: 'previous' }),
  })
  assert.equal(tooLongResp.status, 400)
  assert.equal(
    db.select().from(schema.segments).where(eq(schema.segments.id, tooLongA)).all()[0].status,
    'active',
  )
  assert.equal(
    db.select().from(schema.segments).where(eq(schema.segments.id, tooLongB)).all()[0].status,
    'active',
  )

  db.update(schema.segments).set({ deletedAt: now(), status: 'outdated' }).where(eq(schema.segments.id, tooLongA)).run()
  db.update(schema.segments).set({ deletedAt: now(), status: 'outdated' }).where(eq(schema.segments.id, tooLongB)).run()
  const validA = makeSegment(1, [storyboardIds[2]], 5)
  const validB = makeSegment(2, [storyboardIds[3]], 5)

  const mergeResp = await segmentsApp.request(`/${validB}/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ direction: 'previous' }),
  })
  assert.equal(mergeResp.status, 200)
  const mergeJson = await mergeResp.json() as any
  assert.equal(mergeJson.data.segments.length, 1)
  assert.equal(mergeJson.data.segments[0].duration, 10)
  assert.deepEqual(
    mergeJson.data.segments[0].storyboards.map((item: any) => item.id),
    [storyboardIds[2], storyboardIds[3]],
  )
  assert.equal(db.select().from(schema.segments).where(eq(schema.segments.id, validA)).all()[0].status, 'outdated')
  assert.equal(db.select().from(schema.segments).where(eq(schema.segments.id, validB)).all()[0].status, 'outdated')
  const [mergedSegment] = db.select().from(schema.segments)
    .where(eq(schema.segments.id, mergeJson.data.segments[0].id))
    .all()
  assert.equal(mergedSegment.videoPrompt || '', '')
  assert.equal(mergedSegment.storyContext || '', '')
})

test('custom repair shots are locked-version production items with first-last defaults', async () => {
  const { episodeId } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)

  const unlockedResp = await customRepairShotsApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: version.id,
      title: '锁定前不应创建',
    }),
  })
  assert.equal(unlockedResp.status, 400)

  lockEpisodeStoryboardVersion(episodeId, version.id)
  const createResp = await customRepairShotsApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: version.id,
    title: '补救镜头 A',
    description: '需要单独补一个手部特写',
      duration: 7,
      title_color: 'not-a-color',
    }),
  })
  assert.equal(createResp.status, 201)
  const createJson = await createResp.json() as any
  assert.equal(createJson.data.title, '补救镜头 A')
  assert.equal(createJson.data.duration, 7)
  assert.equal(createJson.data.reference_mode, 'first_last')
  assert.equal(createJson.data.title_color, '#2563eb')
  const repairShotId = createJson.data.id

  const updateResp = await customRepairShotsApp.request(`/${repairShotId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '补救镜头 A-修改',
      description: '补一个更清楚的手部动作',
      duration: 11,
      video_prompt: '手部特写，动作明确',
      title_color: '#14b8a6',
      reference_mode: 'first_last',
      first_frame_url: 'static/frames/first.png',
      last_frame_url: 'static/frames/last.png',
    }),
  })
  assert.equal(updateResp.status, 200)
  const updateJson = await updateResp.json() as any
  assert.equal(updateJson.data.title, '补救镜头 A-修改')
  assert.equal(updateJson.data.duration, 11)
  assert.equal(updateJson.data.video_prompt, '手部特写，动作明确')
  assert.equal(updateJson.data.title_color, '#14b8a6')
  assert.equal(updateJson.data.reference_mode, 'first_last')
  assert.equal(updateJson.data.first_frame_url, 'static/frames/first.png')
  assert.equal(updateJson.data.last_frame_url, 'static/frames/last.png')

  const listResp = await customRepairShotsApp.request(`/?episode_id=${episodeId}&storyboard_version_id=${version.id}`)
  assert.equal(listResp.status, 200)
  const listJson = await listResp.json() as any
  assert.equal(listJson.data.length, 1)
  assert.equal(listJson.data[0].id, repairShotId)

  const deleteResp = await customRepairShotsApp.request(`/${repairShotId}`, { method: 'DELETE' })
  assert.equal(deleteResp.status, 200)
  const afterDeleteResp = await customRepairShotsApp.request(`/?episode_id=${episodeId}&storyboard_version_id=${version.id}`)
  const afterDeleteJson = await afterDeleteResp.json() as any
  assert.equal(afterDeleteJson.data.length, 0)
})

test('segment video input edits clear only the current enabled video pointer', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)
  const segmentRes = db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: version.id,
    segmentNumber: 1,
    title: '片段 A',
    description: '旧描述',
    videoPrompt: '旧视频 prompt',
    storyboardPrompt: '旧分镜 prompt',
    videoUrl: 'static/videos/segment-old.mp4',
    selectedVideoGenId: 321,
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const segmentId = Number(segmentRes.lastInsertRowid)

  const titleResp = await segmentsApp.request(`/${segmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '片段 A-展示名' }),
  })
  assert.equal(titleResp.status, 200)
  let [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(segment.videoUrl, 'static/videos/segment-old.mp4')
  assert.equal(segment.selectedVideoGenId, 321)
  assert.equal(segment.status, 'completed')

  const savePromptResp = await segmentsApp.request(`/${segmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_prompt: '保存视频 prompt', preserve_video_outputs: true }),
  })
  assert.equal(savePromptResp.status, 200)
  ;[segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(segment.videoPrompt, '保存视频 prompt')
  assert.equal(segment.videoUrl, 'static/videos/segment-old.mp4')
  assert.equal(segment.selectedVideoGenId, 321)
  assert.equal(segment.status, 'completed')

  const durationResp = await segmentsApp.request(`/${segmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ duration: 12 }),
  })
  assert.equal(durationResp.status, 200)
  ;[segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(segment.duration, 12)
  assert.equal(segment.videoUrl, null)
  assert.equal(segment.selectedVideoGenId, null)
  assert.equal(segment.status, 'pending')

  db.update(schema.segments)
    .set({
      videoPrompt: '保存视频 prompt',
      videoUrl: 'static/videos/segment-old.mp4',
      selectedVideoGenId: 321,
      status: 'completed',
      updatedAt: ts,
    })
    .where(eq(schema.segments.id, segmentId))
    .run()

  const promptResp = await segmentsApp.request(`/${segmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_prompt: '新视频 prompt' }),
  })
  assert.equal(promptResp.status, 200)
  ;[segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(segment.videoUrl, null)
  assert.equal(segment.selectedVideoGenId, null)
  assert.equal(segment.status, 'pending')
})

test('custom repair video input edits clear only the current enabled video pointer', async () => {
  const { episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)
  const repairRes = db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: version.id,
    title: '补救 A',
    description: '展示备注',
    videoPrompt: '旧补救视频 prompt',
    titleColor: '#2563eb',
    referenceMode: 'first_last',
    firstFrameUrl: 'static/frames/old-first.png',
    lastFrameUrl: 'static/frames/old-last.png',
    videoUrl: 'static/videos/custom-old.mp4',
    selectedVideoGenId: 654,
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const repairId = Number(repairRes.lastInsertRowid)

  const displayResp = await customRepairShotsApp.request(`/${repairId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '补救 A-展示名', title_color: '#14b8a6' }),
  })
  assert.equal(displayResp.status, 200)
  let [repair] = db.select().from(schema.customRepairShots).where(eq(schema.customRepairShots.id, repairId)).all()
  assert.equal(repair.videoUrl, 'static/videos/custom-old.mp4')
  assert.equal(repair.selectedVideoGenId, 654)
  assert.equal(repair.status, 'completed')

  const promptResp = await customRepairShotsApp.request(`/${repairId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_prompt: '保存补救视频 prompt', preserve_video_outputs: true }),
  })
  assert.equal(promptResp.status, 200)
  ;[repair] = db.select().from(schema.customRepairShots).where(eq(schema.customRepairShots.id, repairId)).all()
  assert.equal(repair.videoPrompt, '保存补救视频 prompt')
  assert.equal(repair.videoUrl, 'static/videos/custom-old.mp4')
  assert.equal(repair.selectedVideoGenId, 654)
  assert.equal(repair.status, 'completed')

  const durationResp = await customRepairShotsApp.request(`/${repairId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ duration: 9 }),
  })
  assert.equal(durationResp.status, 200)
  ;[repair] = db.select().from(schema.customRepairShots).where(eq(schema.customRepairShots.id, repairId)).all()
  assert.equal(repair.duration, 9)
  assert.equal(repair.videoUrl, null)
  assert.equal(repair.selectedVideoGenId, null)
  assert.equal(repair.status, 'pending')

  db.update(schema.customRepairShots)
    .set({
      videoPrompt: '保存补救视频 prompt',
      videoUrl: 'static/videos/custom-old.mp4',
      selectedVideoGenId: 654,
      status: 'completed',
      updatedAt: ts,
    })
    .where(eq(schema.customRepairShots.id, repairId))
    .run()

  const referenceResp = await customRepairShotsApp.request(`/${repairId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ first_frame_url: 'static/frames/new-first.png' }),
  })
  assert.equal(referenceResp.status, 200)
  ;[repair] = db.select().from(schema.customRepairShots).where(eq(schema.customRepairShots.id, repairId)).all()
  assert.equal(repair.videoUrl, null)
  assert.equal(repair.selectedVideoGenId, null)
  assert.equal(repair.status, 'pending')
})

test('storyboard reorder persists order and only clears the same version merge', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '补充反应镜头' })

  const v1aRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头 1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v1bRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 2,
    title: 'V2 镜头 2',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const v1cRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 3,
    title: 'V2 镜头 3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头 1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'completed',
    inputSnapshot: JSON.stringify({ storyboard_version_id: v1.id }),
    outputSnapshot: JSON.stringify({ storyboard_version_id: v1.id }),
    verificationStatus: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v1.id,
    dramaId,
    title: 'V1 成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v1.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: v2.id,
    dramaId,
    title: 'V2 成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/v2.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const resp = await storyboardsApp.request('/reorder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_ids: [
        Number(v1cRes.lastInsertRowid),
        Number(v1aRes.lastInsertRowid),
        Number(v1bRes.lastInsertRowid),
      ],
    }),
  })
  assert.equal(resp.status, 200)

  const reorderedRows = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, v2.id))
    .orderBy(schema.storyboards.storyboardNumber)
    .all()
  assert.deepEqual(
    reorderedRows.map(item => item.id),
    [
      Number(v1cRes.lastInsertRowid),
      Number(v1aRes.lastInsertRowid),
      Number(v1bRes.lastInsertRowid),
    ],
  )

  const remainingMerges = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.episodeId, episodeId))
    .all()
  const activeMerges = remainingMerges.filter(item => !item.deletedAt)
  const archivedMerges = remainingMerges.filter(item => item.deletedAt)
  assert.equal(remainingMerges.length, 2)
  assert.equal(activeMerges.length, 1)
  assert.equal(archivedMerges.length, 1)
  assert.equal(activeMerges[0].storyboardVersionId, v1.id)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(episode.videoUrl, 'static/merged/v1.mp4')
})

test('deleting a current shot renumbers remaining shots and preserves generation history', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)

  const shot1 = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '镜头 1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const shot2 = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 2,
    title: '镜头 2',
    composedImage: 'static/images/shot-2.png',
    videoUrl: 'static/videos/shot-2.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const shot3 = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 3,
    title: '镜头 3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const deletedShotId = Number(shot2.lastInsertRowid)

  db.insert(schema.imageGenerations).values({
    storyboardId: deletedShotId,
    dramaId,
    prompt: 'deleted shot image',
    status: 'completed',
    imageUrl: 'static/images/shot-2.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId: deletedShotId,
    dramaId,
    prompt: 'deleted shot video',
    provider: 'stub',
    status: 'completed',
    localPath: 'static/videos/shot-2.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: version.id,
    dramaId,
    title: '当前版本成片',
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

  const resp = await storyboardsApp.request(`/${deletedShotId}`, { method: 'DELETE' })
  assert.equal(resp.status, 200)

  const remaining = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .orderBy(schema.storyboards.storyboardNumber)
    .all()
  assert.deepEqual(remaining.map(item => item.id), [Number(shot1.lastInsertRowid), Number(shot3.lastInsertRowid)])
  assert.deepEqual(remaining.map(item => item.storyboardNumber), [1, 2])

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.episodeId, episodeId))
    .all()
  assert.ok(merge.deletedAt)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(episode.videoUrl, null)

  const imageRows = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.storyboardId, deletedShotId))
    .all()
  const videoRows = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.storyboardId, deletedShotId))
    .all()
  assert.equal(imageRows.length, 1)
  assert.equal(videoRows.length, 1)
})

test('pipeline-status counts only the selected storyboard version and same-drama merges', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '重拆结尾' })
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '其他项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    composedImage: 'static/images/v1.png',
    videoUrl: 'static/videos/v1.mp4',
    composedVideoUrl: 'static/composed/v1.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头 1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 2,
    title: 'V2 镜头 2',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId: Number(otherDramaRes.lastInsertRowid),
    storyboardVersionId: v1.id,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/wrong-drama.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const v1Resp = await episodesApp.request(`/${episodeId}/pipeline-status?storyboard_version_id=${v1.id}`)
  assert.equal(v1Resp.status, 200)
  const v1Json = await v1Resp.json()
  assert.equal(v1Json.data.steps.extract_storyboards.count, 1)
  assert.equal(v1Json.data.steps.generate_images.total, 1)
  assert.equal(v1Json.data.steps.generate_videos.total, 1)
  assert.equal(v1Json.data.steps.compose_shots.total, 1)
  assert.equal(v1Json.data.steps.merge_episode.status, 'pending')

  const v2Resp = await episodesApp.request(`/${episodeId}/pipeline-status?storyboard_version_id=${v2.id}`)
  assert.equal(v2Resp.status, 200)
  const v2Json = await v2Resp.json()
  assert.equal(v2Json.data.steps.extract_storyboards.count, 2)
  assert.equal(v2Json.data.steps.generate_images.total, 2)
  assert.equal(v2Json.data.steps.generate_videos.total, 2)
  assert.equal(v2Json.data.steps.compose_shots.total, 2)
})

test('storyboard refiner cannot update a storyboard from another version', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '重做结尾' })

  const sbRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v1.id })
  const result = await tools.updateStoryboard.execute({
    storyboard_id: Number(sbRes.lastInsertRowid),
    title: '不该成功',
  })

  assert.equal(result.error, `Storyboard ${Number(sbRes.lastInsertRowid)} 不属于当前分镜版本 ${v1.label}`)
})

test('storyboard agent tools save and update video_prompt input fields', async () => {
  const { dramaId, episodeId } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: version.id })

  await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: 'Agent 保存镜头',
      description: '分镜字段完整',
      video_prompt: 'Agent 保存视频 Prompt',
      duration: 10,
    } as any],
  })

  let [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, version.id))
    .all()
  assert.equal(storyboard.videoPrompt || '', 'Agent 保存视频 Prompt')

  const updateResult = await tools.updateStoryboard.execute({
    storyboard_id: storyboard.id,
    title: 'Agent 更新镜头',
    video_prompt: 'Agent 更新视频 Prompt',
  } as any)
  assert.equal(updateResult.message, `Storyboard ${storyboard.id} updated`)
  ;[storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboard.id))
    .all()
  assert.equal(storyboard.title, 'Agent 更新镜头')
  assert.equal(storyboard.videoPrompt, 'Agent 更新视频 Prompt')
})

test('storyboard agent update without explicit version still only writes current episode active version', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, { sourceVersionId: v1.id, rebreakInstruction: '重拆' })

  const historicalRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 历史镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const currentRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: 'V2 当前镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const other = seedEpisodeFixture()
  const otherVersion = ensureEpisodeStoryboardVersion(other.episodeId)
  const otherShotRes = db.insert(schema.storyboards).values({
    episodeId: other.episodeId,
    storyboardVersionId: otherVersion.id,
    storyboardNumber: 1,
    title: '其他集镜头',
    createdAt: other.ts,
    updatedAt: other.ts,
  }).run()

  const tools = createStoryboardTools(episodeId, dramaId)
  const historicalResult = await tools.updateStoryboard.execute({
    storyboard_id: Number(historicalRes.lastInsertRowid),
    title: '不应改历史版本',
  })
  assert.match(historicalResult.error || '', /历史分镜版本 V1 为只读/)

  const otherResult = await tools.updateStoryboard.execute({
    storyboard_id: Number(otherShotRes.lastInsertRowid),
    title: '不应改其他集',
  })
  assert.equal(otherResult.error, `Storyboard ${Number(otherShotRes.lastInsertRowid)} 不属于当前集`)

  const currentResult = await tools.updateStoryboard.execute({
    storyboard_id: Number(currentRes.lastInsertRowid),
    title: '已安全更新',
  })
  assert.equal(currentResult.message, `Storyboard ${Number(currentRes.lastInsertRowid)} updated`)

  const [historical] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, Number(historicalRes.lastInsertRowid)))
    .all()
  const [otherShot] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, Number(otherShotRes.lastInsertRowid)))
    .all()
  const [current] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, Number(currentRes.lastInsertRowid)))
    .all()
  assert.equal(historical.title, 'V1 历史镜头')
  assert.equal(otherShot.title, '其他集镜头')
  assert.equal(current.title, '已安全更新')
})

test('storyboard agent context collapses merged asset ids to canonical bindings', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  db.update(schema.episodes)
    .set({ scriptContent: '第一场：陈默带着旧钥匙来到旧营地。', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const sourceCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '陈默',
    description: '角色旧版',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '陈默-定版',
    description: '角色定版',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧营地',
    time: '夜',
    prompt: '旧营地夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '新营地',
    time: '夜',
    prompt: '新营地夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourcePropRes = db.insert(schema.props).values({
    dramaId,
    name: '旧钥匙',
    description: '旧版道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetPropRes = db.insert(schema.props).values({
    dramaId,
    name: '定版钥匙',
    description: '定版道具',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceCharacterId = Number(sourceCharacterRes.lastInsertRowid)
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  const sourceSceneId = Number(sourceSceneRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)
  const sourcePropId = Number(sourcePropRes.lastInsertRowid)
  const targetPropId = Number(targetPropRes.lastInsertRowid)

  for (const characterId of [sourceCharacterId, targetCharacterId]) {
    db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  }
  for (const sceneId of [sourceSceneId, targetSceneId]) {
    db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  }
  for (const propId of [sourcePropId, targetPropId]) {
    db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()
  }

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: '旧绑定镜头',
    sceneId: sourceSceneId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId: sourceCharacterId }).run()
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId: targetCharacterId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId: sourcePropId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId: targetPropId }).run()

  await syncDramaLibrary(dramaId)
  await mergeAssetIdentity(dramaId, 'character', '陈默', '陈默-定版')
  await mergeAssetIdentity(dramaId, 'scene', '旧营地（夜）', '新营地（夜）')
  await mergeAssetIdentity(dramaId, 'prop', '旧钥匙', '定版钥匙')

  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v1.id })
  const context = await tools.readStoryboardContext.execute({}) as any

  assert.deepEqual(context.characters.map((item: any) => item.id), [targetCharacterId])
  assert.deepEqual(context.scenes.map((item: any) => item.id), [targetSceneId])
  assert.deepEqual(context.props.map((item: any) => item.id), [targetPropId])
  assert.equal(context.existing_storyboards.length, 1)
  assert.equal(context.existing_storyboards[0].scene_id, targetSceneId)
  assert.deepEqual(context.existing_storyboards[0].character_ids, [targetCharacterId])
  assert.deepEqual(context.existing_storyboards[0].prop_ids, [targetPropId])
})

test('storyboard agent save and update normalize merged legacy ids before writing', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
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
  const sourceSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧书房',
    time: '日',
    prompt: '旧书房日景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '定版书房',
    time: '日',
    prompt: '定版书房日景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourcePropRes = db.insert(schema.props).values({
    dramaId,
    name: '旧信件',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetPropRes = db.insert(schema.props).values({
    dramaId,
    name: '定版信件',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceCharacterId = Number(sourceCharacterRes.lastInsertRowid)
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  const sourceSceneId = Number(sourceSceneRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)
  const sourcePropId = Number(sourcePropRes.lastInsertRowid)
  const targetPropId = Number(targetPropRes.lastInsertRowid)

  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceCharacterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: sourceSceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId: sourcePropId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  await mergeAssetIdentity(dramaId, 'character', '林雨', '林雨-定版')
  await mergeAssetIdentity(dramaId, 'scene', '旧书房（日）', '定版书房（日）')
  await mergeAssetIdentity(dramaId, 'prop', '旧信件', '定版信件')

  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v1.id })
  await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: '用旧 id 保存',
      scene_id: sourceSceneId,
      character_ids: [sourceCharacterId],
      prop_ids: [sourcePropId],
      duration: 8,
    }],
  })

  let [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, v1.id))
    .all()
  assert.equal(storyboard.sceneId, targetSceneId)
  assert.deepEqual(
    db.select().from(schema.storyboardCharacters)
      .where(eq(schema.storyboardCharacters.storyboardId, storyboard.id)).all()
      .map(item => item.characterId),
    [targetCharacterId],
  )
  assert.deepEqual(
    db.select().from(schema.storyboardProps)
      .where(eq(schema.storyboardProps.storyboardId, storyboard.id)).all()
      .map(item => item.propId),
    [targetPropId],
  )

  await tools.updateStoryboard.execute({
    storyboard_id: storyboard.id,
    scene_id: sourceSceneId,
    character_ids: [sourceCharacterId],
    prop_ids: [sourcePropId],
  })

  ;[storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboard.id))
    .all()
  assert.equal(storyboard.sceneId, targetSceneId)
  assert.deepEqual(
    db.select().from(schema.storyboardCharacters)
      .where(eq(schema.storyboardCharacters.storyboardId, storyboard.id)).all()
      .map(item => item.characterId),
    [targetCharacterId],
  )
  assert.deepEqual(
    db.select().from(schema.storyboardProps)
      .where(eq(schema.storyboardProps.storyboardId, storyboard.id)).all()
      .map(item => item.propId),
    [targetPropId],
  )
})

test('save_storyboards keeps existing storyboards when replacement fails mid-save', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const validSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧营地',
    time: '夜',
    prompt: '旧营地夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const validSceneId = Number(validSceneRes.lastInsertRowid)
  const existingStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    sceneId: validSceneId,
    storyboardNumber: 1,
    title: '旧分镜仍应保留',
    duration: 10,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const existingStoryboardId = Number(existingStoryboardRes.lastInsertRowid)
  const badSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId: null,
    location: '别集未绑定场景',
    time: '夜',
    prompt: '不属于当前集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const badSceneId = Number(badSceneRes.lastInsertRowid)

  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: version.id })

  await assert.rejects(
    () => tools.saveStoryboards.execute({
      storyboards: [{
        shot_number: 1,
        title: '不应保存',
        scene_id: badSceneId,
        duration: 8,
      }],
    }),
    /scene_id/,
  )

  const rows = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, version.id))
    .all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, existingStoryboardId)
  assert.equal(rows[0].title, '旧分镜仍应保留')
})

test('storyboard duration validation keeps creative shot range separate from video model minimum', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  attachSeedanceDurationConfig(episodeId, 4, 15)
  const version = ensureEpisodeStoryboardVersion(episodeId)

  const create1Resp = await storyboardsApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_number: 1,
      title: '创作短镜头',
      duration: 1,
    }),
  })
  assert.equal(create1Resp.status, 201)
  const createdShort = (await create1Resp.json() as any).data
  assert.equal(createdShort.duration, 1)

  const create4Resp = await storyboardsApp.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: version.id,
      storyboard_number: 2,
      title: '最短合法镜头',
      duration: 4,
    }),
  })
  assert.equal(create4Resp.status, 201)
  const created = (await create4Resp.json() as any).data
  assert.equal(created.duration, 4)

  const update1Resp = await storyboardsApp.request(`/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ duration: 1 }),
  })
  assert.equal(update1Resp.status, 200)
  const [updatedShort] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, created.id)).all()
  assert.equal(updatedShort.duration, 1)

  const update15Resp = await storyboardsApp.request(`/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ duration: 15 }),
  })
  assert.equal(update15Resp.status, 200)
  const [updated] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, created.id)).all()
  assert.equal(updated.duration, 15)

  const existingStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 2,
    title: '工具更新目标',
    duration: 4,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const existingStoryboardId = Number(existingStoryboardRes.lastInsertRowid)
  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: version.id })

  await assert.rejects(
    () => tools.saveStoryboards.execute({
      storyboards: [{
        shot_number: 1,
        title: '工具非法长镜头',
        duration: 16,
      }],
    }),
    /分镜 duration 必须在 1-15s 之间/,
  )
  const rowsAfterFailedToolSave = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, version.id))
    .all()
  assert.ok(rowsAfterFailedToolSave.some(item => item.id === existingStoryboardId))
  assert.ok(rowsAfterFailedToolSave.every(item => item.duration !== 16))

  await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: '工具最短合法',
      duration: 4,
    }, {
      shot_number: 2,
      title: '工具最长合法',
      duration: 15,
    }],
  })
  const savedRows = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, version.id))
    .all()
    .sort((a, b) => a.storyboardNumber - b.storyboardNumber)
  assert.deepEqual(savedRows.map(item => item.duration), [4, 15])

  await assert.rejects(
    () => tools.updateStoryboard.execute({
      storyboard_id: savedRows[0].id,
      duration: 16,
    }),
    /分镜 duration 必须在 1-15s 之间/,
  )
})

test('inspectStoryboardAgentResult requires save_storyboards and persisted shots', () => {
  const { episodeId } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)

  const inspection = inspectStoryboardAgentResult(episodeId, v1.id, {
    toolCalls: [],
    toolResults: [],
  })

  assert.equal(inspection.saved, false)
  assert.equal(inspection.usedSaveStoryboards, false)
  assert.equal(inspection.storyboardCount, 0)
  assert.equal(getStoryboardAgentFailureMessage(inspection), '分镜拆解没有真正执行保存，请重试')
})

test('inspectStoryboardAgentResult succeeds only after save_storyboards writes the target version', async () => {
  const { dramaId, episodeId } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v1.id })

  await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: '镜头一',
      description: '有效分镜',
      duration: 12,
    }],
  })

  const inspection = inspectStoryboardAgentResult(episodeId, v1.id, {
    toolCalls: [{ toolName: 'save_storyboards' }],
    toolResults: [{ toolName: 'save_storyboards', result: { count: 1 } }],
  })

  assert.equal(inspection.saved, true)
  assert.equal(inspection.usedSaveStoryboards, true)
  assert.equal(inspection.storyboardCount, 1)
})

test('inspectStoryboardAgentResult recognizes Mastra step-level saveStoryboards entries', async () => {
  const { dramaId, episodeId } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v1.id })

  await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: '镜头一',
      description: '有效分镜',
      duration: 12,
    }],
  })

  const inspection = inspectStoryboardAgentResult(episodeId, v1.id, {
    steps: [{
      toolCalls: [{ toolName: 'saveStoryboards' }],
      toolResults: [{ toolName: 'saveStoryboards', result: { count: 1 } }],
    }],
  })

  assert.equal(inspection.saved, true)
  assert.equal(inspection.usedSaveStoryboards, true)
  assert.equal(inspection.storyboardCount, 1)
  assert.equal(inspection.toolCalls[0].toolName, 'save_storyboards')
  assert.equal(inspection.toolResults[0].toolName, 'save_storyboards')
})

test('inspectStoryboardAgentResult recognizes Mastra message-level tool parts', async () => {
  const { dramaId, episodeId } = seedEpisodeFixture()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v1.id })

  await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: '镜头一',
      description: '有效分镜',
      duration: 12,
    }],
  })

  const inspection = inspectStoryboardAgentResult(episodeId, v1.id, {
    messages: [{
      role: 'assistant',
      content: [{
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName: 'saveStoryboards',
        args: {},
      }],
    }, {
      role: 'tool',
      content: [{
        type: 'tool-result',
        toolCallId: 'call-1',
        toolName: 'saveStoryboards',
        result: { count: 1 },
      }],
    }],
  })

  assert.equal(inspection.saved, true)
  assert.equal(inspection.usedSaveStoryboards, true)
  assert.equal(inspection.storyboardCount, 1)
  assert.equal(inspection.toolCalls[0].toolName, 'save_storyboards')
  assert.equal(inspection.toolResults[0].toolName, 'save_storyboards')
})

test('storyboard tools reject deleted projects before reading or writing', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  db.update(schema.episodes)
    .set({ scriptContent: '第一场：雨夜街口。', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const existingRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: '原镜头',
    description: '原始分镜',
    duration: 8,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(existingRes.lastInsertRowid)

  const tools = createStoryboardTools(episodeId, dramaId, { storyboardVersionId: v1.id })
  const before = await tools.readStoryboardContext.execute({}) as any
  assert.equal(before.episode.id, episodeId)

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const readResult = await tools.readStoryboardContext.execute({}) as any
  assert.equal(readResult.error, 'Episode not found')

  const saveResult = await tools.saveStoryboards.execute({
    storyboards: [{
      shot_number: 1,
      title: '不应写入',
      description: '删除项目后的重拆结果',
      duration: 12,
    }],
  }) as any
  assert.equal(saveResult.error, 'Episode not found')

  const updateResult = await tools.updateStoryboard.execute({
    storyboard_id: storyboardId,
    title: '不应更新',
  }) as any
  assert.equal(updateResult.error, 'Episode not found')

  const gridResult = await tools.generateGridPrompt.execute({
    shots: [{ shot_number: 1, description: '删除项目后的镜头' }],
    rows: 2,
    cols: 3,
    mode: 'multi_ref',
  }) as any
  assert.equal(gridResult.error, 'Episode not found')

  const rows = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].title, '原镜头')
})

test('storyboard version helpers do not backfill or sync deleted projects', async () => {
  const { dramaId, episodeId, ts } = seedEpisodeFixture()
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '未绑定版本镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/deleted-project.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/current.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.deepEqual(listEpisodeStoryboardVersions(episodeId), [])
  assert.deepEqual(buildEpisodeStoryboardVersionSummaries(episodeId), [])
  assert.throws(() => ensureEpisodeStoryboardVersion(episodeId), /Episode not found/)
  assert.throws(() => createEpisodeStoryboardVersion(episodeId), /Episode not found/)
  assert.equal(syncEpisodeMergedVideoUrl(episodeId), null)

  const inspection = inspectStoryboardAgentResult(episodeId, null, {
    toolCalls: [{ toolName: 'save_storyboards' }],
  })
  assert.equal(inspection.saved, false)
  assert.equal(inspection.storyboardCount, 0)

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, Number(storyboardRes.lastInsertRowid)))
    .all()
  assert.equal(storyboard.storyboardVersionId, null)
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid)))
    .all()
  assert.equal(merge.storyboardVersionId, null)
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(episode.videoUrl, 'static/merged/current.mp4')
})
