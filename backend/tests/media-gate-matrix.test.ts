import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import type { EpisodeStageStatus, EpisodeStageType } from '../src/services/pipeline-governance.js'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-media-gate-matrix-'))
process.env.DB_PATH = path.join(tempDir, 'media-gate-matrix.db')

const { closeDb } = await import('../src/db/index.js')
const {
  assertEpisodeMediaProductionAllowed,
  getEpisodeMediaProductionBlocker,
  listEpisodeStageRuns,
} = await import('../src/services/pipeline-governance.js')
const {
  clearProductionState,
  seedEpisodeWithStoryboardVersion,
  setEpisodeStageStatus,
} = await import('./support/production-state-fixture.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  clearProductionState()
})

const blockingPrerequisiteStages: EpisodeStageType[] = [
  'raw_content',
  'script_rewrite',
  'extract_assets',
  'storyboard',
]
const nonPrerequisiteStages: EpisodeStageType[] = [
  'voice_assignment',
  'dubbing',
  'shot_frames',
  'video_generation',
  'compose',
  'merge',
]
const blockingStatuses: EpisodeStageStatus[] = ['failed', 'processing', 'verifying']

for (const stageType of blockingPrerequisiteStages) {
  for (const status of blockingStatuses) {
    if (stageType === 'raw_content' && status === 'failed') continue
    test(`media production is blocked when ${stageType} is ${status}`, () => {
      const fixture = seedEpisodeWithStoryboardVersion({ locked: true })
      setEpisodeStageStatus(fixture.episodeId, stageType, status)

      const blocker = getEpisodeMediaProductionBlocker(fixture.episodeId)
      assert.equal(blocker?.stageType, stageType)
      assert.throws(() => assertEpisodeMediaProductionAllowed(fixture.episodeId), /不能继续媒体生产|处理中/)
    })
  }
}

test('raw_content failure is normalized after current episode content already exists', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: true })
  setEpisodeStageStatus(fixture.episodeId, 'raw_content', 'failed')

  assert.equal(getEpisodeMediaProductionBlocker(fixture.episodeId), null)
  const rawContentRun = listEpisodeStageRuns(fixture.episodeId).find(item => item.stageType === 'raw_content')
  assert.equal(rawContentRun?.status, 'completed')
})

for (const stageType of nonPrerequisiteStages) {
  test(`media production is not blocked only because ${stageType} failed`, () => {
    const fixture = seedEpisodeWithStoryboardVersion({ locked: true })
    setEpisodeStageStatus(fixture.episodeId, stageType, 'failed')

    assert.equal(getEpisodeMediaProductionBlocker(fixture.episodeId), null)
    assert.doesNotThrow(() => assertEpisodeMediaProductionAllowed(fixture.episodeId))
  })
}

test('media production is allowed when prerequisite stages are completed or pending', () => {
  const fixture = seedEpisodeWithStoryboardVersion({ locked: true })
  setEpisodeStageStatus(fixture.episodeId, 'raw_content', 'completed')
  setEpisodeStageStatus(fixture.episodeId, 'script_rewrite', 'completed')
  setEpisodeStageStatus(fixture.episodeId, 'extract_assets', 'pending')
  setEpisodeStageStatus(fixture.episodeId, 'storyboard', 'completed')

  assert.equal(getEpisodeMediaProductionBlocker(fixture.episodeId), null)
  assert.doesNotThrow(() => assertEpisodeMediaProductionAllowed(fixture.episodeId))
})
