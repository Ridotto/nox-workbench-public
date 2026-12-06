import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-stage-export-'))
process.env.DB_PATH = path.join(tempDir, 'stage-export.db')
process.env.STORAGE_PATH = path.join(tempDir, 'static')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const { buildStageExportZip } = await import('../src/services/stage-export.js')

let zipReadCounter = 0

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  rmSync(process.env.STORAGE_PATH!, { recursive: true, force: true })
  fs.mkdirSync(process.env.STORAGE_PATH!, { recursive: true })
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.videoComposes).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function writeStaticFile(relativePath: string, content = relativePath) {
  const abs = path.join(process.env.STORAGE_PATH!, relativePath)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content)
  return `static/${relativePath}`
}

function seedBase() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '导出测试剧',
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
    versionNumber: 8,
    label: 'V8',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardVersionId = Number(versionRes.lastInsertRowid)
  const oldVersionRes = db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 7,
    label: 'V7',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return {
    ts,
    dramaId,
    episodeId,
    storyboardVersionId,
    oldStoryboardVersionId: Number(oldVersionRes.lastInsertRowid),
  }
}

function sortedEntries(result: { entries?: string[] }) {
  return [...(result.entries || [])].sort()
}

function readZipEntry(result: { buffer: Buffer }, entry: string) {
  zipReadCounter += 1
  const zipPath = path.join(tempDir, `stage-export-read-${zipReadCounter}.zip`)
  writeFileSync(zipPath, result.buffer)
  try {
    return execFileSync('unzip', ['-p', zipPath, entry], { encoding: 'utf8' })
  } finally {
    rmSync(zipPath, { force: true })
  }
}

function readManifest(result: { buffer: Buffer }) {
  return JSON.parse(readZipEntry(result, 'manifest.json'))
}

function zipContainsEntry(result: { buffer: Buffer }, entry: string) {
  try {
    readZipEntry(result, entry)
    return true
  } catch {
    return false
  }
}

test('all five export stages produce current-scope media when local files exist', async () => {
  const { ts, dramaId, episodeId, storyboardVersionId } = seedBase()
  const charImage = writeStaticFile('images/character-current.jpeg')
  const sceneImage = writeStaticFile('images/scene-current.jpeg')
  const propImage = writeStaticFile('images/prop-current.jpeg')
  const segmentImage = writeStaticFile('images/segment-storyboard.jpeg')
  const segmentVideo = writeStaticFile('videos/segment-video.mp4')
  const shotVideo = writeStaticFile('videos/shot-video.mp4')

  const charRes = db.insert(schema.characters).values({
    dramaId,
    name: 'Emma',
    imageUrl: charImage,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: Number(charRes.lastInsertRowid), createdAt: ts }).run()

  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    location: '宿舍公共活动室',
    time: '夜',
    prompt: '宿舍公共活动室',
    imageUrl: sceneImage,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: Number(sceneRes.lastInsertRowid), createdAt: ts }).run()

  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '眼罩',
    imageUrl: propImage,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId: Number(propRes.lastInsertRowid), createdAt: ts }).run()

  db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId,
    segmentNumber: 1,
    title: '片段1',
    storyboardImageUrl: segmentImage,
    videoUrl: segmentVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId,
    storyboardNumber: 1,
    title: '派对热闹',
    videoUrl: shotVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const characters = await buildStageExportZip({ episodeId, stage: 'characters', storyboardVersionId })
  const scenes = await buildStageExportZip({ episodeId, stage: 'scenes', storyboardVersionId })
  const props = await buildStageExportZip({ episodeId, stage: 'props', storyboardVersionId })
  const segments = await buildStageExportZip({ episodeId, stage: 'segments', storyboardVersionId })
  const storyboards = await buildStageExportZip({ episodeId, stage: 'storyboards', storyboardVersionId })

  assert.deepEqual(sortedEntries(characters), ['characters/character_001_Emma.jpeg'])
  assert.deepEqual(sortedEntries(scenes), ['scenes/scene_001_宿舍公共活动室.jpeg'])
  assert.deepEqual(sortedEntries(props), ['props/prop_001_眼罩.jpeg'])
  assert.deepEqual(sortedEntries(segments), [
    'segments/segment_001_storyboard.jpeg',
    'segments/segment_001_video.mp4',
  ])
  assert.deepEqual(sortedEntries(storyboards), ['shots/shot_001_派对热闹_video.mp4'])
  assert.equal(storyboards.filename, `episode_${episodeId}_v${storyboardVersionId}_storyboards_assets.zip`)
  assert.ok(storyboards.buffer.length > 0)
  assert.equal(storyboards.fileCount, 1)
  assert.equal(zipContainsEntry(storyboards, 'README.txt'), true)
  assert.equal(zipContainsEntry(storyboards, 'manifest.json'), true)
  const manifest = readManifest(storyboards)
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.episodeId, episodeId)
  assert.equal(manifest.storyboardVersionId, storyboardVersionId)
  assert.equal(manifest.stage, 'storyboards')
  assert.equal(manifest.fileCount, 1)
  assert.deepEqual(manifest.entries.map((entry: any) => entry.path), ['shots/shot_001_派对热闹_video.mp4'])
  assert.deepEqual(manifest.entries.map((entry: any) => [entry.category, entry.role, entry.sequence, entry.label]), [
    ['shot', 'video', 1, '派对热闹'],
  ])
  const readme = readZipEntry(storyboards, 'README.txt')
  assert.match(readme, /外部剪辑交付包/)
  assert.match(readme, /不是整集成片导出/)
  assert.match(readme, /TTS、对白音频、BGM、音效/)
})

