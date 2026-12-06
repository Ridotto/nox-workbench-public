import { Hono } from 'hono'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, notFound, badRequest, now } from '../utils/response.js'
import { toSnakeCaseArray, toSnakeCase } from '../utils/transform.js'
import {
  buildEpisodeGovernanceSnapshot,
  ensureEpisodeStageRuns,
  EPISODE_STAGE_ORDER,
  markEpisodeStageStatus,
  pauseEpisodeQueue,
  retryEpisodePipeline,
  rollbackEpisodeStage,
  resumeEpisodeQueue,
  forceReleaseEpisodeQueue,
  getEpisodeMediaProductionBlocker,
  mediaProductionBlockMessage,
  deleteEpisodeAndCleanup,
} from '../services/pipeline-governance.js'
import { kickDramaQueueProcessor } from '../services/episode-pipeline-runner.js'
import {
  buildEpisodeStoryboardVersionSummaries,
  createEpisodeStoryboardVersion,
  duplicateEpisodeStoryboardVersion,
  getEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
  requireActiveEpisodeStoryboardVersion,
  resolveEpisodeStoryboardVersionByNumber,
  resolveEpisodeStoryboardVersion,
  listStoryboardsForVersion,
} from '../services/storyboard-versions.js'
import {
  canonicalizeStoryboardBindings,
  listCanonicalEpisodeAssets,
} from '../services/asset-library-read-bridge.js'
import { getActiveDrama } from '../services/production-guards.js'
import {
  normalizeVideoAspectRatioForConfig,
  normalizeVideoResolutionForConfig,
} from '../services/video-capabilities.js'
import { getConfigByIdForService } from '../services/ai.js'
import {
  assertStoryboardVerificationComplete,
  getStoryboardStructuredFailureDiagnostics,
  runStoryboardStructured,
} from '../services/structured-storyboard.js'
import { buildStoryboardRuntimeInstruction } from '../services/storyboard-runtime-contract.js'

const app = new Hono()

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function parseJsonText(value: unknown) {
  const raw = String(value ?? '').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

function pendingEpisodeIds(record: Record<string, unknown>) {
  const explicit = Array.isArray(record.affected_episode_ids)
    ? record.affected_episode_ids
    : Array.isArray(record.affectedEpisodeIds)
      ? record.affectedEpisodeIds
      : Array.isArray(record.episode_ids)
        ? record.episode_ids
        : []
  const ids = explicit
    .map((item) => Number(item || 0))
    .filter((item) => Number.isFinite(item) && item > 0)
  if (ids.length) return [...new Set(ids)]
  const fallback = Number(record.episode_id || record.episodeId || 0)
  return fallback > 0 ? [fallback] : []
}

function attachEpisodePendingConflicts<T extends { id: number }>(
  episodeId: number,
  kind: 'character' | 'scene' | 'prop',
  rows: T[],
) {
  return rows.map((row) => {
    const [link] = db.select().from(schema.assetLegacyLinks)
      .where(and(
        eq(schema.assetLegacyLinks.legacyKind, kind),
        eq(schema.assetLegacyLinks.legacyId, Number(row.id || 0)),
      ))
      .all()
    if (!link) return row
    const [identity] = db.select().from(schema.assetIdentities)
      .where(and(
        eq(schema.assetIdentities.id, link.assetIdentityId),
        isNull(schema.assetIdentities.deletedAt),
      ))
      .all()
    if (!identity || identity.status === 'archived') return row
    const metadata = parseJsonText(identity.metadataJson)
    const pendingConflicts = (Array.isArray(metadata.alias_candidates) ? metadata.alias_candidates : [])
      .map((item) => item && typeof item === 'object' ? item as Record<string, unknown> : {})
      .map((record) => ({
        candidate_name: compact(record.alias_name || record.aliasName, 120),
        conflict_reason: compact(record.conflict_reason || record.conflictReason, 200) || 'same_or_near_name_visual_conflict',
        affected_episode_ids: pendingEpisodeIds(record),
        status: compact(record.status, 20) || 'pending',
      }))
      .filter((record) => record.candidate_name && record.status === 'pending' && record.affected_episode_ids.includes(episodeId))
    if (!pendingConflicts.length) return row
    return {
      ...row,
      hasPendingConflict: true,
      pendingConflicts,
    }
  })
}

function parseStoryboardVersionQuery(c: any, episodeId: number) {
  const storyboardVersionId = c.req.query('storyboard_version_id') != null
    ? Number(c.req.query('storyboard_version_id'))
    : null
  const storyboardVersionNumber = c.req.query('sv') != null
    ? Number(c.req.query('sv'))
    : null

  if (storyboardVersionId != null) {
    return resolveEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  }

  if (storyboardVersionNumber != null) {
    return resolveEpisodeStoryboardVersionByNumber(episodeId, storyboardVersionNumber)
  }

  return resolveEpisodeStoryboardVersion(episodeId, null)
}

function getActiveEpisode(episodeId: number) {
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId)).all()
  if (!episode || episode.deletedAt) return null
  return getActiveDrama(episode.dramaId) ? episode : null
}

