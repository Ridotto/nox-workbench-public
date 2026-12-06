import { Hono } from 'hono'
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, badRequest, now } from '../utils/response.js'
import { composeStoryboard, invalidateEpisodeMergeForStoryboard } from '../services/ffmpeg-compose.js'
import { logTaskError, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { toSnakeCase } from '../utils/transform.js'
import { requireLockedEpisodeStoryboardVersion, requireStoryboardsInLockedVersion, resolveEpisodeStoryboardVersion } from '../services/storyboard-versions.js'
import { requireActiveDrama, requireActiveEpisode } from '../services/production-guards.js'
import { assertEpisodeMediaProductionAllowed } from '../services/pipeline-governance.js'

const app = new Hono()
const COMPOSE_STATUS_ERROR_MAX_LENGTH = 500

function normalizeStoryboardComposeStatus(status?: string | null) {
  const value = String(status || '').trim()
  return value.startsWith('compose_') ? value : 'idle'
}

function loadActiveComposeEpisode(episodeId: number) {
  const episode = requireActiveEpisode(episodeId)
  requireActiveDrama(episode.dramaId, 'Episode not found')
  return episode
}

function truncateComposeError(value?: string | null) {
  const message = String(value || '').trim()
  if (!message) return ''
  return message.length > COMPOSE_STATUS_ERROR_MAX_LENGTH
    ? `${message.slice(0, COMPOSE_STATUS_ERROR_MAX_LENGTH)}...`
    : message
}

// POST /storyboards/:id/compose — 合成单个镜头
app.post('/storyboards/:id/compose', async (c) => {
  const id = Number(c.req.param('id'))
  try {
    requireStoryboardsInLockedVersion([id])
    logTaskStart('ComposeAPI', 'single-compose', { storyboardId: id })
    const composedUrl = await composeStoryboard(id)
    logTaskSuccess('ComposeAPI', 'single-compose', { storyboardId: id, output: composedUrl })
    return success(c, { id, composed_video_url: composedUrl })
  } catch (err: any) {
    logTaskError('ComposeAPI', 'single-compose', { storyboardId: id, error: err.message })
    return badRequest(c, err.message)
  }
})

// GET /storyboards/:id/compose-history — 查询单镜头配音字幕合成历史
app.get('/storyboards/:id/compose-history', async (c) => {
  const storyboardId = Number(c.req.param('id'))
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) return badRequest(c, 'Storyboard not found')
  let episode: typeof schema.episodes.$inferSelect
  try {
    episode = loadActiveComposeEpisode(storyboard.episodeId)
  } catch (err: any) {
    return badRequest(c, err.message)
  }

  const rows = db.select().from(schema.videoComposes)
    .where(and(
      eq(schema.videoComposes.storyboardId, storyboardId),
      or(isNull(schema.videoComposes.dramaId), eq(schema.videoComposes.dramaId, episode.dramaId)),
    ))
    .orderBy(desc(schema.videoComposes.id))
    .all()

  return success(c, rows.map(row => toSnakeCase({
    ...row,
    selected: row.status === 'completed'
      && !!row.composedVideoUrl
      && row.composedVideoUrl === storyboard.composedVideoUrl,
    archived: !!row.deletedAt,
  })))
})

