import { Hono } from 'hono'
import { and, desc, eq, isNotNull, isNull, or, type SQL } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, created, badRequest } from '../utils/response.js'
import { generateVideo, recoverStuckVideoGenerations } from '../services/video-generation.js'
import {
  linkStoryboardVideoGlobalReferencesToEpisode,
} from '../services/asset-reference-names.js'
import {
  validateReferences,
  type PromptReferenceValidationResult,
} from '../services/prompt-reference-validation.js'
import { logTaskError, logTaskPayload, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { requireLockedEpisodeStoryboardVersion, requireStoryboardsInActiveVersion } from '../services/storyboard-versions.js'
import { applyVideoGenerationToTarget } from '../services/generation-history.js'
import { requireActiveDrama } from '../services/production-guards.js'
import { withCriticalAssetLibrarySync } from '../services/asset-library-sync.js'
import {
  isPrimaryStoryboardVideoTarget,
  normalizeVideoGenerationTargetType,
} from '../services/video-target-types.js'
import { ensureSegmentStoryContext } from '../services/segment-context-refresh.js'

const app = new Hono()

function referenceValidationMessage(result: PromptReferenceValidationResult) {
  if (result.ambiguous.length) {
    return `引用不明确：${result.ambiguous.map((item) => `@${item}`).join('、')}，请使用完整引用名`
  }
  if (result.unknown.length) {
    return `存在未识别引用：${result.unknown.map((item) => `@${item}`).join('、')}`
  }
  return ''
}

function referenceSnapshotFromResolution(result: PromptReferenceValidationResult) {
  return result.matchedAssets
    .map((asset) => ({
      kind: asset.kind,
      sourceType: asset.kind,
      refName: asset.refName,
      entityId: asset.id,
      imageUrl: asset.imageUrl,
    }))
    .filter((asset) => String(asset.imageUrl || '').trim())
}

function requireVideoGenerationStoryboardDrama(row: typeof schema.videoGenerations.$inferSelect) {
  if (!row.storyboardId || !row.dramaId) return
  const storyboardDramaId = requireActiveStoryboardDramaId(row.storyboardId)
  if (storyboardDramaId !== row.dramaId) {
    throw new Error('Video generation does not belong to this storyboard drama')
  }
}

function requireActiveDramaIfPresent(dramaId?: number | null) {
  const id = Number(dramaId || 0)
  if (id) requireActiveDrama(id)
}

function requireActiveStoryboardDramaId(storyboardId: number) {
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) throw new Error('Storyboard not found')
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, storyboard.episodeId)).all()
  if (!episode || episode.deletedAt) throw new Error('Episode not found')
  requireActiveDrama(episode.dramaId)
  return episode.dramaId
}

function requireActiveVideoGenerationScope(row: typeof schema.videoGenerations.$inferSelect) {
  if (row.customRepairShotId) {
    requireActiveCustomRepairShotScope(row.customRepairShotId, row.dramaId)
    return
  }
  if (row.storyboardId) {
    const storyboardDramaId = requireActiveStoryboardDramaId(row.storyboardId)
    if (row.dramaId && row.dramaId !== storyboardDramaId) {
      throw new Error('Video generation does not belong to this storyboard drama')
    }
    return
  }
  requireActiveDramaIfPresent(row.dramaId)
}

function requireActiveCustomRepairShotScope(customRepairShotId: number, recordDramaId?: number | null) {
  const [repairShot] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, customRepairShotId)).all()
  if (!repairShot || repairShot.deletedAt) throw new Error('Custom repair shot not found')
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, repairShot.episodeId)).all()
  if (!episode || episode.deletedAt) throw new Error('Episode not found')
  requireActiveDrama(episode.dramaId)
  requireLockedEpisodeStoryboardVersion(repairShot.episodeId, repairShot.storyboardVersionId)
  if (recordDramaId && recordDramaId !== episode.dramaId) {
    throw new Error('Video generation does not belong to this custom repair shot drama')
  }
  return { repairShot, episode, dramaId: episode.dramaId }
}

