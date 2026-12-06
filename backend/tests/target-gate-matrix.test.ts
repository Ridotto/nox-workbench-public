import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-target-gate-matrix-'))
process.env.DB_PATH = path.join(tempDir, 'target-gate-matrix.db')

const { closeDb } = await import('../src/db/index.js')
const {
  getImageGenerationTargetError,
  getVideoGenerationTargetError,
} = await import('../src/services/generation-target-guards.js')
const {
  applyImageGenerationToTarget,
  applyVideoGenerationToCustomRepairShot,
  applyVideoGenerationToSegment,
  applyVideoGenerationToStoryboard,
} = await import('../src/services/generation-history.js')
const {
  clearProductionState,
  createNextStoryboardVersionFixture,
  insertCustomRepairShot,
  insertImageGeneration,
  insertSegment,
  insertVideoGeneration,
  lockFixtureStoryboardVersion,
  seedEpisodeWithStoryboardVersion,
} = await import('./support/production-state-fixture.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  clearProductionState()
})

test('ordinary storyboard image targets require a locked storyboard version', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: false })
  const image = insertImageGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    storyboardId: fixture.storyboardId,
    targetType: 'storyboard_legacy',
    frameType: 'storyboard_2x3',
  })

  assert.match(getImageGenerationTargetError(image), /请先锁定镜头拆解版本/)
  assert.throws(() => applyImageGenerationToTarget(image.id), /请先锁定镜头拆解版本/)

  lockFixtureStoryboardVersion(fixture)
  assert.equal(getImageGenerationTargetError(image), '')
  assert.doesNotThrow(() => applyImageGenerationToTarget(image.id))
})

test('ordinary storyboard video targets require a locked storyboard version', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: false })
  const video = insertVideoGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    storyboardId: fixture.storyboardId,
    storyboardVersionId: fixture.storyboardVersionId,
    targetType: 'storyboard_legacy',
  })

  assert.match(getVideoGenerationTargetError(video), /请先锁定镜头拆解版本/)
  assert.throws(() => applyVideoGenerationToStoryboard(video.id), /请先锁定镜头拆解版本/)

  lockFixtureStoryboardVersion(fixture)
  assert.equal(getVideoGenerationTargetError(video), '')
  assert.doesNotThrow(() => applyVideoGenerationToStoryboard(video.id))
})

test('shot repair image target is locked-version only', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: false })
  const image = insertImageGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    storyboardId: fixture.storyboardId,
    targetType: 'shot_repair',
    frameType: 'repair_frame',
  })

  assert.match(getImageGenerationTargetError(image), /请先锁定镜头拆解版本/)

  lockFixtureStoryboardVersion(fixture)
  assert.equal(getImageGenerationTargetError(image), '')
})

test('segment image and video targets require the storyboard version to be locked', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: false })
  const segmentId = insertSegment(fixture)
  const image = insertImageGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    segmentId,
    targetType: 'segment_storyboard',
  })
  const video = insertVideoGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    segmentId,
    storyboardVersionId: fixture.storyboardVersionId,
    targetType: 'segment',
  })

  assert.match(getImageGenerationTargetError(image), /请先锁定镜头拆解版本/)
  assert.match(getVideoGenerationTargetError(video), /请先锁定镜头拆解版本/)
  assert.throws(() => applyImageGenerationToTarget(image.id), /请先锁定镜头拆解版本/)
  assert.throws(() => applyVideoGenerationToSegment(video.id), /请先锁定镜头拆解版本/)

  lockFixtureStoryboardVersion(fixture)
  assert.equal(getImageGenerationTargetError(image), '')
  assert.equal(getVideoGenerationTargetError(video), '')
  assert.doesNotThrow(() => applyImageGenerationToTarget(image.id))
  assert.doesNotThrow(() => applyVideoGenerationToSegment(video.id))
})

test('custom repair shot video targets require the storyboard version to be locked', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: false })
  const customRepairShotId = insertCustomRepairShot(fixture)
  const video = insertVideoGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    customRepairShotId,
    storyboardVersionId: fixture.storyboardVersionId,
    targetType: 'custom_shot_repair',
  })

  assert.match(getVideoGenerationTargetError(video), /请先锁定镜头拆解版本/)
  assert.throws(() => applyVideoGenerationToCustomRepairShot(video.id), /请先锁定镜头拆解版本/)

  lockFixtureStoryboardVersion(fixture)
  assert.equal(getVideoGenerationTargetError(video), '')
  assert.doesNotThrow(() => applyVideoGenerationToCustomRepairShot(video.id))
})

test('historical storyboard versions are read-only for generation targets and writeback', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: true })
  createNextStoryboardVersionFixture(fixture)
  const image = insertImageGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    storyboardId: fixture.storyboardId,
    targetType: 'storyboard_legacy',
    frameType: 'storyboard_2x3',
  })
  const video = insertVideoGeneration({
    dramaId: fixture.dramaId,
    episodeId: fixture.episodeId,
    storyboardId: fixture.storyboardId,
    storyboardVersionId: fixture.storyboardVersionId,
    targetType: 'storyboard_legacy',
  })

  assert.match(getImageGenerationTargetError(image), /历史分镜版本/)
  assert.match(getVideoGenerationTargetError(video), /历史分镜版本/)
  assert.throws(() => applyImageGenerationToTarget(image.id), /目标镜头已不再是当前分镜版本/)
  assert.throws(() => applyVideoGenerationToStoryboard(video.id), /目标镜头已不再是当前分镜版本/)
})