// POST /storyboards/:id/compose-history/:compose_id/select — 切换当前镜头合成版本
app.post('/storyboards/:id/compose-history/:compose_id/select', async (c) => {
  const storyboardId = Number(c.req.param('id'))
  const composeId = Number(c.req.param('compose_id'))
  try {
    requireStoryboardsInLockedVersion([storyboardId])
  } catch (err: any) {
    return badRequest(c, err?.message || '历史分镜版本为只读')
  }

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) return badRequest(c, 'Storyboard not found')
  let episode: typeof schema.episodes.$inferSelect
  try {
    episode = loadActiveComposeEpisode(storyboard.episodeId)
  } catch (err: any) {
    return badRequest(c, err.message)
  }

  const [compose] = db.select().from(schema.videoComposes)
    .where(eq(schema.videoComposes.id, composeId)).all()
  if (!compose || compose.storyboardId !== storyboardId) return badRequest(c, 'Compose history not found')
  if (compose.episodeId && compose.episodeId !== storyboard.episodeId) {
    return badRequest(c, 'Compose history does not belong to this storyboard episode')
  }
  if (compose.storyboardVersionId && compose.storyboardVersionId !== storyboard.storyboardVersionId) {
    return badRequest(c, 'Compose history does not belong to the current storyboard version')
  }
  if (compose.dramaId && compose.dramaId !== episode.dramaId) {
    return badRequest(c, 'Compose history does not belong to this storyboard drama')
  }
  if (compose.status !== 'completed' || !compose.composedVideoUrl) {
    return badRequest(c, 'Only completed compose history can be used')
  }

  const ts = now()
  db.update(schema.storyboards)
    .set({
      composedVideoUrl: compose.composedVideoUrl,
      ttsAudioUrl: compose.ttsAudioUrl || null,
      subtitleUrl: compose.subtitleUrl || null,
      status: 'compose_completed',
      updatedAt: ts,
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  invalidateEpisodeMergeForStoryboard(storyboardId)

  return success(c, toSnakeCase({
    ...compose,
    selected: true,
    archived: !!compose.deletedAt,
  }))
})

// POST /episodes/:id/compose-all — 批量合成全部镜头
app.post('/episodes/:id/compose-all', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const storyboardVersionId = body.storyboard_version_id != null ? Number(body.storyboard_version_id) : null
  let targetVersion
  try {
    assertEpisodeMediaProductionAllowed(episodeId)
    targetVersion = requireLockedEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  } catch (error: any) {
    return badRequest(c, error?.message || '历史分镜版本为只读')
  }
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

  if (storyboards.length === 0) return badRequest(c, 'No storyboards found')

  const withVideo = storyboards.filter(sb => sb.videoUrl)
  if (withVideo.length === 0) return badRequest(c, 'No storyboards have video yet')

  // 异步处理
  const processingIds = withVideo.map(item => item.id)
  if (processingIds.length) {
    db.update(schema.storyboards)
      .set({ status: 'compose_processing' })
      .where(inArray(schema.storyboards.id, processingIds))
      .run()
  }

  ;(async () => {
    for (const sb of withVideo) {
      try {
        await composeStoryboard(sb.id)
      } catch (err: any) {
        logTaskError('ComposeAPI', 'batch-item', { storyboardId: sb.id, episodeId, error: err.message })
      }
    }
    logTaskSuccess('ComposeAPI', 'batch-compose', { episodeId, total: withVideo.length })
  })()

  logTaskStart('ComposeAPI', 'batch-compose', { episodeId, total: withVideo.length })
  return success(c, {
    message: `Started composing ${withVideo.length} storyboards`,
    total: withVideo.length,
  })
})

// GET /episodes/:id/compose-status — 查询批量合成状态
app.get('/episodes/:id/compose-status', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const storyboardVersionId = c.req.query('storyboard_version_id') != null
    ? Number(c.req.query('storyboard_version_id'))
    : null
  let targetVersion
  try {
    targetVersion = resolveEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'invalid storyboard version')
  }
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

  const withVideo = storyboards.filter(sb => !!sb.videoUrl)
  const completed = withVideo.filter(sb => sb.status === 'compose_completed' && !!sb.composedVideoUrl)
  const failed = withVideo.filter(sb => sb.status === 'compose_failed')
  const processing = withVideo.filter(sb => sb.status === 'compose_processing')
  const idle = withVideo.filter(sb => !sb.status || !String(sb.status).startsWith('compose_'))
  const failedComposeErrors = new Map<number, string>()
  if (failed.length) {
    const failedStoryboardIds = failed.map(item => item.id)
    const composeRows = db.select().from(schema.videoComposes)
      .where(and(
        inArray(schema.videoComposes.storyboardId, failedStoryboardIds),
        eq(schema.videoComposes.status, 'failed'),
      ))
      .orderBy(desc(schema.videoComposes.id))
      .all()
    for (const row of composeRows) {
      if (!failedComposeErrors.has(row.storyboardId)) {
        failedComposeErrors.set(row.storyboardId, truncateComposeError(row.errorMsg))
      }
    }
  }

  return success(c, {
    total: withVideo.length,
    completed: completed.length,
    failed: failed.length,
    processing: processing.length,
    idle: idle.length,
    items: withVideo.map((sb) => toSnakeCase({
      id: sb.id,
      storyboardNumber: sb.storyboardNumber,
      status: normalizeStoryboardComposeStatus(sb.status),
      composedVideoUrl: sb.composedVideoUrl,
      errorMsg: sb.status === 'compose_failed'
        ? failedComposeErrors.get(sb.id) || '配音字幕合成失败，请检查视频、配音或字幕素材'
        : '',
    })),
  })
})

export default app
