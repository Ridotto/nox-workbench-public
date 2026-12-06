import { Hono } from 'hono'
import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, badRequest, now } from '../utils/response.js'
import { mergeEpisodeVideos } from '../services/ffmpeg-merge.js'
import { toSnakeCase } from '../utils/transform.js'
import { logTaskError, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { assertEpisodeMediaProductionAllowed, markEpisodeStageStatus } from '../services/pipeline-governance.js'
import { requireLockedEpisodeStoryboardVersion, resolveEpisodeStoryboardVersion } from '../services/storyboard-versions.js'
import { requireActiveDrama, requireActiveEpisode } from '../services/production-guards.js'

const app = new Hono()

function loadActiveMergeEpisode(episodeId: number) {
  const episode = requireActiveEpisode(episodeId)
  requireActiveDrama(episode.dramaId, 'Episode not found')
  return episode
}

// POST /episodes/:id/merge — 拼接全集视频
app.post('/episodes/:id/merge', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const storyboardVersionId = body.storyboard_version_id != null ? Number(body.storyboard_version_id) : null
  let ep: typeof schema.episodes.$inferSelect
  try {
    ep = loadActiveMergeEpisode(episodeId)
  } catch (err: any) {
    return badRequest(c, err.message)
  }

  let targetVersion
  try {
    assertEpisodeMediaProductionAllowed(episodeId)
    targetVersion = requireLockedEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  } catch (err: any) {
    return badRequest(c, err?.message || '历史分镜版本为只读')
  }

  try {
    logTaskStart('MergeAPI', 'episode-merge', { episodeId, dramaId: ep.dramaId, storyboardVersionId: targetVersion?.id })
    markEpisodeStageStatus(episodeId, 'merge', 'processing', {
      inputSnapshot: {
        episode_id: episodeId,
        drama_id: ep.dramaId,
        storyboard_version_id: targetVersion?.id || null,
      },
    })
    const mergeId = await mergeEpisodeVideos(episodeId, ep.dramaId, targetVersion?.id || null)
    logTaskSuccess('MergeAPI', 'episode-merge', { episodeId, mergeId, storyboardVersionId: targetVersion?.id })
    return success(c, {
      merge_id: mergeId,
      status: 'processing',
      storyboard_version_id: targetVersion?.id || null,
    })
  } catch (err: any) {
    logTaskError('MergeAPI', 'episode-merge', { episodeId, error: err.message })
    markEpisodeStageStatus(episodeId, 'merge', 'failed', {
      errorMessage: err.message,
      outputSnapshot: { message: err.message },
    })
    return badRequest(c, err.message)
  }
})

// GET /episodes/:id/merge — 查询拼接状态
app.get('/episodes/:id/merge', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const requestedVersionId = c.req.query('storyboard_version_id') != null
    ? Number(c.req.query('storyboard_version_id'))
    : null
  let episode: typeof schema.episodes.$inferSelect
  try {
    episode = loadActiveMergeEpisode(episodeId)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  let targetVersion
  try {
    targetVersion = resolveEpisodeStoryboardVersion(episodeId, requestedVersionId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'invalid storyboard version')
  }
  const conditions = [
    eq(schema.videoMerges.episodeId, episodeId),
    isNull(schema.videoMerges.deletedAt),
    or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, episode.dramaId)),
  ]
  if (targetVersion) {
    conditions.push(eq(schema.videoMerges.storyboardVersionId, targetVersion.id))
  }
  const merges = db.select().from(schema.videoMerges)
    .where(and(...conditions))
    .orderBy(desc(schema.videoMerges.id))
    .all()

  const current = episode.videoUrl
    ? merges.find(row => row.status === 'completed' && row.mergedUrl === episode.videoUrl)
    : null
  const latest = merges[0] || null
  const visible = current || latest
  if (!visible) return success(c, null)

  return success(c, toSnakeCase({
    ...(latest || visible),
    selected: !!current && !!latest && latest.id === current.id,
    latest: !!latest,
    currentMergeId: current?.id || null,
    currentMergedUrl: current?.mergedUrl || null,
    currentStatus: current?.status || null,
  }))
})