function hasVersionScopedProductionData(episodeId: number, storyboardVersionId: number) {
  const storyboardCount = db.select({ id: schema.storyboards.id }).from(schema.storyboards)
    .where(and(
      eq(schema.storyboards.episodeId, episodeId),
      eq(schema.storyboards.storyboardVersionId, storyboardVersionId),
      isNull(schema.storyboards.deletedAt),
    ))
    .all()
    .length
  if (storyboardCount > 0) return true

  const segmentCount = db.select({ id: schema.segments.id }).from(schema.segments)
    .where(and(
      eq(schema.segments.episodeId, episodeId),
      eq(schema.segments.storyboardVersionId, storyboardVersionId),
      isNull(schema.segments.deletedAt),
    ))
    .all()
    .length
  if (segmentCount > 0) return true

  const repairCount = db.select({ id: schema.customRepairShots.id }).from(schema.customRepairShots)
    .where(and(
      eq(schema.customRepairShots.episodeId, episodeId),
      eq(schema.customRepairShots.storyboardVersionId, storyboardVersionId),
      isNull(schema.customRepairShots.deletedAt),
    ))
    .all()
    .length
  return repairCount > 0
}

// POST /episodes — Create a new episode
app.post('/', async (c) => {
  const body = await c.req.json()
  if (!body.drama_id) return badRequest(c, 'drama_id required')
  if (!body.image_config_id || !body.video_config_id) {
    return badRequest(c, 'image_config_id and video_config_id are required')
  }
  const ts = now()
  const dramaId = Number(body.drama_id)
  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  if (!drama || drama.deletedAt) return notFound(c, 'Drama not found')

  // Get next episode number
  const existing = db.select().from(schema.episodes)
    .where(and(eq(schema.episodes.dramaId, dramaId), isNull(schema.episodes.deletedAt)))
    .orderBy(schema.episodes.episodeNumber).all()
  const nextNum = existing.length ? Math.max(...existing.map(e => e.episodeNumber)) + 1 : 1

  const res = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: nextNum,
    title: body.title || `第${nextNum}集`,
    imageConfigId: body.image_config_id,
    videoConfigId: body.video_config_id,
    audioConfigId: body.audio_config_id || null,
    videoAspectRatio: body.video_aspect_ratio || '9:16',
    videoResolution: body.video_resolution || '720p',
    videoFps: body.video_fps || 24,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const [ep] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, Number(res.lastInsertRowid))).all()
  ensureEpisodeStageRuns(ep.id)
  return success(c, {
    id: ep.id,
    episode_number: ep.episodeNumber,
    title: ep.title,
    image_config_id: ep.imageConfigId,
    video_config_id: ep.videoConfigId,
    audio_config_id: ep.audioConfigId,
    video_aspect_ratio: ep.videoAspectRatio,
    video_resolution: ep.videoResolution,
    video_fps: ep.videoFps,
  })
})

