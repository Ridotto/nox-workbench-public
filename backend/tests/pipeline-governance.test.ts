import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, afterEach, beforeEach } from 'node:test'
import { and, eq, inArray } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-governance-'))
process.env.DB_PATH = path.join(tempDir, 'governance.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  buildEpisodeGovernanceSnapshot,
  deleteEpisodeAndCleanup,
  enqueueEpisodePipeline,
  ensureEpisodeStageRuns,
  failEpisodeQueue,
  forceReleaseEpisodeQueue,
  promoteNextQueuedEpisode,
  invalidateStoryboardOutputs,
  markEpisodeStageStatus,
  rollbackEpisodeStage,
  retryEpisodePipeline,
  stopDramaPipeline,
} = await import('../src/services/pipeline-governance.js')
const {
  buildPipelineAgentStageContext,
  __getShotFramesStageWaitAttempts_FOR_TESTS,
  __runSegmentPrepStage_FOR_TESTS,
  __getVideoStageWaitAttempts_FOR_TESTS,
  kickDramaQueueProcessor,
  recoverStuckEpisodePipelineTasks,
} = await import('../src/services/episode-pipeline-runner.js')
const { __setImageGenerationTiming_FOR_TESTS } = await import('../src/services/image-generation.js')
const { __setVideoGenerationTiming_FOR_TESTS } = await import('../src/services/video-generation.js')
const { __setSegmentStoryContextGenerateText_FOR_TESTS } = await import('../src/services/segment-story-context.js')
const dramasApp = (await import('../src/routes/dramas.js')).default
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const storyboardsRoute = (await import('../src/routes/storyboards.js')).default
const { resolveDramaCharacterVoiceStyle } = await import('../src/services/asset-library-read-bridge.js')
const {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

afterEach(() => {
  __setImageGenerationTiming_FOR_TESTS()
  __setVideoGenerationTiming_FOR_TESTS()
  __setSegmentStoryContextGenerateText_FOR_TESTS()
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

function seedDramaWithEpisodes(count = 2) {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '治理测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeIds: number[] = []
  for (let i = 1; i <= count; i++) {
    const episodeRes = db.insert(schema.episodes).values({
      dramaId,
      episodeNumber: i,
      title: `第${i}集`,
      status: 'draft',
      createdAt: ts,
      updatedAt: ts,
    }).run()
    const episodeId = Number(episodeRes.lastInsertRowid)
    ensureEpisodeStageRuns(episodeId)
    episodeIds.push(episodeId)
  }
  return { dramaId, episodeIds }
}

function seedCompletedEpisodeArtifacts(dramaId: number, episodeId: number) {
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    dialogue: '林雨：别过来。',
    ttsAudioUrl: 'static/audio/shot.mp3',
    firstFrameImage: 'static/images/frame.png',
    videoUrl: 'static/videos/shot.mp4',
    composedVideoUrl: 'static/composed/shot.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboardCharacters).values({
    storyboardId: Number(storyboardRes.lastInsertRowid),
    characterId,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/episode.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
}

test('storyboard video prompt save can preserve current video outputs', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const episodeId = episodeIds[0]
  seedCompletedEpisodeArtifacts(dramaId, episodeId)
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()
  db.update(schema.storyboards).set({
    selectedVideoGenId: 7001,
    updatedAt: now(),
  }).where(eq(schema.storyboards.id, storyboard.id)).run()

  const response = await storyboardsRoute.request(`/${storyboard.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      video_prompt: '下一版视频 Prompt',
      preserve_video_outputs: true,
    }),
  })

  assert.equal(response.status, 200)
  const [updated] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboard.id))
    .all()
  assert.equal(updated.videoPrompt, '下一版视频 Prompt')
  assert.equal(updated.videoUrl, 'static/videos/shot.mp4')
  assert.equal(updated.selectedVideoGenId, 7001)
  assert.equal(updated.composedVideoUrl, 'static/composed/shot.mp4')
})

test('storyboard repair video prompt save can preserve selected repair video outputs', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const episodeId = episodeIds[0]
  seedCompletedEpisodeArtifacts(dramaId, episodeId)
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)
  const ts = now()
  const repairVideoRes = db.insert(schema.videoGenerations).values({
    storyboardId: storyboard.id,
    targetType: 'shot_repair',
    dramaId,
    episodeId,
    prompt: '旧补救 Prompt',
    status: 'completed',
    localPath: 'static/videos/repair.mp4',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.storyboards).set({
    selectedVideoGenId: Number(repairVideoRes.lastInsertRowid),
    videoUrl: 'static/videos/repair.mp4',
    updatedAt: ts,
  }).where(eq(schema.storyboards.id, storyboard.id)).run()

  const response = await storyboardsRoute.request(`/${storyboard.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      repair_video_prompt: '下一版补救视频 Prompt',
      preserve_video_outputs: true,
    }),
  })

  assert.equal(response.status, 200)
  const [updated] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboard.id))
    .all()
  assert.equal(updated.repairVideoPrompt, '下一版补救视频 Prompt')
  assert.equal(updated.videoUrl, 'static/videos/repair.mp4')
  assert.equal(updated.selectedVideoGenId, Number(repairVideoRes.lastInsertRowid))
})

