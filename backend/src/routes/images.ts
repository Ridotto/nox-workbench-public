import { Hono } from 'hono'
import { and, eq, isNull, or, type SQL } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, created, now, badRequest } from '../utils/response.js'
import { cancelImageGeneration, generateImage } from '../services/image-generation.js'
import { logTaskError, logTaskPayload, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import {
  collectStoryboardReferenceImages,
  normalizeReferenceImageInput,
  resolveCurrentAssetReferenceImages,
} from '../services/storyboard-reference-assets.js'
import { requireLockedEpisodeStoryboardVersion, requireStoryboardsInActiveVersion } from '../services/storyboard-versions.js'
import { applyImageGenerationToTarget } from '../services/generation-history.js'
import { buildProductionPrompt } from '../services/production-prompt-actions.js'
import {
  canonicalizeLegacyCustomReferenceId,
  canonicalizeStoryboardBindings,
  episodeAllowsCanonicalAssetId,
  listCanonicalDramaAssets,
} from '../services/asset-library-read-bridge.js'
import { syncAssetLibraryAfterLegacyWrite, withCriticalAssetLibrarySync } from '../services/asset-library-sync.js'
import { requireActiveDrama } from '../services/production-guards.js'
import { linkCanonicalCharacterToEpisode, linkCanonicalPropToEpisode, linkCanonicalSceneToEpisode } from '../services/canonical-asset-service.js'

const app = new Hono()

function canonicalizeImageGenerationAssetIds(row: typeof schema.imageGenerations.$inferSelect) {
  const dramaId = Number(row.dramaId || 0)
  if (row.imageType === 'prompt_reference') return row
  if (!dramaId) return row
  const normalized = canonicalizeStoryboardBindings({
    dramaId,
    sceneId: row.sceneId || null,
    characterIds: row.characterId ? [row.characterId] : [],
    propIds: row.propId ? [row.propId] : [],
  })
  const customReferenceId = Number(String(row.frameType || '').match(/^custom_reference_asset:(\d+)$/)?.[1] || 0)
  const canonicalCustomReferenceId = customReferenceId
    ? canonicalizeLegacyCustomReferenceId({ dramaId, assetId: customReferenceId })
    : 0
  return {
    ...row,
    sceneId: normalized.sceneId || row.sceneId,
    characterId: normalized.characterIds[0] || row.characterId,
    propId: normalized.propIds[0] || row.propId,
    frameType: canonicalCustomReferenceId
      ? `custom_reference_asset:${canonicalCustomReferenceId}`
      : row.frameType,
  }
}

function requireImageGenerationStoryboardDrama(row: typeof schema.imageGenerations.$inferSelect) {
  if (!row.storyboardId || !row.dramaId) return
  const storyboardDramaId = requireActiveStoryboardDramaId(row.storyboardId)
  if (storyboardDramaId !== row.dramaId) {
    throw new Error('Image generation does not belong to this storyboard drama')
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

function requireActiveImageGenerationScope(row: typeof schema.imageGenerations.$inferSelect) {
  if (row.storyboardId) {
    const storyboardDramaId = requireActiveStoryboardDramaId(row.storyboardId)
    if (row.dramaId && row.dramaId !== storyboardDramaId) {
      throw new Error('Image generation does not belong to this storyboard drama')
    }
    return
  }
  requireActiveDramaIfPresent(row.dramaId)
}

function optionalPositiveId(value: unknown) {
  if (value == null || value === '') return undefined
  const id = Number(value)
  return Number.isFinite(id) && id > 0 ? id : undefined
}

function ensureSameDirectTargetDrama(currentDramaId: number | undefined, targetDramaId: number, label: string) {
  if (currentDramaId && currentDramaId !== targetDramaId) {
    throw new Error(`Image generation drama does not match ${label} drama`)
  }
  return targetDramaId
}

type DirectAssetKind = 'character' | 'scene' | 'prop'

function directTargetIsGlobal(options: {
  dramaId: number
  kind: DirectAssetKind
  assetId: number
}) {
  const row = listCanonicalDramaAssets({ dramaId: options.dramaId, kind: options.kind })
    .find(item => item.id === options.assetId)
  return !!row?.isGlobal
}

function insertDirectTargetEpisodeLink(executor: any, episodeId: number, kind: DirectAssetKind, assetId: number) {
  if (kind === 'character') {
    linkCanonicalCharacterToEpisode({
      executor,
      episodeId,
      characterId: assetId,
      source: 'direct_image_target',
    })
    return
  }
  if (kind === 'scene') {
    linkCanonicalSceneToEpisode({
      executor,
      episodeId,
      sceneId: assetId,
      source: 'direct_image_target',
    })
    return
  }
  linkCanonicalPropToEpisode({
    executor,
    episodeId,
    propId: assetId,
    source: 'direct_image_target',
  })
}

function ensureDirectTargetEpisodeScope(options: {
  episodeId?: number
  dramaId?: number
  kind: DirectAssetKind
  assetId?: number
  label: string
  executor?: any
}) {
  if (!options.episodeId || !options.assetId) return false
  if (episodeAllowsCanonicalAssetId({
    episodeId: options.episodeId,
    kind: options.kind,
    assetId: options.assetId,
  })) return false
  if (!options.dramaId || !directTargetIsGlobal({
    dramaId: options.dramaId,
    kind: options.kind,
    assetId: options.assetId,
  })) {
    throw new Error(`${options.label}_id must belong to the current episode or be global`)
  }
  insertDirectTargetEpisodeLink(options.executor || db, options.episodeId, options.kind, options.assetId)
  return true
}

function resolveDirectImageTargets(options: {
  dramaId?: number
  episodeId?: number
  sceneId?: number
  characterId?: number
  propId?: number
  executor?: any
}) {
  let resolvedDramaId = options.dramaId
  const executor = options.executor || db

  if (options.sceneId) {
    const [scene] = executor.select().from(schema.scenes)
      .where(eq(schema.scenes.id, options.sceneId)).all()
    if (!scene || scene.deletedAt) throw new Error('Scene not found')
    resolvedDramaId = ensureSameDirectTargetDrama(resolvedDramaId, scene.dramaId, 'scene')
  }

  if (options.characterId) {
    const [character] = executor.select().from(schema.characters)
      .where(eq(schema.characters.id, options.characterId)).all()
    if (!character || character.deletedAt) throw new Error('Character not found')
    resolvedDramaId = ensureSameDirectTargetDrama(resolvedDramaId, character.dramaId, 'character')
  }

  if (options.propId) {
    const [prop] = executor.select().from(schema.props)
      .where(eq(schema.props.id, options.propId)).all()
    if (!prop || prop.deletedAt) throw new Error('Prop not found')
    resolvedDramaId = ensureSameDirectTargetDrama(resolvedDramaId, prop.dramaId, 'prop')
  }

  if (!resolvedDramaId) {
    return {
      dramaId: resolvedDramaId,
      sceneId: options.sceneId,
      characterId: options.characterId,
      propId: options.propId,
      linkedGlobalTarget: false,
    }
  }

  const normalized = canonicalizeStoryboardBindings({
    dramaId: resolvedDramaId,
    sceneId: options.sceneId || null,
    characterIds: options.characterId ? [options.characterId] : [],
    propIds: options.propId ? [options.propId] : [],
  })
  const sceneId = normalized.sceneId || options.sceneId
  const characterId = normalized.characterIds[0] || options.characterId
  const propId = normalized.propIds[0] || options.propId
  const linkedGlobalTarget = [
    ensureDirectTargetEpisodeScope({
      episodeId: options.episodeId,
      dramaId: resolvedDramaId,
      kind: 'scene',
      assetId: sceneId,
      label: 'scene',
      executor,
    }),
    ensureDirectTargetEpisodeScope({
      episodeId: options.episodeId,
      dramaId: resolvedDramaId,
      kind: 'character',
      assetId: characterId,
      label: 'character',
      executor,
    }),
    ensureDirectTargetEpisodeScope({
      episodeId: options.episodeId,
      dramaId: resolvedDramaId,
      kind: 'prop',
      assetId: propId,
      label: 'prop',
      executor,
    }),
  ].some(Boolean)

  return {
    dramaId: resolvedDramaId,
    sceneId,
    characterId,
    propId,
    linkedGlobalTarget,
  }
}

// POST /images — Generate image
app.post('/', async (c) => {
  const body = await c.req.json()
  const productionAction = String(body.production_action || body.productionAction || '').trim()
  if (productionAction && productionAction !== 'storyboard_image') return badRequest(c, 'Unsupported image production_action')
  if (productionAction === 'storyboard_image' && !(body.storyboard_id || body.storyboardId)) {
    return badRequest(c, 'storyboard_id is required for storyboard_image')
  }
  if (!body.prompt && productionAction !== 'storyboard_image') return badRequest(c, 'prompt is required')

  try {
    const storyboardId = optionalPositiveId(body.storyboard_id)
    const segmentId = optionalPositiveId(body.segment_id)
    const requestedEpisodeId = optionalPositiveId(body.episode_id ?? body.episodeId)
    const targetType = String(body.target_type || body.targetType || (segmentId ? 'segment_storyboard' : 'storyboard_legacy')).trim()
    let configId: number | undefined = optionalPositiveId(body.config_id)
    let resolvedDramaId: number | undefined = optionalPositiveId(body.drama_id)
    let contextEpisodeId: number | undefined
    const rawSceneId = optionalPositiveId(body.scene_id)
    const rawCharacterId = optionalPositiveId(body.character_id)
    const rawPropId = optionalPositiveId(body.prop_id)
    if (requestedEpisodeId) {
      const [requestedEpisode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, requestedEpisodeId)).all()
      if (!requestedEpisode || requestedEpisode.deletedAt) return badRequest(c, 'Episode not found')
      if (resolvedDramaId && resolvedDramaId !== requestedEpisode.dramaId) {
        return badRequest(c, 'Image generation drama does not match episode drama')
      }
      resolvedDramaId = requestedEpisode.dramaId
      contextEpisodeId = requestedEpisode.id
      if (configId == null && requestedEpisode.imageConfigId != null) configId = requestedEpisode.imageConfigId
    }
    if (storyboardId) {
      requireStoryboardsInActiveVersion([storyboardId])
      const [sb] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
      if (!sb) return badRequest(c, 'Storyboard not found')
      requireLockedEpisodeStoryboardVersion(sb.episodeId, sb.storyboardVersionId)
      const [ep] = db.select().from(schema.episodes).where(eq(schema.episodes.id, sb.episodeId)).all()
      if (!ep) return badRequest(c, 'Episode not found')
      if (resolvedDramaId && resolvedDramaId !== ep.dramaId) {
        return badRequest(c, 'Image generation drama does not match storyboard drama')
      }
      if (contextEpisodeId && contextEpisodeId !== ep.id) {
        return badRequest(c, 'Image generation targets must belong to the same episode')
      }
      resolvedDramaId = ep.dramaId
      contextEpisodeId = ep.id
      if (configId == null && ep.imageConfigId != null) configId = ep.imageConfigId
    }
    if (segmentId) {
      const [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
      if (!segment || segment.deletedAt || segment.status === 'outdated') return badRequest(c, 'Segment not found')
      requireLockedEpisodeStoryboardVersion(segment.episodeId, segment.storyboardVersionId)
      const [ep] = db.select().from(schema.episodes).where(eq(schema.episodes.id, segment.episodeId)).all()
      if (!ep || ep.deletedAt) return badRequest(c, 'Episode not found')
      if (resolvedDramaId && resolvedDramaId !== ep.dramaId) {
        return badRequest(c, 'Image generation drama does not match segment drama')
      }
      if (contextEpisodeId && contextEpisodeId !== ep.id) {
        return badRequest(c, 'Image generation targets must belong to the same episode')
      }
      resolvedDramaId = ep.dramaId
      contextEpisodeId = ep.id
      if (configId == null && ep.imageConfigId != null) configId = ep.imageConfigId
    }
    const directTargets = contextEpisodeId && resolvedDramaId && (rawSceneId || rawCharacterId || rawPropId)
      ? withCriticalAssetLibrarySync({
        dramaId: resolvedDramaId,
        write: (tx) => resolveDirectImageTargets({
          dramaId: resolvedDramaId,
          episodeId: contextEpisodeId,
          sceneId: rawSceneId,
          characterId: rawCharacterId,
          propId: rawPropId,
          executor: tx,
        }),
      })
      : resolveDirectImageTargets({
        dramaId: resolvedDramaId,
        episodeId: contextEpisodeId,
        sceneId: rawSceneId,
        characterId: rawCharacterId,
        propId: rawPropId,
      })
    resolvedDramaId = directTargets.dramaId
    requireActiveDramaIfPresent(resolvedDramaId)
    if (directTargets.linkedGlobalTarget && !(contextEpisodeId && resolvedDramaId && (rawSceneId || rawCharacterId || rawPropId))) {
      syncAssetLibraryAfterLegacyWrite({ dramaId: resolvedDramaId || 0 })
    }

    let finalPrompt = String(body.prompt || '').trim()
    let promptSourceEvidence = body.prompt_source_evidence || body.promptSourceEvidence
    if (productionAction === 'storyboard_image') {
      const [imageConfig] = configId != null
        ? db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, configId)).all()
        : [null]
      const promptResult = buildProductionPrompt({
        action: 'storyboard_image',
        dramaId: resolvedDramaId,
        provider: imageConfig?.provider || null,
        input: { storyboardId, frameType: body.frame_type || body.frameType },
        userOverride: body.prompt,
      })
      finalPrompt = promptResult.finalPrompt
      promptSourceEvidence = promptResult.promptSourceEvidence
    }

    const referenceSnapshot = body.reference_snapshot || body.referenceSnapshot
    const explicitReferenceImages = normalizeReferenceImageInput(body.reference_images)
    const resolvedReferences = explicitReferenceImages.length
      ? resolveCurrentAssetReferenceImages({
        referenceImages: explicitReferenceImages,
        referenceSnapshot,
        dramaId: resolvedDramaId,
      })
      : null
    const referenceImages = explicitReferenceImages.length
      ? resolvedReferences?.referenceImages || explicitReferenceImages
      : (storyboardId ? collectStoryboardReferenceImages(storyboardId, finalPrompt) : [])
    const resolvedReferenceSnapshot = resolvedReferences?.referenceSnapshot ?? referenceSnapshot

    logTaskStart('ImageAPI', 'generate', {
      storyboardId,
      sceneId: directTargets.sceneId,
      characterId: directTargets.characterId,
      propId: directTargets.propId,
      dramaId: resolvedDramaId,
      frameType: body.frame_type,
    })
    logTaskPayload('ImageAPI', 'request body', body)
    const id = await generateImage({
      storyboardId,
      dramaId: resolvedDramaId,
      episodeId: contextEpisodeId,
      sceneId: directTargets.sceneId,
      characterId: directTargets.characterId,
      propId: directTargets.propId,
      targetType,
      segmentId,
      imageType: body.image_type,
      prompt: finalPrompt,
      promptSourceEvidence,
      model: body.model,
      size: body.size,
      quality: body.quality,
      referenceImages: referenceImages.length ? referenceImages : undefined,
      referenceSnapshot: resolvedReferenceSnapshot,
      frameType: body.frame_type,
      configId,
    })

    const [record] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, id)).all()
    logTaskSuccess('ImageAPI', 'generate', { generationId: id, provider: record?.provider })
    return created(c, record)
  } catch (err: any) {
    logTaskError('ImageAPI', 'generate', { error: err.message })
    return badRequest(c, err.message)
  }
})

