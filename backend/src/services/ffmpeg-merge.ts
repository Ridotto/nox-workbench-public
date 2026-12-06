/**
 * FFmpeg 多镜头拼接 — 将所有合成后的镜头视频拼接为一集
 */
import ffmpeg from 'fluent-ffmpeg'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { v4 as uuid } from 'uuid'
import { db, schema } from '../db/index.js'
import { and, eq, isNull } from 'drizzle-orm'
import { now } from '../utils/response.js'
import { logTaskError, logTaskProgress, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { assertEpisodeMediaProductionAllowed, markEpisodeStageStatus } from './pipeline-governance.js'
import { requireLockedEpisodeStoryboardVersion } from './storyboard-versions.js'
import { getActiveEpisode } from './production-guards.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STORAGE_ROOT = process.env.STORAGE_PATH || path.resolve(__dirname, '../../../data/static')
const STALE_MERGE_TARGET_ERROR = '整集拼接目标分镜版本已不再是当前版本，已保留历史但不写回当前集'

function toAbsPath(relativePath: string): string {
  if (path.isAbsolute(relativePath)) return relativePath
  if (relativePath.startsWith('static/')) return path.join(STORAGE_ROOT, relativePath.slice('static/'.length))
  if (relativePath.startsWith('/static/')) return path.join(STORAGE_ROOT, relativePath.slice('/static/'.length))
  return path.join(STORAGE_ROOT, relativePath)
}

function safeUnlink(filePath?: string | null) {
  if (!filePath) return
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
  } catch (error: any) {
    logTaskError('MergeTask', 'cleanup-failed', { path: filePath, error: error?.message || String(error) })
  }
}

export function __cleanupFailedMergeArtifacts_FOR_TESTS(paths: { listPath?: string | null, outputPath?: string | null }) {
  safeUnlink(paths.listPath)
  safeUnlink(paths.outputPath)
}

function resolveMergeCanvas(resolution?: string | null, aspectRatio?: string | null) {
  const res = String(resolution || '').toLowerCase()
  const ratio = String(aspectRatio || '9:16')

  const longEdge = !res || res === '720p' ? 1280 : 1920
  if (ratio === '9:16') return { width: Math.round(longEdge * 9 / 16), height: longEdge }
  if (ratio === '1:1') return { width: longEdge, height: longEdge }
  return { width: longEdge, height: Math.round(longEdge * 9 / 16) }
}

export function isStaleMergeTargetError(error: unknown) {
  return error instanceof Error && error.message === STALE_MERGE_TARGET_ERROR
}

function requireActiveMergeTarget(episodeId: number, storyboardVersionId?: number | null) {
  const episode = getActiveEpisode(episodeId)
  if (!episode) {
    throw new Error(STALE_MERGE_TARGET_ERROR)
  }
  try {
    requireLockedEpisodeStoryboardVersion(episodeId, storyboardVersionId ?? null)
  } catch {
    throw new Error(STALE_MERGE_TARGET_ERROR)
  }
}

