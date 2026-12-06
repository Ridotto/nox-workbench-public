import { eq } from 'drizzle-orm'
import { db, schema } from '../../src/db/index.js'
import { now } from '../../src/utils/response.js'
import {
  createEpisodeStoryboardVersion,
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} from '../../src/services/storyboard-versions.js'
import {
  ensureEpisodeStageRuns,
  markEpisodeStageStatus,
  type EpisodeStageStatus,
  type EpisodeStageType,
} from '../../src/services/pipeline-governance.js'

export type ProductionStateFixture = {
  dramaId: number
  episodeId: number
  storyboardVersionId: number
  storyboardIds: number[]
  storyboardId: number
  ts: string
}

export function clearProductionState() {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.promptReferences).run()
  db.delete(schema.assets).run()
  db.delete(schema.videoPromptCompileDiagnostics).run()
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
  db.delete(schema.aiServiceProviders).run()
  db.delete(schema.agentConfigs).run()
  db.delete(schema.promptTemplates).run()
  db.delete(schema.aiVoices).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
}

export function seedEpisodeWithStoryboardVersion(options: {
  locked?: boolean
  storyboardCount?: number
  title?: string
} = {}): ProductionStateFixture {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: options.title || '生产状态合同测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    content: '人物A进入房间，人物B转身。人物A：我们开始吧。',
    scriptContent: '人物A进入房间，人物B转身。人物A：我们开始吧。',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const version = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardIds: number[] = []
  const count = options.storyboardCount || 1
  for (let index = 0; index < count; index += 1) {
    storyboardIds.push(insertStoryboard({
      episodeId,
      storyboardVersionId: version.id,
      storyboardNumber: index + 1,
      ts,
    }))
  }

  if (options.locked) {
    lockEpisodeStoryboardVersion(episodeId, version.id)
  }

  return {
    dramaId,
    episodeId,
    storyboardVersionId: version.id,
    storyboardIds,
    storyboardId: storyboardIds[0],
    ts,
  }
}

export function insertStoryboard(options: {
  episodeId: number
  storyboardVersionId: number
  storyboardNumber?: number
  ts?: string
}) {
  const ts = options.ts || now()
  const res = db.insert(schema.storyboards).values({
    episodeId: options.episodeId,
    storyboardVersionId: options.storyboardVersionId,
    storyboardNumber: options.storyboardNumber || 1,
    title: `镜头${options.storyboardNumber || 1}`,
    location: '测试房间',
    time: '白天',
    shotType: '中景',
    angle: '平视',
    movement: '固定',
    action: '人物进入画面',
    description: '人物进入画面并看向对方',
    duration: 5,
    videoPrompt: '@人物A 进入房间，镜头保持稳定。',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return Number(res.lastInsertRowid)
}

export function createNextStoryboardVersionFixture(fixture: Pick<ProductionStateFixture, 'episodeId'>) {
  const ts = now()
  const version = createEpisodeStoryboardVersion(fixture.episodeId)
  const storyboardId = insertStoryboard({
    episodeId: fixture.episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    ts,
  })
  return { storyboardVersionId: version.id, storyboardId, ts }
}

export function lockFixtureStoryboardVersion(fixture: Pick<ProductionStateFixture, 'episodeId' | 'storyboardVersionId'>) {
  return lockEpisodeStoryboardVersion(fixture.episodeId, fixture.storyboardVersionId)
}

export function insertSegment(fixture: ProductionStateFixture) {
  const ts = now()
  const res = db.insert(schema.segments).values({
    episodeId: fixture.episodeId,
    storyboardVersionId: fixture.storyboardVersionId,
    segmentNumber: 1,
    title: '片段1',
    description: '测试片段',
    storyContext: '当前片段包含人物进入房间。',
    duration: 5,
    videoPrompt: '@人物A 进入房间。',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const segmentId = Number(res.lastInsertRowid)
  for (const [position, storyboardId] of fixture.storyboardIds.entries()) {
    db.insert(schema.segmentStoryboards).values({
      segmentId,
      storyboardId,
      position: position + 1,
      createdAt: ts,
    }).run()
  }
  return segmentId
}

export function insertCustomRepairShot(fixture: ProductionStateFixture) {
  const ts = now()
  const res = db.insert(schema.customRepairShots).values({
    episodeId: fixture.episodeId,
    storyboardVersionId: fixture.storyboardVersionId,
    title: '自定义补拍镜头',
    description: '测试自定义镜头',
    duration: 5,
    videoPrompt: '@人物A 回头。',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return Number(res.lastInsertRowid)
}

export function insertImageGeneration(values: Partial<typeof schema.imageGenerations.$inferInsert>) {
  const ts = now()
  const res = db.insert(schema.imageGenerations).values({
    provider: 'test',
    model: 'test-image',
    prompt: 'test image prompt',
    status: 'completed',
    localPath: 'static/test/image.png',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
    ...values,
  }).run()
  const id = Number(res.lastInsertRowid)
  return db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id))
    .all()[0]
}

export function insertVideoGeneration(values: Partial<typeof schema.videoGenerations.$inferInsert>) {
  const ts = now()
  const res = db.insert(schema.videoGenerations).values({
    provider: 'test',
    model: 'test-video',
    prompt: 'test video prompt',
    status: 'completed',
    localPath: 'static/test/video.mp4',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
    ...values,
  }).run()
  const id = Number(res.lastInsertRowid)
  return db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, id))
    .all()[0]
}

export function setEpisodeStageStatus(
  episodeId: number,
  stageType: EpisodeStageType,
  status: EpisodeStageStatus,
  message?: string,
) {
  ensureEpisodeStageRuns(episodeId)
  return markEpisodeStageStatus(episodeId, stageType, status, {
    errorMessage: message || (status === 'failed' ? `${stageType} failed in contract test` : null),
    outputSnapshot: status === 'failed' ? { test_failure: stageType } : undefined,
  })
}