// POST /images/:id/cancel — Stop a running image task
app.post('/:id/cancel', async (c) => {
  const id = Number(c.req.param('id'))
  try {
    const [current] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, id)).all()
    if (!current) return badRequest(c, 'Image generation not found')
    requireActiveImageGenerationScope(current)
    const row = cancelImageGeneration(id)
    return success(c, row)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /images/:id
app.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [row] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id)).all()
  if (row) {
    try {
      requireActiveImageGenerationScope(row)
    } catch (err: any) {
      return badRequest(c, err.message)
    }
  }
  return success(c, row || null)
})

// PATCH /images/:id — Update lightweight history metadata
app.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const [current] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id)).all()
  if (!current) return badRequest(c, 'Image generation not found')
  try {
    requireActiveImageGenerationScope(current)
  } catch (err: any) {
    return badRequest(c, err.message)
  }

  const label = body.label == null ? null : String(body.label).trim().slice(0, 80)
  db.update(schema.imageGenerations)
    .set({ label, updatedAt: now() })
    .where(eq(schema.imageGenerations.id, id))
    .run()
  if (current.dramaId) {
    syncAssetLibraryAfterLegacyWrite({ dramaId: current.dramaId })
  }
  const [row] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id)).all()
  return success(c, row)
})

// POST /images/:id/select — Use a landed historical image as the current version
app.post('/:id/select', async (c) => {
  const id = Number(c.req.param('id'))
  try {
    const [current] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, id)).all()
    if (!current) return badRequest(c, 'Image generation not found')
    requireActiveImageGenerationScope(current)
    if (current.storyboardId) {
      requireStoryboardsInActiveVersion([current.storyboardId])
      requireImageGenerationStoryboardDrama(current)
    }

    const result = applyImageGenerationToTarget(id)
    const [row] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, id)).all()
    return success(c, { ...result, generation: row })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /images — List by storyboard_id or drama_id