test('storyboard video prompt update without preservation still invalidates video outputs', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const episodeId = episodeIds[0]
  seedCompletedEpisodeArtifacts(dramaId, episodeId)
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()
  db.update(schema.storyboards).set({
    selectedVideoGenId: 7001,
    updatedAt: now(),
  }).where(eq(schema.storyboards.id, storyboard.id)).run()

  const response = await storyboardsRoute.request(`/${storyboard.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      video_prompt: '普通更新视频 Prompt',
    }),
  })

  assert.equal(response.status, 200)
  const [updated] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboard.id))
    .all()
  assert.equal(updated.videoPrompt, '普通更新视频 Prompt')
  assert.equal(updated.videoUrl, null)
  assert.equal(updated.selectedVideoGenId, null)
  assert.equal(updated.composedVideoUrl, null)
})

test('locked storyboard can update production video duration without changing storyboard duration', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const episodeId = episodeIds[0]
  seedCompletedEpisodeArtifacts(dramaId, episodeId)
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()
  db.update(schema.storyboards).set({
    duration: 4,
    videoDuration: null,
    videoUrl: 'static/videos/shot.mp4',
    selectedVideoGenId: 7001,
    composedVideoUrl: 'static/composed/shot.mp4',
    updatedAt: now(),
  }).where(eq(schema.storyboards.id, storyboard.id)).run()

  const lockedDurationResponse = await storyboardsRoute.request(`/${storyboard.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ duration: 5 }),
  })
  assert.equal(lockedDurationResponse.status, 400)

  const productionDurationResponse = await storyboardsRoute.request(`/${storyboard.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_duration: 6 }),
  })
  assert.equal(productionDurationResponse.status, 200)

  const [updated] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboard.id))
    .all()
  assert.equal(updated.duration, 4)
  assert.equal(updated.videoDuration, 6)
  assert.equal(updated.videoUrl, null)
  assert.equal(updated.selectedVideoGenId, null)
  assert.equal(updated.composedVideoUrl, null)
})

test('pipeline governance helpers ignore deleted projects before mutating production state', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const episodeId = episodeIds[0]
  seedCompletedEpisodeArtifacts(dramaId, episodeId)
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()

  db.update(schema.dramas)
    .set({ deletedAt: now(), updatedAt: now() })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  assert.equal(buildEpisodeGovernanceSnapshot(episodeId), null)
  assert.equal(markEpisodeStageStatus(episodeId, 'script_rewrite', 'processing'), null)
  assert.equal(failEpisodeQueue(episodeId, 'should not write'), null)
  assert.equal(retryEpisodePipeline(episodeId), null)
  assert.equal(invalidateStoryboardOutputs(storyboard.id, {
    resetFrames: true,
    resetVideos: true,
    reason: 'should not write',
  }), null)
  assert.throws(() => enqueueEpisodePipeline(episodeId), /Episode not found/)
  assert.throws(() => forceReleaseEpisodeQueue(episodeId), /Episode not found/)
  assert.throws(() => rollbackEpisodeStage(episodeId, 'storyboard'), /Episode not found/)
  assert.throws(() => deleteEpisodeAndCleanup(episodeId), /Episode not found/)

  const stageRuns = db.select().from(schema.episodeStageRuns)
    .where(eq(schema.episodeStageRuns.episodeId, episodeId))
    .all()
  assert.ok(stageRuns.length > 0)
  assert.deepEqual([...new Set(stageRuns.map(run => run.status))], ['pending'])

  const [currentStoryboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboard.id))
    .all()
  assert.equal(currentStoryboard.firstFrameImage, 'static/images/frame.png')
  assert.equal(currentStoryboard.videoUrl, 'static/videos/shot.mp4')
  assert.equal(currentStoryboard.composedVideoUrl, 'static/composed/shot.mp4')

  const queueTasks = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.episodeId, episodeId))
    .all()
  assert.equal(queueTasks.length, 0)

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(episode.status, 'draft')
  assert.equal(episode.deletedAt, null)
})

test('pipeline agent stage context does not create storyboard versions for deleted projects', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const episodeId = episodeIds[0]
  db.delete(schema.storyboardVersions).where(eq(schema.storyboardVersions.episodeId, episodeId)).run()
  db.update(schema.dramas)
    .set({ deletedAt: now(), updatedAt: now() })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const context = buildPipelineAgentStageContext(episodeId, 'storyboard_breaker')

  assert.equal(context.storyboardVersionId, null)
  assert.equal(context.agentOptions, undefined)
  const versions = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.episodeId, episodeId))
    .all()
  assert.equal(versions.length, 0)
})

test('queue serializes episodes within the same drama and promotes next waiting episode on failure', () => {
  const { episodeIds } = seedDramaWithEpisodes(2)
  const [firstEpisodeId, secondEpisodeId] = episodeIds

  const firstSnapshot = enqueueEpisodePipeline(firstEpisodeId)
  const secondSnapshot = enqueueEpisodePipeline(secondEpisodeId)

  assert.equal(firstSnapshot?.queue?.status, 'running')
  assert.equal(secondSnapshot?.queue?.status, 'waiting')
  assert.equal(secondSnapshot?.queue?.queue_position, 1)

  failEpisodeQueue(firstEpisodeId, 'script rewrite failed')

  const failedFirst = buildEpisodeGovernanceSnapshot(firstEpisodeId)
  const promotedSecond = buildEpisodeGovernanceSnapshot(secondEpisodeId)

  assert.equal(failedFirst?.queue?.status, 'failed')
  assert.equal(failedFirst?.episode_status, 'failed')
  assert.equal(promotedSecond?.queue?.status, 'running')
  assert.equal(promotedSecond?.episode_status, 'processing')
})

test('drama queue operations ignore dirty queue rows that point to another drama episode', () => {
  const first = seedDramaWithEpisodes(1)
  const second = seedDramaWithEpisodes(1)
  const [firstEpisodeId] = first.episodeIds
  const [secondEpisodeId] = second.episodeIds
  const ts = now()

  db.insert(schema.episodeQueueTasks).values({
    dramaId: first.dramaId,
    episodeId: secondEpisodeId,
    taskType: 'pipeline',
    status: 'running',
    currentStage: 'script_rewrite',
    createdAt: ts,
    startedAt: ts,
  }).run()
  db.insert(schema.episodeQueueTasks).values({
    dramaId: first.dramaId,
    episodeId: secondEpisodeId,
    taskType: 'pipeline',
    status: 'waiting',
    currentStage: 'extract_assets',
    createdAt: ts,
  }).run()

  const stopped = stopDramaPipeline(first.dramaId, 'Stop only the first drama')
  assert.equal(stopped.cancelled_count, 0)
  assert.deepEqual(stopped.affected_episode_ids, [])

  const promoted = promoteNextQueuedEpisode(first.dramaId)
  assert.equal(promoted, null)

  const [firstEpisode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, firstEpisodeId)).all()
  const [secondEpisode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, secondEpisodeId)).all()
  const dirtyTasks = db.select().from(schema.episodeQueueTasks).where(eq(schema.episodeQueueTasks.dramaId, first.dramaId)).all()

  assert.equal(firstEpisode.status, 'draft')
  assert.equal(secondEpisode.status, 'draft')
  assert.equal(dirtyTasks.some(task => task.status === 'cancelled'), false)
  assert.equal(buildEpisodeGovernanceSnapshot(secondEpisodeId)?.queue, null)
})

test('retry clears stale failed stage details before returning the snapshot', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    status: 'failed',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  markEpisodeStageStatus(episodeId, 'script_rewrite', 'failed', {
    errorMessage: 'script rewrite failed',
    outputSnapshot: { message: 'script rewrite failed' },
    verificationStatus: 'failed',
    verificationReport: { message: 'bad output' },
  })

  const snapshot = retryEpisodePipeline(episodeId)
  const scriptStage = snapshot?.stages.find((item: any) => item.stage_type === 'script_rewrite')

  assert.equal(snapshot?.episode_status, 'processing')
  assert.equal(snapshot?.queue?.status, 'running')
  assert.equal(snapshot?.current_stage, 'script_rewrite')
  assert.equal(scriptStage?.status, 'pending')
  assert.equal(scriptStage?.retry_count, 1)
  assert.equal(scriptStage?.error_message, null)
  assert.equal(scriptStage?.output_snapshot, null)
  assert.equal(scriptStage?.verification_status, 'pending')
  assert.equal(scriptStage?.verification_report, null)
  assert.equal(scriptStage?.started_at, null)
  assert.equal(scriptStage?.completed_at, null)
})

test('retry is a no-op while the episode queue is already active', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()
  enqueueEpisodePipeline(episodeId)
  markEpisodeStageStatus(episodeId, 'script_rewrite', 'processing', {
    inputSnapshot: { agent_type: 'script_rewriter' },
  })

  const snapshot = retryEpisodePipeline(episodeId)
  const scriptStage = snapshot?.stages.find((item: any) => item.stage_type === 'script_rewrite')

  assert.equal(snapshot?.queue?.status, 'running')
  assert.equal(snapshot?.current_stage, 'script_rewrite')
  assert.equal(scriptStage?.status, 'processing')
  assert.equal(scriptStage?.retry_count, 0)
  assert.deepEqual(scriptStage?.input_snapshot, { agent_type: 'script_rewriter' })
})

test('agent stage failures are not hidden by manually added artifacts', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '手工补入的格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  markEpisodeStageStatus(episodeId, 'script_rewrite', 'failed', {
    errorMessage: 'AI 改写没有写入格式化剧本，请重试',
    outputSnapshot: { message: 'AI 改写没有写入格式化剧本，请重试' },
  })

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const scriptStage = snapshot?.stages.find((item: any) => item.stage_type === 'script_rewrite')

  assert.equal(scriptStage?.status, 'failed')
  assert.match(scriptStage?.error_message || '', /没有写入格式化剧本/)
})

test('force release is a no-op when the episode has no active queue task', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    status: 'draft',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const snapshot = forceReleaseEpisodeQueue(episodeId)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()

  assert.equal(snapshot?.queue, null)
  assert.equal(snapshot?.episode_status, 'draft')
  assert.equal(episode.status, 'draft')
})

test('storyboard stage processing stays on the target version instead of reusing older version completion', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: v1.id,
    rebreakInstruction: '增加短镜头',
  })

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: '旧版本镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  markEpisodeStageStatus(episodeId, 'storyboard', 'processing', {
    inputSnapshot: {
      storyboard_version_id: v2.id,
      source_storyboard_version_id: v1.id,
    },
  })

  const processingSnapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const processingStage = processingSnapshot?.stages.find(item => item.stage_type === 'storyboard')

  assert.equal(processingSnapshot?.current_stage, 'storyboard')
  assert.equal(processingStage?.status, 'processing')

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: '新版本镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const completedSnapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const completedStage = completedSnapshot?.stages.find(item => item.stage_type === 'storyboard')

  assert.equal(completedStage?.status, 'completed')
})

test('raw-content storyboard completion marks script rewrite as skipped instead of pending', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({
    episodeId,
    characterId: Number(characterRes.lastInsertRowid),
    createdAt: ts,
  }).run()

  const version = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '新镜头',
    description: '直接由原始剧本拆出的分镜',
    videoPrompt: '镜头视频提示词',
    duration: 6,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const stageMap = new Map((snapshot?.stages || []).map((stage: any) => [stage.stage_type, stage]))

  assert.equal(stageMap.get('script_rewrite')?.status, 'skipped')
  assert.equal(stageMap.get('storyboard')?.status, 'completed')
  assert.equal(snapshot?.current_stage, 'shot_frames')
})

test('automatic pipeline segment prep locks storyboard version and fills segment context', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Pipeline Segment Text Stub',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  __setSegmentStoryContextGenerateText_FOR_TESTS(async ({ prompt }) => {
    assert.match(prompt, /【当前片段】/)
    return '林雨已经拿到证据，这个片段把她进入危险地点前的动作和心理交代清楚，结束后会接到下一段冲突。'
  })

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({
    episodeId,
    characterId: Number(characterRes.lastInsertRowid),
    createdAt: ts,
  }).run()

  const version = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.storyboards).values([
    {
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: 1,
      title: '停步观察',
      description: '林雨停在地下车库入口。',
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: 2,
      title: '握紧钥匙',
      description: '她握紧银色钥匙，准备进入。',
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    },
  ]).run()

  markEpisodeStageStatus(episodeId, 'storyboard', 'completed', {
    inputSnapshot: { storyboard_version_id: version.id },
    outputSnapshot: { storyboard_version_id: version.id, count: 2 },
  })

  await __runSegmentPrepStage_FOR_TESTS(episodeId, dramaId)

  const [lockedVersion] = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.id, version.id))
    .all()
  const segments = db.select().from(schema.segments)
    .where(eq(schema.segments.storyboardVersionId, version.id))
    .all()
  const segmentLinks = db.select().from(schema.segmentStoryboards)
    .where(inArray(schema.segmentStoryboards.segmentId, segments.map(item => item.id)))
    .all()
  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)

  assert.ok(lockedVersion.lockedAt)
  assert.equal(segments.length, 1)
  assert.match(String(segments[0].storyContext || ''), /进入危险地点/)
  assert.equal(segmentLinks.length, 2)
  assert.equal((snapshot?.stages || []).some((stage: any) => stage.stage_type === 'segment_prep'), false)
  assert.equal(snapshot?.current_stage, 'shot_frames')
})

test('versioned governance snapshot uses only the selected version for downstream stage completion', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '道具A',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeProps).values({
    episodeId,
    propId: Number(propRes.lastInsertRowid),
    createdAt: ts,
  }).run()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: v1.id,
    rebreakInstruction: '重做结尾',
  })

  markEpisodeStageStatus(episodeId, 'storyboard', 'completed', {
    inputSnapshot: { storyboard_version_id: v2.id },
    outputSnapshot: { storyboard_version_id: v2.id, count: 2 },
  })

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: 'V1 镜头',
    firstFrameImage: 'static/images/v1.png',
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

  const v1Snapshot = buildEpisodeGovernanceSnapshot(episodeId, v1.id)
  const v2Snapshot = buildEpisodeGovernanceSnapshot(episodeId, v2.id)
  const v1Stages = new Map((v1Snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  const v2Stages = new Map((v2Snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))

  assert.equal(v1Snapshot?.current_stage, 'merge')
  assert.equal(v1Snapshot?.active_storyboard_version_id, v2.id)
  assert.equal(v1Snapshot?.target_storyboard_version_id, v1.id)
  assert.equal(v1Snapshot?.is_historical_view, true)
  assert.equal(v1Stages.get('shot_frames'), 'completed')
  assert.equal(v1Stages.get('video_generation'), 'completed')
  assert.equal(v1Stages.get('compose'), 'completed')

  assert.equal(v2Snapshot?.current_stage, 'shot_frames')
  assert.equal(v2Snapshot?.active_storyboard_version_id, v2.id)
  assert.equal(v2Snapshot?.target_storyboard_version_id, v2.id)
  assert.equal(v2Snapshot?.is_historical_view, false)
  assert.equal(v2Stages.get('storyboard'), 'completed')
  assert.equal(v2Stages.get('shot_frames'), 'pending')
  assert.equal(v2Stages.get('video_generation'), 'pending')
  assert.equal(v2Stages.get('compose'), 'pending')
})

test('pipeline storyboard breaker anchors the target version before agent execution', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds

  const context = buildPipelineAgentStageContext(episodeId, 'storyboard_breaker')
  const versions = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.episodeId, episodeId))
    .all()

  assert.equal(versions.length, 1)
  assert.equal(context.storyboardVersionId, versions[0].id)
  assert.deepEqual(context.agentOptions, { storyboardVersionId: versions[0].id })
  assert.equal(context.inputSnapshot.agent_type, 'storyboard_breaker')
  assert.equal(context.inputSnapshot.storyboard_version_id, versions[0].id)
  assert.equal((context.inputSnapshot.prompt_source_evidence as any).agent_type, 'storyboard_breaker')
  assert.equal((context.inputSnapshot.prompt_source_evidence as any).sources.runtime_rules.sections.storyboard_duration_rule, true)
  assert.equal((context.inputSnapshot.prompt_source_evidence as any).sources.user_instruction.included, false)
})

test('pipeline storyboard breaker reuses the active latest version as its explicit anchor', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: v1.id,
    rebreakInstruction: '节奏更快',
  })

  const context = buildPipelineAgentStageContext(episodeId, 'storyboard_breaker')

  assert.equal(context.storyboardVersionId, v2.id)
  assert.deepEqual(context.agentOptions, { storyboardVersionId: v2.id })
  assert.equal(context.inputSnapshot.storyboard_version_id, v2.id)
})

test('failed storyboard stage is not hidden by manually added storyboard artifacts', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    status: 'failed',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '道具B',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeProps).values({
    episodeId,
    propId: Number(propRes.lastInsertRowid),
    createdAt: ts,
  }).run()

  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: v1.id,
    rebreakInstruction: '增加对峙镜头',
  })

  markEpisodeStageStatus(episodeId, 'storyboard', 'failed', {
    inputSnapshot: {
      storyboard_version_id: v2.id,
      source_storyboard_version_id: v1.id,
    },
    outputSnapshot: {
      message: '分镜拆解没有真正执行保存，请重试',
    },
    errorMessage: '分镜拆解没有真正执行保存，请重试',
  })

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: '恢复后的镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId, v2.id)
  const storyboardStage = snapshot?.stages.find((item: any) => item.stage_type === 'storyboard')
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  const [stageRun] = db.select().from(schema.episodeStageRuns)
    .where(and(
      eq(schema.episodeStageRuns.episodeId, episodeId),
      eq(schema.episodeStageRuns.stageType, 'storyboard'),
    ))
    .all()

  assert.equal(snapshot?.episode_status, 'failed')
  assert.equal(snapshot?.current_stage, 'storyboard')
  assert.equal(storyboardStage?.status, 'failed')
  assert.match(storyboardStage?.error_message || '', /没有真正执行保存/)
  assert.match(storyboardStage?.output_snapshot?.message || '', /没有真正执行保存/)
  assert.equal(episode.status, 'failed')
  assert.match(stageRun.errorMessage || '', /没有真正执行保存/)
  assert.match(stageRun.outputSnapshot || '', /没有真正执行保存/)
})

test('rollback from storyboard clears downstream storyboard artifacts while preserving generation history', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '角色A',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '客厅',
    time: '夜晚',
    prompt: '客厅 夜晚',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    sceneId,
    videoUrl: 'static/video/test.mp4',
    composedVideoUrl: 'static/composed/test.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'frame prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'video prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    provider: 'ffmpeg',
    model: 'merge-model',
    createdAt: ts,
  }).run()
  db.update(schema.episodes).set({
    videoUrl: 'static/merged/test.mp4',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()
  await syncDramaLibrary(dramaId)
  assert.ok(db.select().from(schema.assetOccurrences).where(eq(schema.assetOccurrences.storyboardId, storyboardId)).all().length > 0)

  const snapshot = rollbackEpisodeStage(episodeId, 'storyboard')

  const remainingStoryboards = db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, episodeId)).all()
  const remainingImages = db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.storyboardId, storyboardId)).all()
  const remainingVideos = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.storyboardId, storyboardId)).all()
  const remainingMerges = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.episodeId, episodeId)).all()
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()

  assert.equal(remainingStoryboards.length, 0)
  assert.equal(remainingImages.length, 1)
  assert.equal(remainingVideos.length, 1)
  assert.equal(remainingMerges.length, 1)
  assert.ok(remainingMerges[0].deletedAt)
  assert.equal(db.select().from(schema.assetOccurrences).where(eq(schema.assetOccurrences.storyboardId, storyboardId)).all().length, 0)
  assert.ok(db.select().from(schema.assetOccurrences).where(eq(schema.assetOccurrences.episodeId, episodeId)).all().length > 0)
  assert.equal(episode.content, '原始内容')
  assert.equal(episode.scriptContent, '格式化剧本')
  assert.equal(episode.videoUrl, null)
  assert.equal(snapshot?.current_stage, 'storyboard')

  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  assert.equal(stageMap.get('raw_content'), 'completed')
  assert.equal(stageMap.get('script_rewrite'), 'completed')
  assert.equal(stageMap.get('extract_assets'), 'completed')
  assert.equal(stageMap.get('voice_assignment'), 'completed')
  assert.equal(stageMap.get('storyboard'), 'pending')
  assert.equal(stageMap.get('video_generation'), 'pending')
})

test('rollback voice_assignment clears episode character voice state', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '角色B',
    voiceStyle: 'nova',
    voiceProvider: 'minimax',
    voiceSampleUrl: 'static/audio/sample.mp3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  const snapshot = rollbackEpisodeStage(episodeId, 'voice_assignment')
  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()

  assert.equal(character.voiceStyle, null)
  assert.equal(character.voiceProvider, null)
  assert.equal(character.voiceSampleUrl, null)
  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  assert.equal(stageMap.get('voice_assignment'), 'pending')
})

test('governance snapshot uses canonical merged character voice state for voice assignment completion', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    voiceStyle: 'nova',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceId = Number(sourceRes.lastInsertRowid)
  const targetId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: targetId, createdAt: ts }).run()

  const beforeMerge = buildEpisodeGovernanceSnapshot(episodeId)
  const beforeStageMap = new Map((beforeMerge?.stages || []).map((item: any) => [item.stage_type, item.status]))
  assert.equal(beforeStageMap.get('voice_assignment'), 'pending')

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find(item => item.canonicalName === '林雨')
  const targetIdentity = identities.find(item => item.canonicalName === '林雨-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResp.status, 200)

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  assert.equal(stageMap.get('extract_assets'), 'completed')
  assert.equal(stageMap.get('voice_assignment'), 'completed')
  assert.equal(snapshot?.current_stage, 'storyboard')
})

test('rollback voice_assignment still clears all linked legacy characters after canonical merge', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'alloy',
    voiceProvider: 'openai',
    voiceSampleUrl: 'static/audio/source.mp3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    voiceStyle: 'nova',
    voiceProvider: 'minimax',
    voiceSampleUrl: 'static/audio/target.mp3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceId = Number(sourceRes.lastInsertRowid)
  const targetId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find(item => item.canonicalName === '林雨')
  const targetIdentity = identities.find(item => item.canonicalName === '林雨-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResp.status, 200)

  const snapshot = rollbackEpisodeStage(episodeId, 'voice_assignment')
  const [sourceCharacter] = db.select().from(schema.characters).where(eq(schema.characters.id, sourceId)).all()
  const [targetCharacter] = db.select().from(schema.characters).where(eq(schema.characters.id, targetId)).all()

  assert.equal(sourceCharacter.voiceStyle, null)
  assert.equal(sourceCharacter.voiceProvider, null)
  assert.equal(sourceCharacter.voiceSampleUrl, null)
  assert.equal(targetCharacter.voiceStyle, null)
  assert.equal(targetCharacter.voiceProvider, null)
  assert.equal(targetCharacter.voiceSampleUrl, null)
  const [targetIdentityAfterRollback] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, targetIdentity!.id)).all()
  const metadataAfterRollback = JSON.parse(targetIdentityAfterRollback.metadataJson || '{}')
  assert.equal(metadataAfterRollback.voice_style, '')
  assert.equal(metadataAfterRollback.voice_provider, '')
  assert.equal(metadataAfterRollback.voice_sample_url, '')
  assert.equal(resolveDramaCharacterVoiceStyle({ dramaId, speaker: '林雨' }), null)
  assert.equal(resolveDramaCharacterVoiceStyle({ dramaId, speaker: '林雨-定版' }), null)
  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  assert.equal(stageMap.get('voice_assignment'), 'pending')
})

test('invalidateStoryboardOutputs clears downstream assets and resets later stages', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '角色C',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头2',
    firstFrameImage: 'static/images/first.png',
    lastFrameImage: 'static/images/last.png',
    selectedImageGenId: 9001,
    videoUrl: 'static/videos/test.mp4',
    selectedVideoGenId: 9002,
    composedVideoUrl: 'static/composed/test.mp4',
    ttsAudioUrl: 'static/audio/test.mp3',
    subtitleUrl: 'static/subtitles/test.srt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'frame prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'video prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const snapshot = invalidateStoryboardOutputs(storyboardId, {
    resetDubbing: true,
    resetFrames: true,
    resetVideos: true,
    reason: 'test invalidation',
  })

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.firstFrameImage, null)
  assert.equal(storyboard.lastFrameImage, null)
  assert.equal(storyboard.selectedImageGenId, null)
  assert.equal(storyboard.videoUrl, null)
  assert.equal(storyboard.selectedVideoGenId, null)
  assert.equal(storyboard.composedVideoUrl, null)
  assert.equal(storyboard.ttsAudioUrl, null)
  assert.equal(storyboard.subtitleUrl, null)

  const imageRows = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.storyboardId, storyboardId)).all()
  const videoRows = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.storyboardId, storyboardId)).all()
  assert.equal(imageRows.length, 1)
  assert.equal(videoRows.length, 1)

  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  assert.equal(stageMap.get('shot_frames'), 'pending')
  assert.equal(stageMap.get('video_generation'), 'pending')
  assert.equal(stageMap.get('compose'), 'pending')
  assert.equal(stageMap.get('merge'), 'pending')
})

test('invalidateStoryboardOutputs can clear compose and merge while keeping regenerated TTS', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/old.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    videoUrl: 'static/videos/shot.mp4',
    ttsAudioUrl: 'static/audio/new.mp3',
    subtitleUrl: 'static/subtitles/old.srt',
    composedVideoUrl: 'static/composed/old.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/old.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  ensureEpisodeStageRuns(episodeId)
  markEpisodeStageStatus(episodeId, 'video_generation', 'completed')
  markEpisodeStageStatus(episodeId, 'compose', 'completed')
  markEpisodeStageStatus(episodeId, 'merge', 'completed')

  const snapshot = invalidateStoryboardOutputs(storyboardId, {
    resetCompose: true,
    reason: 'TTS regenerated',
  })

  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.videoUrl, 'static/videos/shot.mp4')
  assert.equal(storyboard.ttsAudioUrl, 'static/audio/new.mp3')
  assert.equal(storyboard.subtitleUrl, 'static/subtitles/old.srt')
  assert.equal(storyboard.composedVideoUrl, null)

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.videoUrl, null)
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid)))
    .all()
  assert.ok(merge.deletedAt)

  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  assert.equal(stageMap.get('compose'), 'pending')
  assert.equal(stageMap.get('merge'), 'pending')
})

test('queue runner fails episodes missing raw content and advances to the next queued episode', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(2)
  const [firstEpisodeId, secondEpisodeId] = episodeIds

  enqueueEpisodePipeline(firstEpisodeId)
  enqueueEpisodePipeline(secondEpisodeId)
  kickDramaQueueProcessor(dramaId)

  const completed = await new Promise<boolean>((resolve) => {
    let attempts = 0
    const timer = setInterval(() => {
      attempts += 1
      const first = buildEpisodeGovernanceSnapshot(firstEpisodeId)
      const second = buildEpisodeGovernanceSnapshot(secondEpisodeId)
      if (first?.episode_status === 'failed' && second?.episode_status === 'failed') {
        clearInterval(timer)
        resolve(true)
      }
      if (attempts > 20) {
        clearInterval(timer)
        resolve(false)
      }
    }, 100)
  })

  assert.equal(completed, true)
  assert.equal(buildEpisodeGovernanceSnapshot(firstEpisodeId)?.queue?.status, 'failed')
  assert.equal(buildEpisodeGovernanceSnapshot(secondEpisodeId)?.queue?.status, 'failed')
})

test('startup recovery fails stale running queue tasks without promoting waiting tasks', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(2)
  const [firstEpisodeId, secondEpisodeId] = episodeIds
  const stale = new Date(Date.now() - 31 * 60 * 1000).toISOString()
  const ts = now()

  const runningRes = db.insert(schema.episodeQueueTasks).values({
    dramaId,
    episodeId: firstEpisodeId,
    taskType: 'pipeline',
    status: 'running',
    currentStage: 'video_generation',
    createdAt: stale,
    startedAt: stale,
  }).run()
  db.update(schema.episodes)
    .set({ status: 'processing', updatedAt: stale })
    .where(eq(schema.episodes.id, firstEpisodeId))
    .run()
  db.update(schema.episodeStageRuns)
    .set({ status: 'processing', startedAt: stale, updatedAt: stale })
    .where(and(
      eq(schema.episodeStageRuns.episodeId, firstEpisodeId),
      eq(schema.episodeStageRuns.stageType, 'video_generation'),
    ))
    .run()

  db.insert(schema.episodeQueueTasks).values({
    dramaId,
    episodeId: secondEpisodeId,
    taskType: 'pipeline',
    status: 'waiting',
    currentStage: 'raw_content',
    createdAt: ts,
  }).run()

  const result = recoverStuckEpisodePipelineTasks()

  assert.deepEqual(result.ids, [Number(runningRes.lastInsertRowid)])
  const [runningTask] = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.id, Number(runningRes.lastInsertRowid))).all()
  const [waitingTask] = db.select().from(schema.episodeQueueTasks)
    .where(and(
      eq(schema.episodeQueueTasks.episodeId, secondEpisodeId),
      eq(schema.episodeQueueTasks.status, 'waiting'),
    )).all()
  const [stageRun] = db.select().from(schema.episodeStageRuns)
    .where(and(
      eq(schema.episodeStageRuns.episodeId, firstEpisodeId),
      eq(schema.episodeStageRuns.stageType, 'video_generation'),
    )).all()
  assert.equal(runningTask.status, 'failed')
  assert.match(runningTask.errorMessage || '', /后端重启恢复/)
  assert.ok(waitingTask)
  assert.equal(stageRun.status, 'failed')
  assert.match(stageRun.errorMessage || '', /后端重启恢复/)
})

test('startup recovery fails stale standalone stage runs without an active queue task', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const stale = new Date(Date.now() - 31 * 60 * 1000).toISOString()
  db.update(schema.episodes)
    .set({ status: 'processing', updatedAt: stale })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  db.update(schema.episodeStageRuns)
    .set({ status: 'processing', startedAt: stale, updatedAt: stale })
    .where(and(
      eq(schema.episodeStageRuns.episodeId, episodeId),
      eq(schema.episodeStageRuns.stageType, 'storyboard'),
    ))
    .run()
  const [before] = db.select().from(schema.episodeStageRuns)
    .where(and(
      eq(schema.episodeStageRuns.episodeId, episodeId),
      eq(schema.episodeStageRuns.stageType, 'storyboard'),
    )).all()

  const result = recoverStuckEpisodePipelineTasks()

  assert.deepEqual(result.ids, [])
  assert.deepEqual(result.stageRunIds, [before.id])
  const [stageRun] = db.select().from(schema.episodeStageRuns)
    .where(eq(schema.episodeStageRuns.id, before.id))
    .all()
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(stageRun.status, 'failed')
  assert.match(stageRun.errorMessage || '', /后端重启恢复/)
  assert.equal(episode.status, 'failed')
  assert.equal(buildEpisodeGovernanceSnapshot(episodeId)?.episode_status, 'failed')
})

test('pipeline stage wait attempts track image and video polling budgets', () => {
  assert.equal(__getShotFramesStageWaitAttempts_FOR_TESTS(), 201)
  assert.equal(__getVideoStageWaitAttempts_FOR_TESTS(), 751)

  __setImageGenerationTiming_FOR_TESTS({
    pollIntervalMs: 25,
    pollMaxAttempts: 5,
    pollMaxDurationMs: 12_000,
  })
  __setVideoGenerationTiming_FOR_TESTS({
    pollIntervalMs: 7_000,
    pollFetchTimeoutMs: 2_000,
    pollMaxAttempts: 6,
  })

  assert.equal(__getShotFramesStageWaitAttempts_FOR_TESTS(), 5)
  assert.equal(__getVideoStageWaitAttempts_FOR_TESTS(), 12)
})

test('episodes without characters do not get stuck on voice assignment stage', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '青铜怀表',
    type: '关键线索',
    description: '推动剧情的道具',
    prompt: 'aged bronze pocket watch',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propId = Number(propRes.lastInsertRowid)
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    dialogue: '林雨：别过来。',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)

  assert.equal(snapshot?.current_stage, 'shot_frames')
  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))
  const dubbingStage = snapshot?.stages.find((item: any) => item.stage_type === 'dubbing')
  assert.equal(stageMap.get('voice_assignment'), 'completed')
  assert.equal(stageMap.get('dubbing'), 'skipped')
  assert.equal(dubbingStage?.output_snapshot?.skipped, true)
  assert.match(String(dubbingStage?.output_snapshot?.reason || ''), /音频 provider 未启用/)
})

test('manual video progress keeps optional voice and dubbing stages from blocking compose status', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    dialogue: '林雨：别过来。',
    firstFrameImage: 'static/images/frame.png',
    videoUrl: 'static/videos/shot.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))

  assert.equal(snapshot?.current_stage, 'compose')
  assert.equal(stageMap.get('voice_assignment'), 'completed')
  assert.equal(stageMap.get('dubbing'), 'skipped')
  assert.equal(stageMap.get('shot_frames'), 'completed')
  assert.equal(stageMap.get('video_generation'), 'completed')
  assert.equal(stageMap.get('compose'), 'pending')
})

test('fully completed episodes expose no current stage and do not re-enter the queue', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  seedCompletedEpisodeArtifacts(dramaId, episodeId)

  const completedSnapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const retrySnapshot = retryEpisodePipeline(episodeId)
  const resumeSnapshot = enqueueEpisodePipeline(episodeId)
  const queueTasks = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.episodeId, episodeId))
    .all()

  assert.equal(completedSnapshot?.episode_status, 'completed')
  assert.equal(completedSnapshot?.current_stage, null)
  assert.equal(completedSnapshot?.current_stage_label, '')
  assert.equal(retrySnapshot?.episode_status, 'completed')
  assert.equal(resumeSnapshot?.episode_status, 'completed')
  assert.equal(queueTasks.length, 0)
})

test('pipeline merge completion ignores cross-drama merge records', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const other = seedDramaWithEpisodes(1)
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    dialogue: '林雨：别过来。',
    ttsAudioUrl: 'static/audio/shot.mp3',
    firstFrameImage: 'static/images/frame.png',
    videoUrl: 'static/videos/shot.mp4',
    composedVideoUrl: 'static/composed/shot.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId: other.dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/wrong-drama.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))

  assert.equal(snapshot?.current_stage, 'merge')
  assert.equal(stageMap.get('compose'), 'completed')
  assert.equal(stageMap.get('merge'), 'pending')

  const detailResponse = await dramasApp.request(`/${dramaId}`)
  assert.equal(detailResponse.status, 200)
  const detailBody = await detailResponse.json() as any
  assert.equal(detailBody.data.progress_overview.merged_count, 0)
})

test('drama progress overview counts only the active storyboard version', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()
  const v1 = ensureEpisodeStoryboardVersion(episodeId)
  const v2 = createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: v1.id,
    rebreakInstruction: '重新拆成当前版本',
  })

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v1.id,
    storyboardNumber: 1,
    title: '历史镜头',
    videoUrl: 'static/videos/history.mp4',
    composedVideoUrl: 'static/composed/history.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: v2.id,
    storyboardNumber: 1,
    title: '当前镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.episodeStageRuns)
    .set({
      status: 'completed',
      inputSnapshot: JSON.stringify({ storyboard_version_id: v2.id }),
      verificationStatus: 'passed',
      updatedAt: ts,
    })
    .where(and(
      eq(schema.episodeStageRuns.episodeId, episodeId),
      eq(schema.episodeStageRuns.stageType, 'storyboard'),
    ))
    .run()
  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    storyboardVersionId: v1.id,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/history.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const detailResponse = await dramasApp.request(`/${dramaId}`)
  assert.equal(detailResponse.status, 200)
  const detailBody = await detailResponse.json() as any
  assert.equal(detailBody.data.progress_overview.storyboarded_count, 1)
  assert.equal(detailBody.data.progress_overview.video_ready_count, 0)
  assert.equal(detailBody.data.progress_overview.composed_count, 0)
  assert.equal(detailBody.data.progress_overview.merged_count, 0)
})

test('completed episodes are not kept paused without runnable work', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  seedCompletedEpisodeArtifacts(dramaId, episodeId)
  db.update(schema.episodes).set({
    status: 'paused',
    updatedAt: now(),
  }).where(eq(schema.episodes.id, episodeId)).run()

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()

  assert.equal(snapshot?.episode_status, 'completed')
  assert.equal(snapshot?.current_stage, null)
  assert.equal(snapshot?.queue, null)
  assert.equal(episode.status, 'completed')
})

test('drama batch run reports no executable imported episodes when completed artifacts leave no runnable stage', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  seedCompletedEpisodeArtifacts(dramaId, episodeId)

  const response = await dramasApp.request(`/${dramaId}/run-pipeline`, { method: 'POST' })
  const body = await response.json()
  const queueTasks = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.episodeId, episodeId))
    .all()

  assert.equal(response.status, 400)
  assert.match(body.message, /没有可执行/)
  assert.equal(queueTasks.length, 0)
})

test('completed artifacts close stale active queue tasks instead of staying processing with no stage', () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds
  const ts = now()
  seedCompletedEpisodeArtifacts(dramaId, episodeId)
  db.insert(schema.episodeQueueTasks).values({
    dramaId,
    episodeId,
    taskType: 'pipeline',
    status: 'running',
    currentStage: 'merge',
    createdAt: ts,
    startedAt: ts,
  }).run()

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const [task] = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.episodeId, episodeId))
    .all()

  assert.equal(snapshot?.episode_status, 'completed')
  assert.equal(snapshot?.queue, null)
  assert.equal(task.status, 'completed')
  assert.equal(task.currentStage, null)
})

test('brand-new episodes keep downstream stages pending until prerequisites are satisfied', () => {
  const { episodeIds } = seedDramaWithEpisodes(1)
  const [episodeId] = episodeIds

  const snapshot = buildEpisodeGovernanceSnapshot(episodeId)
  const stageMap = new Map((snapshot?.stages || []).map((item: any) => [item.stage_type, item.status]))

  assert.equal(stageMap.get('raw_content'), 'pending')
  assert.equal(stageMap.get('script_rewrite'), 'pending')
  assert.equal(stageMap.get('extract_assets'), 'pending')
  assert.equal(stageMap.get('voice_assignment'), 'pending')
  assert.equal(stageMap.get('dubbing'), 'pending')
})

test('stopDramaPipeline cancels waiting tasks and releases the running episode', () => {
  const { episodeIds, dramaId } = seedDramaWithEpisodes(3)
  const [firstEpisodeId, secondEpisodeId, thirdEpisodeId] = episodeIds
  const ts = now()

  for (const episodeId of episodeIds) {
    db.update(schema.episodes).set({
      content: `原始内容-${episodeId}`,
      scriptContent: `格式化剧本-${episodeId}`,
      updatedAt: ts,
    }).where(eq(schema.episodes.id, episodeId)).run()
  }

  enqueueEpisodePipeline(firstEpisodeId)
  enqueueEpisodePipeline(secondEpisodeId)
  enqueueEpisodePipeline(thirdEpisodeId)

  const result = stopDramaPipeline(dramaId)

  assert.equal(result.drama_id, dramaId)
  assert.equal(result.cancelled_count, 3)
  assert.equal(result.released_episode_id, firstEpisodeId)
  assert.deepEqual(result.affected_episode_ids, [firstEpisodeId, secondEpisodeId, thirdEpisodeId])

  assert.equal(buildEpisodeGovernanceSnapshot(firstEpisodeId)?.queue?.status, 'cancelled')
  assert.equal(buildEpisodeGovernanceSnapshot(secondEpisodeId)?.queue?.status, 'cancelled')
  assert.equal(buildEpisodeGovernanceSnapshot(thirdEpisodeId)?.queue?.status, 'cancelled')

  const episodeStatuses = episodeIds.map((episodeId) =>
    db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()[0]?.status,
  )
  assert.deepEqual(episodeStatuses, ['paused', 'paused', 'paused'])
})

test('drama stop-pipeline route rejects requests with no active queue tasks', async () => {
  const { dramaId } = seedDramaWithEpisodes(1)

  const response = await dramasApp.request(`/${dramaId}/stop-pipeline`, { method: 'POST' })
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.match(body.message, /没有正在排队或执行/)
})

test('deleting a project cancels active pipeline queue tasks before hiding the project', async () => {
  const { episodeIds, dramaId } = seedDramaWithEpisodes(2)
  const ts = now()
  for (const episodeId of episodeIds) {
    db.update(schema.episodes).set({
      content: `原始内容-${episodeId}`,
      scriptContent: `格式化剧本-${episodeId}`,
      updatedAt: ts,
    }).where(eq(schema.episodes.id, episodeId)).run()
  }

  enqueueEpisodePipeline(episodeIds[0])
  enqueueEpisodePipeline(episodeIds[1])

  const response = await dramasApp.request(`/${dramaId}`, { method: 'DELETE' })
  assert.equal(response.status, 200)

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  const tasks = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.dramaId, dramaId))
    .all()
    .sort((a, b) => a.id - b.id)

  assert.ok(drama.deletedAt)
  assert.deepEqual(tasks.map(task => task.status), ['cancelled', 'cancelled'])
  assert.deepEqual(tasks.map(task => task.errorMessage), ['Project deleted', 'Project deleted'])
})

test('deleteEpisodeAndCleanup soft deletes the episode while preserving generated image and video history', async () => {
  const { dramaId, episodeIds } = seedDramaWithEpisodes(2)
  const [firstEpisodeId, secondEpisodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    content: '原始内容',
    scriptContent: '格式化剧本',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, firstEpisodeId)).run()
  db.update(schema.episodes).set({
    content: '原始内容-2',
    scriptContent: '格式化剧本-2',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, secondEpisodeId)).run()

  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '废弃工厂',
    time: '夜晚',
    prompt: '废弃工厂 夜晚',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '青铜怀表',
    type: '关键线索',
    description: '推动剧情的关键道具',
    prompt: 'aged bronze pocket watch',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const sceneId = Number(sceneRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)

  db.insert(schema.episodeCharacters).values({ episodeId: firstEpisodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId: firstEpisodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId: firstEpisodeId, propId, createdAt: ts }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId: firstEpisodeId,
    storyboardNumber: 1,
    title: '镜头1',
    sceneId,
    videoUrl: 'static/video/test.mp4',
    composedVideoUrl: 'static/composed/test.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()
  db.insert(schema.imageGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'frame prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId,
    dramaId,
    prompt: 'video prompt',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId: firstEpisodeId,
    dramaId,
    provider: 'ffmpeg',
    model: 'merge-model',
    createdAt: ts,
  }).run()
  await syncDramaLibrary(dramaId)
  assert.ok(db.select().from(schema.assetOccurrences).where(eq(schema.assetOccurrences.episodeId, firstEpisodeId)).all().length > 0)

  enqueueEpisodePipeline(firstEpisodeId)
  enqueueEpisodePipeline(secondEpisodeId)

  const result = deleteEpisodeAndCleanup(firstEpisodeId)

  assert.equal(result.episode_id, firstEpisodeId)
  assert.equal(result.drama_id, dramaId)

  const [deletedEpisode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, firstEpisodeId)).all()
  assert.ok(deletedEpisode.deletedAt)

  assert.equal(db.select().from(schema.episodeStageRuns).where(eq(schema.episodeStageRuns.episodeId, firstEpisodeId)).all().length, 0)
  assert.equal(db.select().from(schema.episodeQueueTasks).where(eq(schema.episodeQueueTasks.episodeId, firstEpisodeId)).all().length, 0)
  assert.equal(db.select().from(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, firstEpisodeId)).all().length, 0)
  assert.equal(db.select().from(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, firstEpisodeId)).all().length, 0)
  assert.equal(db.select().from(schema.episodeProps).where(eq(schema.episodeProps.episodeId, firstEpisodeId)).all().length, 0)
  assert.equal(db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, firstEpisodeId)).all().length, 0)
  assert.equal(db.select().from(schema.imageGenerations).where(eq(schema.imageGenerations.storyboardId, storyboardId)).all().length, 1)
  assert.equal(db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.storyboardId, storyboardId)).all().length, 1)
  const removedEpisodeMerges = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.episodeId, firstEpisodeId)).all()
  assert.equal(removedEpisodeMerges.length, 1)
  assert.ok(removedEpisodeMerges[0].deletedAt)
  assert.equal(db.select().from(schema.assetOccurrences).where(eq(schema.assetOccurrences.episodeId, firstEpisodeId)).all().length, 0)

  assert.equal(db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all().length, 1)
  assert.equal(db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all().length, 1)
  assert.equal(db.select().from(schema.props).where(eq(schema.props.id, propId)).all().length, 1)

  assert.equal(buildEpisodeGovernanceSnapshot(secondEpisodeId)?.queue?.status, 'running')
})