// PUT /episodes/:id - Update episode fields
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const episode = getActiveEpisode(id)
  if (!episode) return notFound(c, 'Episode not found')

  const allowed = [
    'content',
    'script_content',
    'title',
    'description',
    'status',
    'image_config_id',
    'video_config_id',
    'audio_config_id',
    'video_aspect_ratio',
    'video_resolution',
    'video_fps',
  ]
  const updates: Record<string, any> = {}
  for (const key of allowed) {
    if (key in body) updates[key] = body[key]
  }
  if (Object.keys(updates).length === 0) return badRequest(c, 'no valid fields')

  // Map snake_case to camelCase for drizzle
  const drizzleUpdates: Record<string, any> = { updatedAt: now() }
  if ('content' in updates) drizzleUpdates.content = updates.content
  if ('script_content' in updates) drizzleUpdates.scriptContent = updates.script_content
  if ('title' in updates) drizzleUpdates.title = updates.title
  if ('description' in updates) drizzleUpdates.description = updates.description
  if ('status' in updates) drizzleUpdates.status = updates.status
  if ('image_config_id' in updates) drizzleUpdates.imageConfigId = updates.image_config_id
  if ('video_config_id' in updates) drizzleUpdates.videoConfigId = updates.video_config_id
  if ('audio_config_id' in updates) drizzleUpdates.audioConfigId = updates.audio_config_id
  const nextVideoConfigId = 'video_config_id' in updates
    ? Number(updates.video_config_id || 0) || null
    : episode.videoConfigId
  const videoConfig = nextVideoConfigId ? getConfigByIdForService(nextVideoConfigId, 'video') : null
  try {
    if ('video_aspect_ratio' in updates) {
      drizzleUpdates.videoAspectRatio = videoConfig
        ? normalizeVideoAspectRatioForConfig(videoConfig, updates.video_aspect_ratio, episode.videoAspectRatio || '9:16')
        : updates.video_aspect_ratio
    }
    if ('video_resolution' in updates) {
      drizzleUpdates.videoResolution = videoConfig
        ? normalizeVideoResolutionForConfig(videoConfig, updates.video_resolution, episode.videoResolution || '720p')
        : updates.video_resolution
    }
  } catch (error: any) {
    return badRequest(c, error?.message || '视频输出设置不支持')
  }
  if ('video_fps' in updates) drizzleUpdates.videoFps = updates.video_fps

  const contentChanged = 'content' in updates && String(updates.content ?? '') !== String(episode.content ?? '')
  const scriptChanged = 'script_content' in updates && String(updates.script_content ?? '') !== String(episode.scriptContent ?? '')
  const shouldInvalidateStoryboardVersion = contentChanged || scriptChanged

  const activeVersion = shouldInvalidateStoryboardVersion ? resolveEpisodeStoryboardVersion(id, null) : null
  const shouldCreateNextVersion = !!(activeVersion && hasVersionScopedProductionData(id, activeVersion.id))

  db.update(schema.episodes).set(drizzleUpdates).where(eq(schema.episodes.id, id)).run()
  const nextStoryboardVersion = shouldCreateNextVersion
    ? createEpisodeStoryboardVersion(id, {
        sourceVersionId: activeVersion?.id ?? null,
        rebreakInstruction: '剧本内容已修改，需重新拆解分镜',
      })
    : null
  return success(c, nextStoryboardVersion ? {
    storyboard_version: toSnakeCase(nextStoryboardVersion),
    invalidated_storyboard_version: true,
  } : {
    invalidated_storyboard_version: false,
  })
})