app.get('/', async (c) => {
	  const storyboardId = Number(c.req.query('storyboard_id') || 0)
	  const segmentId = Number(c.req.query('segment_id') || 0)
	  const dramaId = Number(c.req.query('drama_id') || 0)
	  const targetType = String(c.req.query('target_type') || c.req.query('targetType') || '').trim()
	  const conditions: SQL[] = []
	  if (storyboardId) {
	    conditions.push(eq(schema.imageGenerations.storyboardId, storyboardId))
	    conditions.push(targetType
	      ? eq(schema.imageGenerations.targetType, targetType)
	      : or(
	          isNull(schema.imageGenerations.targetType),
	          eq(schema.imageGenerations.targetType, 'storyboard_legacy'),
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
        isNull(schema.imageGenerations.dramaId),
        eq(schema.imageGenerations.dramaId, storyboardDramaId),
      )
      if (sameDramaOrLegacy) conditions.push(sameDramaOrLegacy)
    }
	  }
	  if (segmentId) {
	    conditions.push(eq(schema.imageGenerations.segmentId, segmentId))
	    conditions.push(eq(schema.imageGenerations.targetType, targetType || 'segment_storyboard'))
	  } else if (!storyboardId && targetType) {
	    conditions.push(eq(schema.imageGenerations.targetType, targetType))
	  } else if (!storyboardId && !segmentId) {
	    const defaultTargetConditions = [
	      isNull(schema.imageGenerations.targetType),
	      eq(schema.imageGenerations.targetType, 'storyboard_legacy'),
	    ]
	    if (dramaId) {
	      defaultTargetConditions.push(
	        eq(schema.imageGenerations.targetType, 'character'),
	        eq(schema.imageGenerations.targetType, 'scene'),
	        eq(schema.imageGenerations.targetType, 'prop'),
	      )
	    }
	    conditions.push(or(...defaultTargetConditions)!)
	  }
	  if (dramaId) {
    try {
      requireActiveDrama(dramaId)
    } catch (err: any) {
      return badRequest(c, err.message)
    }
    conditions.push(eq(schema.imageGenerations.dramaId, dramaId))
  }

  const rows = conditions.length
    ? db.select().from(schema.imageGenerations).where(and(...conditions)).all()
    : db.select().from(schema.imageGenerations).all()

  return success(c, rows.map(canonicalizeImageGenerationAssetIds))
})

// DELETE /images/:id
app.delete('/:id', async (c) => {
  return badRequest(c, '已生成图片不删除；如需更换，请在图片历史中选择其他版本使用')
})

export default app