test('storyboard export keeps version scope and separates storyboard, composed, and custom shot outputs', async () => {
  const { ts, dramaId, episodeId, storyboardVersionId, oldStoryboardVersionId } = seedBase()
  const shotVideo = writeStaticFile('videos/shot-current.mp4')
  const shotHistory = writeStaticFile('videos/shot-history.mp4')
  const composed = writeStaticFile('composed/shot-composed.mp4')
  const composedHistory = writeStaticFile('composed/shot-composed-history.mp4')
  const repairVideo = writeStaticFile('videos/shot-repair.mp4')
  const customRepairVideo = writeStaticFile('videos/custom-repair.mp4')
  const customRepairHistoryVideo = writeStaticFile('videos/custom-repair-history.mp4')
  const oldVersionVideo = writeStaticFile('videos/old-version.mp4')

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId,
    storyboardNumber: 1,
    title: '派对热闹',
    videoUrl: shotVideo,
    composedVideoUrl: composed,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: oldStoryboardVersionId,
    storyboardNumber: 1,
    title: '旧版本',
    videoUrl: oldVersionVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    episodeId,
    targetType: 'storyboard',
    status: 'completed',
    localPath: shotHistory,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId,
    dramaId,
    episodeId,
    targetType: 'shot_repair',
    status: 'completed',
    localPath: repairVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    storyboardId,
    storyboardVersionId: oldStoryboardVersionId,
    dramaId,
    episodeId,
    targetType: 'storyboard',
    status: 'completed',
    localPath: oldVersionVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId,
    storyboardVersionId,
    dramaId,
    status: 'completed',
    composedVideoUrl: composedHistory,
    createdAt: ts,
    completedAt: ts,
  }).run()
  const repairRes = db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId,
    title: '首尾帧测试',
    firstFrameUrl: writeStaticFile('images/custom-repair-first.jpeg'),
    lastFrameUrl: writeStaticFile('images/custom-repair-last.jpeg'),
    videoUrl: customRepairVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    customRepairShotId: Number(repairRes.lastInsertRowid),
    storyboardVersionId,
    dramaId,
    episodeId,
    targetType: 'custom_shot_repair',
    status: 'completed',
    localPath: customRepairHistoryVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const result = await buildStageExportZip({ episodeId, stage: 'storyboards', storyboardVersionId })
  const entries = sortedEntries(result)
  assert.deepEqual(entries, [
    'custom_shots/custom_001_首尾帧测试_first_frame.jpeg',
    'custom_shots/custom_001_首尾帧测试_history_001.mp4',
    'custom_shots/custom_001_首尾帧测试_last_frame.jpeg',
    'custom_shots/custom_001_首尾帧测试_video.mp4',
    'shots/shot_001_派对热闹_composed.mp4',
    'shots/shot_001_派对热闹_composed_history_001.mp4',
    'shots/shot_001_派对热闹_video.mp4',
    'shots/shot_001_派对热闹_video_history_001.mp4',
    'shots/shot_001_派对热闹_video_version_history_001.mp4',
  ])
  assert.equal(entries.some(item => item.includes('old-version')), false)
  assert.equal(result.fileCount, 9)
  assert.equal(zipContainsEntry(result, 'README.txt'), true)
  assert.equal(zipContainsEntry(result, 'manifest.json'), true)
  const manifest = readManifest(result)
  assert.deepEqual(
    manifest.entries.map((entry: any) => ({
      path: entry.path,
      category: entry.category,
      role: entry.role,
      sequence: entry.sequence,
      label: entry.label,
      sourcePath: entry.sourcePath,
    })),
    [
      {
        path: 'shots/shot_001_派对热闹_video.mp4',
        category: 'shot',
        role: 'video',
        sequence: 1,
        label: '派对热闹',
        sourcePath: shotVideo,
      },
      {
        path: 'shots/shot_001_派对热闹_composed.mp4',
        category: 'shot',
        role: 'composed',
        sequence: 1,
        label: '派对热闹',
        sourcePath: composed,
      },
      {
        path: 'shots/shot_001_派对热闹_video_history_001.mp4',
        category: 'shot',
        role: 'history',
        sequence: 1,
        label: '派对热闹',
        sourcePath: shotHistory,
      },
      {
        path: 'shots/shot_001_派对热闹_composed_history_001.mp4',
        category: 'shot',
        role: 'history',
        sequence: 1,
        label: '派对热闹',
        sourcePath: composedHistory,
      },
      {
        path: 'shots/shot_001_派对热闹_video_version_history_001.mp4',
        category: 'shot',
        role: 'history',
        sequence: 1,
        label: '派对热闹',
        sourcePath: repairVideo,
      },
      {
        path: 'custom_shots/custom_001_首尾帧测试_first_frame.jpeg',
        category: 'custom_shot',
        role: 'first_frame',
        sequence: 1,
        label: '首尾帧测试',
        sourcePath: 'static/images/custom-repair-first.jpeg',
      },
      {
        path: 'custom_shots/custom_001_首尾帧测试_last_frame.jpeg',
        category: 'custom_shot',
        role: 'last_frame',
        sequence: 1,
        label: '首尾帧测试',
        sourcePath: 'static/images/custom-repair-last.jpeg',
      },
      {
        path: 'custom_shots/custom_001_首尾帧测试_video.mp4',
        category: 'custom_shot',
        role: 'video',
        sequence: 1,
        label: '首尾帧测试',
        sourcePath: customRepairVideo,
      },
      {
        path: 'custom_shots/custom_001_首尾帧测试_history_001.mp4',
        category: 'custom_shot',
        role: 'history',
        sequence: 1,
        label: '首尾帧测试',
        sourcePath: customRepairHistoryVideo,
      },
    ],
  )
})