// GET /episodes/:id/characters — characters linked to this episode
app.get('/:id/characters', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const episode = getActiveEpisode(episodeId)
  if (!episode) return notFound(c, 'Episode not found')
  const result = attachEpisodePendingConflicts(
    episodeId,
    'character',
    listCanonicalEpisodeAssets({ episodeId, kind: 'character' }),
  )
  return success(c, toSnakeCaseArray(result))
})

// GET /episodes/:id/scenes — scenes linked to this episode
app.get('/:id/scenes', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const episode = getActiveEpisode(episodeId)
  if (!episode) return notFound(c, 'Episode not found')
  const result = attachEpisodePendingConflicts(
    episodeId,
    'scene',
    listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }),
  )
  return success(c, toSnakeCaseArray(result))
})

// GET /episodes/:episode_id/storyboards
app.get('/:episode_id/storyboards', async (c) => {
  const episodeId = Number(c.req.param('episode_id'))
  const episode = getActiveEpisode(episodeId)
  if (!episode) return notFound(c, 'Episode not found')
  let targetVersion
  try {
    targetVersion = parseStoryboardVersionQuery(c, episodeId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'invalid storyboard version')
  }
  const rows = targetVersion ? listStoryboardsForVersion(episodeId, targetVersion.id) : []
  const storyboardIds = rows.map(row => row.id)
  const links = storyboardIds.length
    ? db.select().from(schema.storyboardCharacters)
      .where(inArray(schema.storyboardCharacters.storyboardId, storyboardIds)).all()
    : []
  const propLinks = storyboardIds.length
    ? db.select().from(schema.storyboardProps)
      .where(inArray(schema.storyboardProps.storyboardId, storyboardIds)).all()
    : []
  const charIdsByStoryboard = new Map<number, number[]>()
  const propIdsByStoryboard = new Map<number, number[]>()
  for (const link of links) {
    const arr = charIdsByStoryboard.get(link.storyboardId) || []
    arr.push(link.characterId)
    charIdsByStoryboard.set(link.storyboardId, arr)
  }
  for (const link of propLinks) {
    const arr = propIdsByStoryboard.get(link.storyboardId) || []
    arr.push(link.propId)
    propIdsByStoryboard.set(link.storyboardId, arr)
  }

  const allChars = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
  const allProps = listCanonicalEpisodeAssets({ episodeId, kind: 'prop' })

  return success(c, rows.map((row) => {
    const normalized = canonicalizeStoryboardBindings({
      dramaId: episode?.dramaId || 0,
      sceneId: row.sceneId,
      characterIds: charIdsByStoryboard.get(row.id) || [],
      propIds: propIdsByStoryboard.get(row.id) || [],
    })
    return {
      ...toSnakeCase(row),
      scene_id: normalized.sceneId,
      character_ids: normalized.characterIds,
      prop_ids: normalized.propIds,
      characters: allChars
        .filter(ch => normalized.characterIds.includes(ch.id))
        .map(ch => toSnakeCase(ch)),
      props: allProps
        .filter(prop => normalized.propIds.includes(prop.id))
        .map(prop => toSnakeCase(prop)),
    }
  }))
})

// GET /episodes/:id/storyboard-versions
app.get('/:id/storyboard-versions', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  return success(c, buildEpisodeStoryboardVersionSummaries(episodeId).map(item => toSnakeCase(item)))
})

// POST /episodes/:id/storyboard-versions/:version_id/lock
app.post('/:id/storyboard-versions/:version_id/lock', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const versionId = Number(c.req.param('version_id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  try {
    const version = lockEpisodeStoryboardVersion(episodeId, versionId)
    return success(c, toSnakeCase(version))
  } catch (error: any) {
    return badRequest(c, error?.message || '分镜版本锁定失败')
  }
})

// POST /episodes/:id/storyboard-versions/:version_id/duplicate
app.post('/:id/storyboard-versions/:version_id/duplicate', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const versionId = Number(c.req.param('version_id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  try {
    const version = duplicateEpisodeStoryboardVersion(episodeId, versionId)
    return success(c, {
      storyboard_version: toSnakeCase(version),
      versions: buildEpisodeStoryboardVersionSummaries(episodeId).map(item => toSnakeCase(item)),
    })
  } catch (error: any) {
    return badRequest(c, error?.message || '复制分镜版本失败')
  }
})