export function applyMergeResultToEpisode(
  mergeId: number,
  episodeId: number,
  params: {
    mergedUrl: string
    duration?: number | null
    clips?: number | null
  },
) {
  const ts = now()
  db.update(schema.videoMerges)
    .set({
      status: 'completed',
      mergedUrl: params.mergedUrl,
      duration: params.duration || 0,
      completedAt: ts,
    })
    .where(eq(schema.videoMerges.id, mergeId))
    .run()

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, mergeId))
    .all()
  if (!merge || merge.episodeId !== episodeId) {
    throw new Error('Merge history not found')
  }

  requireActiveMergeTarget(episodeId, merge.storyboardVersionId ?? null)

  db.update(schema.episodes)
    .set({ videoUrl: params.mergedUrl, updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  markEpisodeStageStatus(episodeId, 'merge', 'completed', {
    outputSnapshot: {
      merge_id: mergeId,
      merged_url: params.mergedUrl,
      duration: params.duration || 0,
      clips: params.clips || 0,
    },
    verificationStatus: 'pending',
  })

  return {
    merge_id: mergeId,
    merged_url: params.mergedUrl,
  }
}

/**
 * 拼接一集的所有合成镜头视频
 */
export async function mergeEpisodeVideos(
  episodeId: number,
  dramaId: number,
  storyboardVersionId?: number | null,
): Promise<number> {
  const episode = getActiveEpisode(episodeId)
  if (!episode) throw new Error('Episode not found')
  if (Number(dramaId || 0) !== episode.dramaId) throw new Error('Episode does not belong to this drama')
  assertEpisodeMediaProductionAllowed(episodeId)
  const targetVersion = requireLockedEpisodeStoryboardVersion(episodeId, storyboardVersionId ?? null)
  const conditions = [
    eq(schema.storyboards.episodeId, episodeId),
    isNull(schema.storyboards.deletedAt),
  ]
  if (targetVersion) {
    conditions.push(eq(schema.storyboards.storyboardVersionId, targetVersion.id))
  }
  const storyboards = db.select().from(schema.storyboards)
    .where(and(...conditions))
    .orderBy(schema.storyboards.storyboardNumber)
    .all()

  const composedStoryboards = storyboards.filter(sb => !!sb.composedVideoUrl)
  if (composedStoryboards.length !== storyboards.length) {
    throw new Error(`Only composed storyboards can be merged (${composedStoryboards.length}/${storyboards.length} ready)`)
  }
  const customShotConditions = [
    eq(schema.customRepairShots.episodeId, episodeId),
    isNull(schema.customRepairShots.deletedAt),
  ]
  if (targetVersion) {
    customShotConditions.push(eq(schema.customRepairShots.storyboardVersionId, targetVersion.id))
  }
  const customShots = db.select().from(schema.customRepairShots)
    .where(and(...customShotConditions))
    .orderBy(schema.customRepairShots.id)
    .all()
  const readyCustomShots = customShots.filter(shot => !!shot.videoUrl)
  if (readyCustomShots.length !== customShots.length) {
    throw new Error(`Only generated final shots can be merged (${composedStoryboards.length + readyCustomShots.length}/${storyboards.length + customShots.length} ready)`)
  }
  const videos = composedStoryboards
    .map(sb => sb.composedVideoUrl)
    .concat(readyCustomShots.map(shot => shot.videoUrl))
    .filter(Boolean) as string[]

  if (videos.length === 0) throw new Error('No videos to merge')

  logTaskStart('MergeTask', 'episode-merge', { episodeId, dramaId, clips: videos.length })

  // 创建 merge 记录
  const ts = now()
  const res = db.insert(schema.videoMerges).values({
    episodeId,
    storyboardVersionId: targetVersion?.id || null,
    dramaId,
    title: `Episode ${episodeId} Merge`,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'processing',
    scenes: JSON.stringify(videos),
    createdAt: ts,
  }).run()
  const mergeId = Number(res.lastInsertRowid)

  // 异步执行
  doMerge(mergeId, episodeId, videos).catch(err => {
    if (isStaleMergeTargetError(err)) {
      logTaskProgress('MergeTask', 'stale-target-skipped', { mergeId, episodeId })
      return
    }
    logTaskError('MergeTask', 'episode-merge', { mergeId, episodeId, error: err.message })
    console.error(`[Merge] Failed:`, err)
    db.update(schema.videoMerges)
      .set({ status: 'failed', errorMsg: err.message })
      .where(eq(schema.videoMerges.id, mergeId)).run()
    markEpisodeStageStatus(episodeId, 'merge', 'failed', {
      errorMessage: err.message,
      outputSnapshot: { merge_id: mergeId, error: err.message },
    })
  })

  return mergeId
}

async function doMerge(mergeId: number, episodeId: number, videos: string[]) {
  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, mergeId))
    .all()
  requireActiveMergeTarget(episodeId, merge?.storyboardVersionId ?? null)
  const episode = getActiveEpisode(episodeId)
  const canvas = resolveMergeCanvas(episode?.videoResolution, episode?.videoAspectRatio)

  // 生成 concat 列表文件
  requireActiveMergeTarget(episodeId, merge?.storyboardVersionId ?? null)
  const listDir = path.join(STORAGE_ROOT, 'temp')
  fs.mkdirSync(listDir, { recursive: true })
  const listPath = path.join(listDir, `${uuid()}.txt`)

  const listContent = videos
    .map(v => `file '${toAbsPath(v)}'`)
    .join('\n')
  fs.writeFileSync(listPath, listContent, 'utf-8')

  // 输出文件
  requireActiveMergeTarget(episodeId, merge?.storyboardVersionId ?? null)
  const outputDir = path.join(STORAGE_ROOT, 'merged')
  fs.mkdirSync(outputDir, { recursive: true })
  const outputFilename = `${uuid()}.mp4`
  const outputPath = path.join(outputDir, outputFilename)

  try {
    await new Promise<void>((resolve, reject) => {
      ffmpeg()
        .input(listPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .outputOptions([
          '-fflags', '+genpts',
          '-c:v', 'libx264',
          '-preset', 'medium',
          '-crf', '23',
          '-c:a', 'aac',
          '-ar', '48000',
          '-b:a', '192k',
          '-vf', `scale=${canvas.width}:${canvas.height}:force_original_aspect_ratio=decrease,pad=${canvas.width}:${canvas.height}:(ow-iw)/2:(oh-ih)/2:black`,
          '-movflags', '+faststart',
        ])
        .output(outputPath)
        .on('end', () => resolve())
        .on('error', (err) => reject(err))
        .run()
    })
  } catch (error) {
    __cleanupFailedMergeArtifacts_FOR_TESTS({ outputPath })
    throw error
  } finally {
    __cleanupFailedMergeArtifacts_FOR_TESTS({ listPath })
  }

  // 获取时长
  const duration = await getVideoDuration(outputPath)

  const mergedRelative = `static/merged/${outputFilename}`

  applyMergeResultToEpisode(mergeId, episodeId, {
    mergedUrl: mergedRelative,
    duration,
    clips: videos.length,
  })
  logTaskSuccess('MergeTask', 'episode-merge', { mergeId, episodeId, output: mergedRelative, duration, clips: videos.length })
}

function getVideoDuration(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) { resolve(0); return }
      resolve(Math.round(metadata.format.duration || 0))
    })
  })
}