// POST /videos — Generate video
app.post('/', async (c) => {
  const body = await c.req.json()
  const productionAction = String(body.production_action || body.productionAction || '').trim()
  const storyboardId = Number(body.storyboard_id || body.storyboardId || 0) || null
  const segmentId = Number(body.segment_id || body.segmentId || 0) || null
  const customRepairShotId = Number(body.custom_repair_shot_id || body.customRepairShotId || 0) || null
  const requestedAspectRatio = body.aspect_ratio ?? body.aspectRatio
  const requestedResolution = body.resolution ?? body.video_resolution ?? body.videoResolution
  if (productionAction === 'video_prompt') return badRequest(c, 'production_action_deprecated')
  if (productionAction) return badRequest(c, 'Unsupported video production_action')
  if (!String(body.prompt || '').trim()) return badRequest(c, 'prompt is required')

  try {
    const targetType = normalizeVideoGenerationTargetType({
      targetType: body.target_type || body.targetType,
      storyboardId,
      segmentId,
      customRepairShotId,
    })
    let resolvedDramaId: number | undefined = body.drama_id != null ? Number(body.drama_id) : undefined
    let storyboardVersionId: number | null = null
    let contextEpisodeId: number | undefined
    let configId: number | undefined = body.config_id != null ? Number(body.config_id) : undefined
    const textConfigId: number | undefined = body.text_config_id != null
      ? Number(body.text_config_id)
      : (body.textConfigId != null ? Number(body.textConfigId) : undefined)
    let finalPrompt = String(body.prompt || '').trim()
    let promptSourceEvidence = body.prompt_source_evidence || body.promptSourceEvidence
    let resolvedReferenceMode = body.reference_mode || body.referenceMode
    let resolvedImageUrl = body.image_url || body.imageUrl
    let resolvedFirstFrameUrl = body.first_frame_url || body.firstFrameUrl
    let resolvedLastFrameUrl = body.last_frame_url || body.lastFrameUrl
    let resolvedReferenceImageUrls = body.reference_image_urls || body.referenceImageUrls
    let resolvedReferenceVideoUrls = body.reference_video_urls || body.referenceVideoUrls
    let resolvedReferenceAudioUrls = body.reference_audio_urls || body.referenceAudioUrls
    let resolvedReferenceSnapshot = body.reference_snapshot || body.referenceSnapshot
    const requestHasFirstFrameUrl = body.first_frame_url !== undefined || body.firstFrameUrl !== undefined
    const requestHasLastFrameUrl = body.last_frame_url !== undefined || body.lastFrameUrl !== undefined
    if (storyboardId) {
      requireStoryboardsInActiveVersion([storyboardId])
      const [sb] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
      if (!sb) return badRequest(c, 'Storyboard not found')
      requireLockedEpisodeStoryboardVersion(sb.episodeId, sb.storyboardVersionId)
      const [ep] = db.select().from(schema.episodes).where(eq(schema.episodes.id, sb.episodeId)).all()
      if (!ep) return badRequest(c, 'Episode not found')
      if (resolvedDramaId && resolvedDramaId !== ep.dramaId) {
        return badRequest(c, 'Video generation drama does not match storyboard drama')
      }
      resolvedDramaId = ep.dramaId
      contextEpisodeId = ep.id
      storyboardVersionId = Number(sb.storyboardVersionId || 0) || null
      requireActiveDrama(resolvedDramaId)
      if (configId == null && ep.videoConfigId != null) configId = ep.videoConfigId

      const referenceResolution = validateReferences(finalPrompt, { type: 'storyboard', storyboardId }, {
        referenceImageUrls: resolvedReferenceImageUrls,
        imageUrl: resolvedImageUrl,
        referenceMode: resolvedReferenceMode,
      })

      const referenceError = referenceValidationMessage(referenceResolution)
      if (referenceError) return badRequest(c, referenceError)
      finalPrompt = referenceResolution.normalizedPrompt || finalPrompt

      const needsEpisodeLink = referenceResolution.matchedAssets
        .some((item) => item.isGlobal && item.kind !== 'custom_reference')
      if (needsEpisodeLink) {
        withCriticalAssetLibrarySync({
          dramaId: resolvedDramaId || 0,
          write: (tx) => linkStoryboardVideoGlobalReferencesToEpisode({
            storyboardId,
            matchedAssets: referenceResolution.matchedAssets,
            executor: tx,
          }),
        })
      } else {
        linkStoryboardVideoGlobalReferencesToEpisode({
          storyboardId,
          matchedAssets: referenceResolution.matchedAssets,
        })
      }

      resolvedReferenceImageUrls = referenceResolution.referenceImageUrls.length
        ? referenceResolution.referenceImageUrls
        : undefined
      resolvedImageUrl = referenceResolution.imageUrl || undefined
      if (!resolvedReferenceMode && referenceResolution.referenceMode) {
        resolvedReferenceMode = referenceResolution.referenceMode
      }
      if (!resolvedReferenceSnapshot) {
        const snapshot = referenceSnapshotFromResolution(referenceResolution)
        if (snapshot.length) resolvedReferenceSnapshot = snapshot
      }
    }
    if (segmentId) {
      const [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
      if (!segment || segment.deletedAt || segment.status === 'outdated') return badRequest(c, 'Segment not found')
      requireLockedEpisodeStoryboardVersion(segment.episodeId, segment.storyboardVersionId)
      const [ep] = db.select().from(schema.episodes).where(eq(schema.episodes.id, segment.episodeId)).all()
      if (!ep || ep.deletedAt) return badRequest(c, 'Episode not found')
      if (resolvedDramaId && resolvedDramaId !== ep.dramaId) {
        return badRequest(c, 'Video generation drama does not match segment drama')
      }
      resolvedDramaId = ep.dramaId
      contextEpisodeId = ep.id
      storyboardVersionId = Number(segment.storyboardVersionId || 0) || null
      requireActiveDrama(resolvedDramaId)
      if (configId == null && ep.videoConfigId != null) configId = ep.videoConfigId
      await ensureSegmentStoryContext(segmentId, { textConfigId })

      const referenceResolution = validateReferences(finalPrompt, { type: 'segment', segmentId }, {
        referenceImageUrls: resolvedReferenceImageUrls,
        imageUrl: resolvedImageUrl,
        referenceMode: resolvedReferenceMode,
      })
      const referenceError = referenceValidationMessage(referenceResolution)
      if (referenceError) return badRequest(c, referenceError)
      finalPrompt = referenceResolution.normalizedPrompt || finalPrompt
      resolvedReferenceImageUrls = referenceResolution.referenceImageUrls.length
        ? referenceResolution.referenceImageUrls
        : undefined
      resolvedImageUrl = referenceResolution.imageUrl || undefined
      if (!resolvedReferenceMode && referenceResolution.referenceMode) {
        resolvedReferenceMode = referenceResolution.referenceMode
      }
      if (!resolvedReferenceSnapshot) {
        const snapshot = referenceSnapshotFromResolution(referenceResolution)
        if (snapshot.length) resolvedReferenceSnapshot = snapshot
      }
    }
    if (customRepairShotId) {
      const { repairShot, episode, dramaId } = requireActiveCustomRepairShotScope(customRepairShotId, resolvedDramaId)
      if (resolvedDramaId && resolvedDramaId !== dramaId) {
        return badRequest(c, 'Video generation drama does not match custom repair shot drama')
      }
      resolvedDramaId = dramaId
      contextEpisodeId = episode.id
      storyboardVersionId = Number(repairShot.storyboardVersionId || 0) || null
      if (configId == null && episode.videoConfigId != null) configId = episode.videoConfigId
      resolvedReferenceMode = resolvedReferenceMode || repairShot.referenceMode || undefined
      if (resolvedReferenceMode === 'first_last') {
        if (!requestHasFirstFrameUrl) resolvedFirstFrameUrl = resolvedFirstFrameUrl || repairShot.firstFrameUrl || undefined
        if (!requestHasLastFrameUrl) resolvedLastFrameUrl = resolvedLastFrameUrl || repairShot.lastFrameUrl || undefined
      }

      const referenceResolution = validateReferences(finalPrompt, { type: 'custom_shot_repair', customRepairShotId }, {
        referenceImageUrls: resolvedReferenceImageUrls,
        imageUrl: resolvedImageUrl,
        referenceMode: resolvedReferenceMode,
      })
      const referenceError = referenceValidationMessage(referenceResolution)
      if (referenceError) return badRequest(c, referenceError)
      finalPrompt = referenceResolution.normalizedPrompt || finalPrompt
      resolvedReferenceImageUrls = referenceResolution.referenceImageUrls.length
        ? referenceResolution.referenceImageUrls
        : undefined
      resolvedImageUrl = referenceResolution.imageUrl || undefined
      if (!resolvedReferenceMode && referenceResolution.referenceMode) {
        resolvedReferenceMode = referenceResolution.referenceMode
      }
      if (!resolvedReferenceSnapshot) {
        const snapshot = referenceSnapshotFromResolution(referenceResolution)
        if (snapshot.length) resolvedReferenceSnapshot = snapshot
      }
    }

    logTaskStart('VideoAPI', 'generate', {
      storyboardId,
      segmentId,
      customRepairShotId,
      targetType,
      dramaId: resolvedDramaId,
      referenceMode: resolvedReferenceMode,
      configId,
      textConfigId,
      duration: body.duration,
      aspectRatio: requestedAspectRatio,
      resolution: requestedResolution,
    })
    logTaskPayload('VideoAPI', 'request body', body)
    const id = await generateVideo({
      storyboardId: storyboardId || undefined,
      segmentId: segmentId || undefined,
      customRepairShotId: customRepairShotId || undefined,
      storyboardVersionId,
      targetType,
      dramaId: resolvedDramaId,
      episodeId: contextEpisodeId,
      prompt: finalPrompt,
      promptSourceEvidence,
      model: body.model,
      referenceMode: resolvedReferenceMode,
      imageUrl: resolvedImageUrl,
      firstFrameUrl: resolvedFirstFrameUrl,
      lastFrameUrl: resolvedLastFrameUrl,
      referenceImageUrls: resolvedReferenceImageUrls,
      referenceSnapshot: resolvedReferenceSnapshot,
      referenceVideoUrls: resolvedReferenceVideoUrls,
      referenceAudioUrls: resolvedReferenceAudioUrls,
      duration: body.duration,
      aspectRatio: requestedAspectRatio,
      resolution: requestedResolution,
      configId,
    })

    const [record] = db.select().from(schema.videoGenerations)
      .where(eq(schema.videoGenerations.id, id)).all()
    logTaskSuccess('VideoAPI', 'generate', { generationId: id, provider: record?.provider })
    return created(c, record ? { ...record, reusedExisting: false, reused_existing: false } : record)
  } catch (err: any) {
    logTaskError('VideoAPI', 'generate', { error: err.message })
    return badRequest(c, err.message)
  }
})

// GET /videos/:id
app.get('/:id', async (c) => {
  recoverStuckVideoGenerations()
  const id = Number(c.req.param('id'))
  const [row] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, id)).all()
  if (row) {
    try {
      requireActiveVideoGenerationScope(row)
    } catch (err: any) {
      return badRequest(c, err.message)
    }
  }
  return success(c, row || null)
})