test('segments export only uses segment target history for the selected storyboard version', async () => {
  const { ts, dramaId, episodeId, storyboardVersionId, oldStoryboardVersionId } = seedBase()
  const currentSegmentVideo = writeStaticFile('videos/current-segment.mp4')
  const historySegmentVideo = writeStaticFile('videos/history-segment.mp4')
  const wrongTargetVideo = writeStaticFile('videos/wrong-target.mp4')
  const oldVersionVideo = writeStaticFile('videos/old-segment.mp4')

  const segmentRes = db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId,
    segmentNumber: 1,
    videoUrl: currentSegmentVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const segmentId = Number(segmentRes.lastInsertRowid)
  db.insert(schema.videoGenerations).values({
    segmentId,
    storyboardVersionId,
    dramaId,
    episodeId,
    targetType: 'segment',
    status: 'completed',
    localPath: historySegmentVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    segmentId,
    storyboardVersionId,
    dramaId,
    episodeId,
    targetType: 'storyboard',
    status: 'completed',
    localPath: wrongTargetVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.videoGenerations).values({
    segmentId,
    storyboardVersionId: oldStoryboardVersionId,
    dramaId,
    episodeId,
    targetType: 'segment',
    status: 'completed',
    localPath: oldVersionVideo,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const result = await buildStageExportZip({ episodeId, stage: 'segments', storyboardVersionId })
  assert.deepEqual(sortedEntries(result), [
    'segments/segment_001_video.mp4',
    'segments/segment_001_video_history_001.mp4',
  ])
  const manifest = readManifest(result)
  assert.deepEqual(manifest.entries.map((entry: any) => [entry.path, entry.category, entry.role, entry.sequence, entry.label]), [
    ['segments/segment_001_video.mp4', 'segment', 'video', 1, ''],
    ['segments/segment_001_video_history_001.mp4', 'segment', 'video_history', 1, ''],
  ])
})

test('export skips remote, missing, external, symlink escape, and duplicate source paths', async () => {
  const { ts, dramaId, episodeId } = seedBase()
  const good = writeStaticFile('images/good.jpeg')
  const outsideDir = mkdtempSync(path.join(tmpdir(), 'huobao-stage-export-outside-'))
  const outsideFile = path.join(outsideDir, 'outside.jpeg')
  writeFileSync(outsideFile, 'outside')
  const linkPath = path.join(process.env.STORAGE_PATH!, 'images', 'escape.jpeg')
  fs.symlinkSync(outsideFile, linkPath)

  const charRes = db.insert(schema.characters).values({
    dramaId,
    name: 'Emma',
    imageUrl: good,
    referenceImages: JSON.stringify([
      good,
      'https://example.com/remote.jpeg',
      'static/images/missing.jpeg',
      'static/images/escape.jpeg',
    ]),
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.episodeCharacters).values({
    episodeId,
    characterId: Number(charRes.lastInsertRowid),
    createdAt: ts,
  }).run()

  try {
    const result = await buildStageExportZip({ episodeId, stage: 'characters' })
    assert.deepEqual(sortedEntries(result), ['characters/character_001_Emma.jpeg'])
  } finally {
    rmSync(outsideDir, { recursive: true, force: true })
  }
})

test('export refuses to create an empty package', async () => {
  const { episodeId, storyboardVersionId } = seedBase()
  await assert.rejects(
    () => buildStageExportZip({ episodeId, stage: 'storyboards', storyboardVersionId }),
    /当前环节暂无可导出素材/,
  )
})