// POST /episodes/:id/storyboard-versions/rebreak
app.post('/:id/storyboard-versions/rebreak', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')

  const body = await c.req.json().catch(() => ({}))
  const rawMode = String(body.mode || body.rebreak_mode || body.rebreakMode || '').trim()
  const mode = rawMode === 'full_rebreak_from_script' ? 'full_rebreak_from_script' : 'optimize_from_version'
  const instruction = String(body.instruction || '').trim()
  if (mode === 'optimize_from_version' && !instruction) return badRequest(c, 'instruction required')
  const textConfigId = Number(body.text_config_id ?? body.textConfigId ?? 0) || undefined
  const storyboardTargetDurationSeconds = Number(
    body.storyboard_target_duration_seconds
    ?? body.storyboardTargetDurationSeconds
    ?? body.storyboard_target_duration
    ?? body.storyboardTargetDuration
    ?? 0,
  ) || undefined

  let sourceVersion: ReturnType<typeof getEpisodeStoryboardVersion> | null = null
  try {
    const sourceId = body.source_storyboard_version_id != null ? Number(body.source_storyboard_version_id) : null
    sourceVersion = sourceId != null
      ? getEpisodeStoryboardVersion(episodeId, sourceId)
      : requireActiveEpisodeStoryboardVersion(episodeId, null)
  } catch (error: any) {
    if (mode === 'optimize_from_version') {
      return badRequest(c, error?.message || '请选择要参考的分镜版本')
    }
  }
  if (mode === 'optimize_from_version' && !sourceVersion) return badRequest(c, '请先选择要参考的分镜版本')

  const newVersion = createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: sourceVersion?.id || null,
    rebreakInstruction: mode === 'full_rebreak_from_script'
      ? (instruction ? `从剧本重拆：${instruction}` : '从剧本重拆')
      : instruction,
  })

  markEpisodeStageStatus(episodeId, 'storyboard', 'processing', {
    inputSnapshot: {
      episode_id: episodeId,
      drama_id: ep.dramaId,
      storyboard_version_id: newVersion.id,
      source_storyboard_version_id: sourceVersion?.id || null,
      mode,
      text_config_id: textConfigId,
      storyboard_target_duration_seconds: storyboardTargetDurationSeconds || null,
      instruction,
    },
  })

  const rebreakMessage = buildStoryboardRuntimeInstruction(
    mode === 'full_rebreak_from_script' ? 'full_rebreak_from_script' : 'optimize_from_version',
    {
      instruction,
      sourceVersionLabel: sourceVersion?.label || null,
    },
  )

  void runStoryboardStructured({
    episodeId,
    dramaId: ep.dramaId,
    storyboardVersionId: newVersion.id,
    sourceStoryboardVersionId: mode === 'optimize_from_version' ? sourceVersion?.id : null,
    storyboardTargetDurationSeconds: mode === 'full_rebreak_from_script' ? storyboardTargetDurationSeconds : null,
    instructions: rebreakMessage,
    textConfigId,
  }).then((result) => {
    assertStoryboardVerificationComplete(result.storyboardVerification)
    markEpisodeStageStatus(episodeId, 'storyboard', 'completed', {
      verificationStatus: 'passed',
      verificationReport: {
        prompt_source_evidence: result.promptSourceEvidence,
        current_run_attempted: true,
        current_run_succeeded: true,
        storyboard_verification: result.storyboardVerification,
      },
      outputSnapshot: {
        storyboard_version_id: newVersion.id,
        source_storyboard_version_id: sourceVersion?.id || null,
        mode,
        storyboard_target_duration_seconds: storyboardTargetDurationSeconds || null,
        instruction,
        text: result.text || '',
        tool_calls: result.toolCalls || [],
        tool_results: result.toolResults || [],
        prompt_source_evidence: result.promptSourceEvidence,
        storyboard_verification: result.storyboardVerification,
      },
    })
  }).catch((err: any) => {
    const storyboardDiagnostics = getStoryboardStructuredFailureDiagnostics(err)
    markEpisodeStageStatus(episodeId, 'storyboard', 'failed', {
      errorMessage: String(err?.message || 'Storyboard rebreak failed'),
      outputSnapshot: {
        storyboard_version_id: newVersion.id,
        source_storyboard_version_id: sourceVersion?.id || null,
        mode,
        instruction,
        ...(storyboardDiagnostics.length ? { storyboard_structured_failures: storyboardDiagnostics } : {}),
      },
    })
  })

  return success(c, {
    queued: true,
    storyboard_version: toSnakeCase(newVersion),
  })
})