// POST /videos/:id/select — Use a completed historical AI video as the current shot video
app.post('/:id/select', async (c) => {
  const id = Number(c.req.param('id'))
  try {
	    const [current] = db.select().from(schema.videoGenerations)
	      .where(eq(schema.videoGenerations.id, id)).all()
	    if (!current) return badRequest(c, 'Video generation not found')
		    requireActiveVideoGenerationScope(current)
    if (current.storyboardId) {
      requireStoryboardsInActiveVersion([current.storyboardId])
      requireVideoGenerationStoryboardDrama(current)
    }

	    const result = applyVideoGenerationToTarget(id)
    const [row] = db.select().from(schema.videoGenerations)
      .where(eq(schema.videoGenerations.id, id)).all()
    return success(c, { ...result, generation: row })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /videos — List by storyboard_id or drama_id
app.get('/', async (c) => {
  recoverStuckVideoGenerations()
	  const storyboardId = Number(c.req.query('storyboard_id') || 0)
	  const segmentId = Number(c.req.query('segment_id') || 0)
		  const customRepairShotId = Number(c.req.query('custom_repair_shot_id') || c.req.query('customRepairShotId') || 0)
		  const dramaId = Number(c.req.query('drama_id') || 0)
		  const storyboardVersionId = Number(c.req.query('storyboard_version_id') || c.req.query('storyboardVersionId') || 0)
		  const targetType = String(c.req.query('target_type') || c.req.query('targetType') || '').trim()
		  const conditions: SQL[] = []
		  conditions.push(storyboardVersionId
		    ? eq(schema.videoGenerations.storyboardVersionId, storyboardVersionId)
		    : isNotNull(schema.videoGenerations.storyboardVersionId))
		  if (storyboardId) {
	    conditions.push(eq(schema.videoGenerations.storyboardId, storyboardId))
	    conditions.push(targetType
	      ? eq(schema.videoGenerations.targetType, targetType)
		      : or(
		          isNull(schema.videoGenerations.targetType),
		          eq(schema.videoGenerations.targetType, 'storyboard_legacy'),
		          eq(schema.videoGenerations.targetType, 'storyboard'),
		          eq(schema.videoGenerations.targetType, 'shot_repair'),
		        )!)
	    let storyboardDramaId: number | null = null
    try {
      storyboardDramaId = requireActiveStoryboardDramaId(storyboardId)
    } catch (err: any) {
      return badRequest(c, err.message)
    }
    if (dramaId && storyboardDramaId && dramaId !== storyboardDramaId) return success(c, [])
    if (storyboardDramaId) {
      const sameDramaOrLegacy = or(
        isNull(schema.videoGenerations.dramaId),
        eq(schema.videoGenerations.dramaId, storyboardDramaId),
      )
      if (sameDramaOrLegacy) conditions.push(sameDramaOrLegacy)
    }
	  }
	  if (segmentId) {
	    conditions.push(eq(schema.videoGenerations.segmentId, segmentId))
	    conditions.push(eq(schema.videoGenerations.targetType, targetType || 'segment'))
	  } else if (customRepairShotId) {
	    try {
	      const scope = requireActiveCustomRepairShotScope(customRepairShotId)
	      if (dramaId && scope.dramaId && dramaId !== scope.dramaId) return success(c, [])
	    } catch (err: any) {
	      return badRequest(c, err.message)
	    }
	    conditions.push(eq(schema.videoGenerations.customRepairShotId, customRepairShotId))
	    conditions.push(eq(schema.videoGenerations.targetType, targetType || 'custom_shot_repair'))
	  } else if (!storyboardId && targetType) {
	    conditions.push(eq(schema.videoGenerations.targetType, targetType))
		  } else if (!storyboardId && !segmentId && !customRepairShotId) {
		    if (!storyboardVersionId) {
		      conditions.push(or(
		        isNull(schema.videoGenerations.targetType),
		        eq(schema.videoGenerations.targetType, 'storyboard_legacy'),
		      )!)
		    }
		  }
	  if (dramaId) {
    try {
      requireActiveDrama(dramaId)
    } catch (err: any) {
      return badRequest(c, err.message)
    }
    conditions.push(eq(schema.videoGenerations.dramaId, dramaId))
  }

  const base = db.select().from(schema.videoGenerations)
  const rows = conditions.length
    ? base.where(and(...conditions)).orderBy(desc(schema.videoGenerations.id)).all()
    : base.orderBy(desc(schema.videoGenerations.id)).all()

  return success(c, rows)
})

// DELETE /videos/:id
app.delete('/:id', async (c) => {
  return badRequest(c, '已生成视频不删除；如需更换，请在视频版本中选择其他版本使用')
})

export default app