// GET /episodes/:id/merge-history — list retained episode merge outputs for history selection.
app.get('/episodes/:id/merge-history', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const requestedVersionId = c.req.query('storyboard_version_id') != null
    ? Number(c.req.query('storyboard_version_id'))
    : null
  let episode: typeof schema.episodes.$inferSelect
  try {
    episode = loadActiveMergeEpisode(episodeId)
  } catch (err: any) {
    return badRequest(c, err.message)
  }

  let targetVersion
  try {
    targetVersion = resolveEpisodeStoryboardVersion(episodeId, requestedVersionId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'invalid storyboard version')
  }

  const conditions = [
    eq(schema.videoMerges.episodeId, episodeId),
    or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, episode.dramaId)),
  ]
  if (targetVersion) {
    conditions.push(eq(schema.videoMerges.storyboardVersionId, targetVersion.id))
  }
  const rows = db.select().from(schema.videoMerges)
    .where(and(...conditions))
    .orderBy(desc(schema.videoMerges.id))
    .all()

  return success(c, rows.map((row) => toSnakeCase({
    ...row,
    selected: !!row.mergedUrl && row.status === 'completed' && row.mergedUrl === episode.videoUrl,
    archived: !!row.deletedAt,
  })))
})

// POST /episodes/:id/merge-history/:merge_id/select — switch current episode output to a retained merge.
app.post('/episodes/:id/merge-history/:merge_id/select', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const mergeId = Number(c.req.param('merge_id'))
  const body = await c.req.json().catch(() => ({}))
  const storyboardVersionId = body.storyboard_version_id != null ? Number(body.storyboard_version_id) : null
  let episode: typeof schema.episodes.$inferSelect
  try {
    episode = loadActiveMergeEpisode(episodeId)
  } catch (err: any) {
    return badRequest(c, err.message)
  }

  let targetVersion
  try {
    targetVersion = requireLockedEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  } catch (error: any) {
    return badRequest(c, error?.message || '历史分镜版本为只读')
  }

  const [merge] = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id, mergeId)).all()
  if (!merge || merge.episodeId !== episodeId) return badRequest(c, 'Merge history not found')
  if (merge.dramaId && merge.dramaId !== episode.dramaId) {
    return badRequest(c, 'Merge history does not belong to this episode drama')
  }
  const targetVersionId = targetVersion?.id || null
  if ((merge.storyboardVersionId || null) !== targetVersionId) {
    return badRequest(c, 'Merge history does not belong to the current storyboard version')
  }
  if (merge.status !== 'completed' || !merge.mergedUrl) {
    return badRequest(c, 'Only completed merge history can be used')
  }

  const ts = now()
  const siblingRows = db.select().from(schema.videoMerges)
    .where(and(
      eq(schema.videoMerges.episodeId, episodeId),
      or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, episode.dramaId)),
      targetVersionId
        ? eq(schema.videoMerges.storyboardVersionId, targetVersionId)
        : isNull(schema.videoMerges.storyboardVersionId),
    ))
    .all()
  for (const row of siblingRows) {
    if (row.status !== 'completed') continue
    db.update(schema.videoMerges)
      .set({ deletedAt: row.id === mergeId ? null : ts })
      .where(eq(schema.videoMerges.id, row.id))
      .run()
  }

  db.update(schema.episodes)
    .set({ videoUrl: merge.mergedUrl, updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  markEpisodeStageStatus(episodeId, 'merge', 'completed', {
    outputSnapshot: {
      merge_id: merge.id,
      merged_url: merge.mergedUrl,
      duration: merge.duration || 0,
      selected_from_history: true,
    },
    verificationStatus: 'pending',
  })

  return success(c, toSnakeCase({
    ...merge,
    deletedAt: null,
    selected: true,
    archived: false,
  }))
})

export default app