// GET /episodes/:id/pipeline-status — 流水线进度
app.get('/:id/pipeline-status', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  let targetVersion
  try {
    targetVersion = parseStoryboardVersionQuery(c, episodeId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'invalid storyboard version')
  }

  const chars = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
  const scenes = listCanonicalEpisodeAssets({ episodeId, kind: 'scene' })
  const props = listCanonicalEpisodeAssets({ episodeId, kind: 'prop' })
  const storyboardConditions = [
    eq(schema.storyboards.episodeId, episodeId),
    isNull(schema.storyboards.deletedAt),
  ]
  const mergeConditions = [
    eq(schema.videoMerges.episodeId, episodeId),
    isNull(schema.videoMerges.deletedAt),
    or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, ep.dramaId))!,
  ]
  if (targetVersion) {
    storyboardConditions.push(eq(schema.storyboards.storyboardVersionId, targetVersion.id))
    mergeConditions.push(eq(schema.videoMerges.storyboardVersionId, targetVersion.id))
  }
  const sbs = db.select().from(schema.storyboards).where(and(...storyboardConditions)).all()
  const merges = db.select().from(schema.videoMerges).where(and(...mergeConditions)).all()

  const charsWithVoice = chars.filter(c => c.voiceStyle)
  const charsWithSample = chars.filter(c => c.voiceSampleUrl)
  const sbsWithImage = sbs.filter(s => s.composedImage)
  const sbsWithVideo = sbs.filter(s => s.videoUrl)
  const sbsComposed = sbs.filter(s => s.composedVideoUrl)
  const latestMerge = merges[merges.length - 1]
  const hasExtractedAssets = chars.length > 0 || scenes.length > 0 || props.length > 0
  const voicesDone = hasExtractedAssets && (chars.length === 0 || charsWithVoice.length === chars.length)
  const voiceSamplesDone = voicesDone && (chars.length === 0 || charsWithSample.length === charsWithVoice.length)
  const productionBlocker = getEpisodeMediaProductionBlocker(episodeId)
  const productionBlockReason = productionBlocker ? mediaProductionBlockMessage(productionBlocker) : ''

  function stepStatus(done: boolean, partial?: boolean) {
    if (done) return 'done'
    if (partial) return 'partial'
    return 'pending'
  }
  function blockedStep(extra: Record<string, unknown> = {}) {
    return {
      status: 'blocked',
      blocked_by: productionBlocker?.stageType || null,
      reason: productionBlockReason,
      ...extra,
    }
  }

  return success(c, {
    episode_id: episodeId,
    governance: buildEpisodeGovernanceSnapshot(episodeId, targetVersion?.id || null),
    steps: {
      script_rewrite: { status: ep.scriptContent ? 'done' : (ep.content ? 'ready' : 'pending') },
      extract_characters: productionBlocker?.stageType === 'extract_assets' ? blockedStep({ count: chars.length }) : { status: stepStatus(chars.length > 0), count: chars.length },
      extract_scenes: productionBlocker?.stageType === 'extract_assets' ? blockedStep({ count: scenes.length, prop_count: props.length }) : { status: stepStatus(scenes.length > 0 || props.length > 0, scenes.length > 0), count: scenes.length, prop_count: props.length },
      assign_voices: productionBlocker ? blockedStep({ assigned: charsWithVoice.length, total: chars.length }) : { status: stepStatus(voicesDone, charsWithVoice.length > 0), assigned: charsWithVoice.length, total: chars.length },
      generate_voice_samples: productionBlocker ? blockedStep({ completed: charsWithSample.length, total: charsWithVoice.length }) : { status: stepStatus(voiceSamplesDone, charsWithSample.length > 0), completed: charsWithSample.length, total: charsWithVoice.length },
      extract_storyboards: productionBlocker ? blockedStep({ count: sbs.length }) : { status: stepStatus(sbs.length > 0), count: sbs.length },
      generate_images: productionBlocker ? blockedStep({ completed: sbsWithImage.length, total: sbs.length }) : { status: stepStatus(sbsWithImage.length === sbs.length && sbs.length > 0, sbsWithImage.length > 0), completed: sbsWithImage.length, total: sbs.length },
      generate_videos: productionBlocker ? blockedStep({ completed: sbsWithVideo.length, total: sbs.length }) : { status: stepStatus(sbsWithVideo.length === sbs.length && sbs.length > 0, sbsWithVideo.length > 0), completed: sbsWithVideo.length, total: sbs.length },
      compose_shots: productionBlocker ? blockedStep({ completed: sbsComposed.length, total: sbs.length }) : { status: stepStatus(sbsComposed.length === sbs.length && sbs.length > 0, sbsComposed.length > 0), completed: sbsComposed.length, total: sbs.length },
      merge_episode: productionBlocker ? blockedStep({ merged_url: latestMerge?.mergedUrl }) : { status: latestMerge?.status === 'completed' ? 'done' : (latestMerge ? latestMerge.status : 'pending'), merged_url: latestMerge?.mergedUrl },
    },
  })
})

// GET /episodes/:id/stage-runs — explicit stage governance status
app.get('/:id/stage-runs', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  let targetVersion
  try {
    targetVersion = parseStoryboardVersionQuery(c, episodeId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'invalid storyboard version')
  }
  return success(c, buildEpisodeGovernanceSnapshot(episodeId, targetVersion?.id || null))
})

// POST /episodes/:id/retry-pipeline
app.post('/:id/retry-pipeline', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  const snapshot = retryEpisodePipeline(episodeId)
  kickDramaQueueProcessor(ep.dramaId)
  return success(c, snapshot)
})

// POST /episodes/:id/pause
app.post('/:id/pause', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  return success(c, pauseEpisodeQueue(episodeId))
})

// POST /episodes/:id/resume
app.post('/:id/resume', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  const snapshot = resumeEpisodeQueue(episodeId)
  kickDramaQueueProcessor(ep.dramaId)
  return success(c, snapshot)
})

// POST /episodes/:id/force-release-queue
app.post('/:id/force-release-queue', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  const body = await c.req.json().catch(() => ({}))
  return success(c, forceReleaseEpisodeQueue(episodeId, body.reason || 'Released by user'))
})

// POST /episodes/:id/rollback-stage
app.post('/:id/rollback-stage', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  const body = await c.req.json().catch(() => ({}))
  const stageType = String(body.stage_type || '').trim()
  if (!EPISODE_STAGE_ORDER.includes(stageType as any)) {
    return badRequest(c, 'invalid stage_type')
  }
  return success(c, rollbackEpisodeStage(episodeId, stageType as any))
})

// DELETE /episodes/:id - soft delete episode and detach current artifacts while preserving generation history.
app.delete('/:id', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const ep = getActiveEpisode(episodeId)
  if (!ep) return notFound(c, 'Episode not found')
  return success(c, deleteEpisodeAndCleanup(episodeId))
})

export default app
