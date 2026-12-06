import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { badRequest, created, now, success } from '../utils/response.js'
import { generateImage } from '../services/image-generation.js'
import { toSnakeCase, toSnakeCaseArray } from '../utils/transform.js'
import { buildProductionPrompt } from '../services/production-prompt-actions.js'
import { logTaskError, logTaskSuccess } from '../utils/task-logger.js'
import {
  canonicalizeLegacyAssetId,
  episodeAllowsCanonicalAssetId,
  listCanonicalDramaAssets,
  listCanonicalEpisodeAssets,
  listCanonicalStoryboardProps,
} from '../services/asset-library-read-bridge.js'
import { requireStoryboardsInUnlockedVersion } from '../services/storyboard-versions.js'
import { invalidateStoryboardOutputs } from '../services/pipeline-governance.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from '../services/asset-visual-invalidation.js'
import {
  buildCustomDraftReferenceName,
  isLegacyCustomPlaceholderReferenceName,
  isReferenceNameConflictError,
  wantsAutoDraftReferenceName,
} from '../services/asset-draft-names.js'
import { getActiveDrama, requireActiveDrama, requireActiveEpisode, requireActiveEpisodeForDrama } from '../services/production-guards.js'
import {
  archiveCanonicalPropAsset,
  createCanonicalPropAsset,
  setCanonicalEpisodeProps,
  setCanonicalStoryboardProps,
  unlinkCanonicalPropFromEpisode,
  updateCanonicalPropAsset,
} from '../services/canonical-asset-service.js'

const app = new Hono()
const BATCH_IMAGE_START_DELAY_MS = 1000

function uniqueIds(values: number[]) {
  return [...new Set(values.filter(Boolean))]
}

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
  rows: T[],
) {
  return rows.map((row) => {
    const [link] = db.select().from(schema.assetLegacyLinks)
      .where(and(
        eq(schema.assetLegacyLinks.legacyKind, 'prop'),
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

function changed(updates: Record<string, any>, target: Record<string, any>, key: string) {
  return key in updates && updates[key] !== target[key]
}

function createPropWithDraftName(options: {
  episodeNumber?: number | null
  create: (name: string) => ReturnType<typeof createCanonicalPropAsset>
}) {
  let lastError: unknown
  for (let index = 1; index <= 999; index += 1) {
    const candidate = buildCustomDraftReferenceName('道具', options.episodeNumber, index)
    try {
      return options.create(candidate)
    } catch (error) {
      if (!isReferenceNameConflictError(error)) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('无法生成可用的自定义道具名称，请手动输入名称')
}

app.get('/', async (c) => {
  const dramaId = Number(c.req.query('drama_id') || 0)
  if (dramaId && !getActiveDrama(dramaId)) return badRequest(c, 'Drama not found')
  const rows = dramaId
    ? listCanonicalDramaAssets({ dramaId, kind: 'prop' })
    : db.select().from(schema.props).where(and(
      isNull(schema.props.deletedAt),
    )).all()
  return success(c, toSnakeCaseArray(rows))
})

app.post('/', async (c) => {
  const body = await c.req.json()
  if (!(body.drama_id || body.dramaId)) return badRequest(c, 'drama_id is required')
  try {
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const episodeId = Number(body.episode_id || body.episodeId || 0)
    const requestedName = String(body.name || '').trim()
    const explicitCustom = body.is_custom !== undefined || body.isCustom !== undefined
    const isCustom = !!(body.is_custom ?? body.isCustom ?? true)
    const useDraftName = wantsAutoDraftReferenceName(body)
      || (explicitCustom && isCustom && isLegacyCustomPlaceholderReferenceName(requestedName))
    if (!requestedName && !useDraftName) return badRequest(c, 'name is required')
    requireActiveDrama(dramaId)
    let episode: typeof schema.episodes.$inferSelect | null = null
    if (episodeId) {
      episode = requireActiveEpisodeForDrama(episodeId, dramaId, 'Prop episode does not belong to this drama')
    }
    const create = (name: string) => createCanonicalPropAsset({
      dramaId,
      episodeId,
      name,
      type: body.type || '',
      description: body.description || '',
      prompt: body.prompt || name,
      imageUrl: body.image_url ?? body.imageUrl ?? null,
      localPath: body.local_path ?? body.localPath ?? null,
      isGlobal: !!(body.is_global ?? body.isGlobal),
      isCustom,
      source: 'manual',
    })
    const row = useDraftName
      ? createPropWithDraftName({ episodeNumber: episode?.episodeNumber, create })
      : create(requestedName)
    return created(c, toSnakeCase(row))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  try {
    const [current] = db.select().from(schema.props).where(eq(schema.props.id, id)).all()
    if (!current || current.deletedAt) return badRequest(c, 'Prop not found')
    const propId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'prop', assetId: id })
    const [target] = propId === id
      ? [current]
      : db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
    if (!target || target.deletedAt) return badRequest(c, 'Prop not found')
    requireActiveDrama(target.dramaId, 'Prop not found')
    const updates: Record<string, any> = { updatedAt: now() }
    if (body.name !== undefined) updates.name = body.name
    if (body.type !== undefined) updates.type = body.type
    if (body.description !== undefined) updates.description = body.description
    if (body.prompt !== undefined) updates.prompt = body.prompt
    if (body.image_url !== undefined) updates.imageUrl = body.image_url
    if (body.imageUrl !== undefined) updates.imageUrl = body.imageUrl
    if (body.local_path !== undefined) updates.localPath = body.local_path
    if (body.localPath !== undefined) updates.localPath = body.localPath
    if (body.is_global !== undefined) updates.isGlobal = !!body.is_global
    if (body.isGlobal !== undefined) updates.isGlobal = !!body.isGlobal
    if (body.is_custom !== undefined) updates.isCustom = !!body.is_custom
    if (body.isCustom !== undefined) updates.isCustom = !!body.isCustom
    const visualChanged = ['name', 'type', 'description', 'prompt', 'imageUrl', 'localPath']
      .some(key => changed(updates, target as any, key))
    updateCanonicalPropAsset({
      propId,
      fields: {
        name: updates.name,
        type: updates.type,
        description: updates.description,
        prompt: updates.prompt,
        imageUrl: updates.imageUrl,
        localPath: updates.localPath,
        isGlobal: updates.isGlobal,
        isCustom: updates.isCustom,
        source: 'manual_update',
      },
    })
    if (visualChanged) {
      invalidateCurrentVisualOutputsForDramaAssets({
        dramaId: target.dramaId,
        kind: 'prop',
        assetIds: [propId],
        reason: `Prop ${propId} visual reference edited; downstream outputs invalidated`,
      })
    }
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// DELETE /props/:id/episodes/:episodeId — unlink from one episode without deleting the canonical prop.
app.delete('/:id/episodes/:episodeId', async (c) => {
  const id = Number(c.req.param('id'))
  const episodeId = Number(c.req.param('episodeId'))
  const [current] = db.select().from(schema.props).where(eq(schema.props.id, id)).all()
  if (!current || current.deletedAt) return badRequest(c, 'Prop not found')
  const propId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'prop', assetId: id })
  const [target] = propId === id
    ? [current]
    : db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  if (!target || target.deletedAt) return badRequest(c, 'Prop not found')

  try {
    requireActiveDrama(target.dramaId, 'Prop not found')
    requireActiveEpisodeForDrama(episodeId, target.dramaId, 'Prop episode does not belong to this drama')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (!episodeAllowsCanonicalAssetId({ episodeId, kind: 'prop', assetId: propId })) {
    return badRequest(c, 'Prop does not belong to this episode')
  }

  try {
    const result = unlinkCanonicalPropFromEpisode({ propId, episodeId })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [current] = db.select().from(schema.props).where(eq(schema.props.id, id)).all()
  if (!current || current.deletedAt) return badRequest(c, 'Prop not found')
  const propId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'prop', assetId: id })
  const [target] = propId === id
    ? [current]
    : db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  if (!target || target.deletedAt) return badRequest(c, 'Prop not found')
  if (!getActiveDrama(target.dramaId)) return badRequest(c, 'Prop not found')
  invalidateCurrentVisualOutputsForDramaAssets({
    dramaId: target.dramaId,
    kind: 'prop',
    assetIds: [propId],
    reason: `Prop ${propId} removed; downstream outputs invalidated`,
  })
  try {
    archiveCanonicalPropAsset(propId)
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.post('/:id/generate-image', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  if (!body.episode_id) return badRequest(c, 'episode_id is required')
  const [requestedProp] = db.select().from(schema.props).where(eq(schema.props.id, id)).all()
  if (!requestedProp || requestedProp.deletedAt) return badRequest(c, 'Prop not found')
  const propId = canonicalizeLegacyAssetId({ dramaId: requestedProp.dramaId, kind: 'prop', assetId: id })
  const [prop] = propId === id
    ? [requestedProp]
    : db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  if (!prop || prop.deletedAt) return badRequest(c, 'Prop not found')
  let episode: typeof schema.episodes.$inferSelect
  try {
    requireActiveDrama(prop.dramaId, 'Prop not found')
    episode = requireActiveEpisodeForDrama(Number(body.episode_id), prop.dramaId, 'Prop does not belong to this episode drama')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (!episodeAllowsCanonicalAssetId({ episodeId: episode.id, kind: 'prop', assetId: propId })) {
    return badRequest(c, 'Prop does not belong to this episode')
  }
  const resolvedConfigId = body.config_id != null ? Number(body.config_id) : episode.imageConfigId
  const [imageConfig] = resolvedConfigId != null
    ? db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, resolvedConfigId)).all()
    : [null]
  const promptResult = buildProductionPrompt({
    action: 'prop_image',
    dramaId: prop.dramaId,
    provider: imageConfig?.provider || null,
    input: { prop },
    userOverride: body.prompt,
  })
	  const imageGenerationId = await generateImage({
	    propId,
	    targetType: 'prop',
	    dramaId: prop.dramaId,
    episodeId: episode.id,
    prompt: promptResult.finalPrompt,
    promptSourceEvidence: promptResult.promptSourceEvidence,
    size: body.size,
    quality: body.quality,
    configId: resolvedConfigId ?? undefined,
  })
  return success(c, { image_generation_id: imageGenerationId })
})

app.post('/batch-generate-images', async (c) => {
  const body = await c.req.json()
  const ids: number[] = Array.isArray(body.prop_ids)
    ? body.prop_ids.map((item: any) => Number(item)).filter(Boolean)
    : []
  if (!body.episode_id) return badRequest(c, 'episode_id is required')
  let episode: typeof schema.episodes.$inferSelect
  try {
    episode = requireActiveEpisode(Number(body.episode_id))
    requireActiveDrama(episode.dramaId, 'Episode not found')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  const resolvedConfigId = body.config_id != null ? Number(body.config_id) : episode.imageConfigId
  const [imageConfig] = resolvedConfigId != null
    ? db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, resolvedConfigId)).all()
    : [null]
  const results: number[] = []
  const skipped: Array<{ id: number; reason: string }> = []
  const seenPropIds = new Set<number>()

  for (const propId of ids) {
    const [requestedProp] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
    if (!requestedProp || requestedProp.deletedAt) {
      skipped.push({ id: propId, reason: 'not_found' })
      continue
    }
    const canonicalPropId = canonicalizeLegacyAssetId({ dramaId: requestedProp.dramaId, kind: 'prop', assetId: propId })
    if (seenPropIds.has(canonicalPropId)) continue
    seenPropIds.add(canonicalPropId)
    const [prop] = canonicalPropId === propId
      ? [requestedProp]
      : db.select().from(schema.props).where(eq(schema.props.id, canonicalPropId)).all()
    if (!prop || prop.deletedAt) {
      skipped.push({ id: propId, reason: 'not_found' })
      continue
    }
    if (prop.dramaId !== episode.dramaId) {
      skipped.push({ id: propId, reason: 'wrong_drama' })
      continue
    }
    if (!episodeAllowsCanonicalAssetId({ episodeId: episode.id, kind: 'prop', assetId: canonicalPropId })) {
      skipped.push({ id: propId, reason: 'not_in_episode' })
      continue
    }
    const promptResult = buildProductionPrompt({
      action: 'prop_image',
      dramaId: prop.dramaId,
      provider: imageConfig?.provider || null,
      input: { prop },
      userOverride: body.prompt,
    })
    try {
	      const genId = await generateImage({
	        propId: canonicalPropId,
	        targetType: 'prop',
	        dramaId: prop.dramaId,
        episodeId: episode.id,
        prompt: promptResult.finalPrompt,
        promptSourceEvidence: promptResult.promptSourceEvidence,
        size: body.size,
        quality: body.quality,
        configId: resolvedConfigId ?? undefined,
        startDelayMs: results.length * BATCH_IMAGE_START_DELAY_MS,
      })
      results.push(genId)
    } catch (err: any) {
      logTaskError('PropImage', 'batch-generate-item', { propId, error: err.message })
    }
  }

  logTaskSuccess('PropImage', 'batch-generate', { episodeId: episode.id, requested: ids.length, started: results.length })
  return success(c, { count: results.length, ids: results, skipped })
})

app.get('/episodes/:episodeId', async (c) => {
  const episodeId = Number(c.req.param('episodeId'))
  try {
    const episode = requireActiveEpisode(episodeId)
    requireActiveDrama(episode.dramaId, 'Episode not found')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  const rows = attachEpisodePendingConflicts(
    episodeId,
    listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }),
  )
  return success(c, toSnakeCaseArray(rows))
})

app.patch('/episodes/:episodeId', async (c) => {
  const episodeId = Number(c.req.param('episodeId'))
  const body = await c.req.json()
  let episode: typeof schema.episodes.$inferSelect
  try {
    episode = requireActiveEpisode(episodeId)
    requireActiveDrama(episode.dramaId, 'Episode not found')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  const propIds = uniqueIds((body.prop_ids || []).map((item: any) => Number(item)))
  const canonicalPropIds = uniqueIds(propIds.map(propId => canonicalizeLegacyAssetId({
    dramaId: episode.dramaId,
    kind: 'prop',
    assetId: propId,
  })))
  try {
    setCanonicalEpisodeProps({ episodeId, propIds: canonicalPropIds })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  const rows = attachEpisodePendingConflicts(
    episodeId,
    listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }),
  )
  return success(c, toSnakeCaseArray(rows))
})

app.get('/storyboards/:storyboardId', async (c) => {
  const storyboardId = Number(c.req.param('storyboardId'))
  const rows = listCanonicalStoryboardProps(storyboardId)
  return success(c, toSnakeCaseArray(rows))
})

app.patch('/storyboards/:storyboardId', async (c) => {
  const storyboardId = Number(c.req.param('storyboardId'))
  const body = await c.req.json()
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) return badRequest(c, 'Storyboard not found')
  try {
    requireStoryboardsInUnlockedVersion([storyboardId])
  } catch (error: any) {
    return badRequest(c, error?.message || '当前镜头拆解版本不能编辑')
  }
  const propIds = uniqueIds((body.prop_ids || []).map((item: any) => Number(item)))
  const invalidIds = propIds.filter(id => !episodeAllowsCanonicalAssetId({
    episodeId: storyboard.episodeId,
    kind: 'prop',
    assetId: id,
  }))
  if (invalidIds.length) return badRequest(c, `invalid prop_ids: ${invalidIds.join(',')}`)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
  const canonicalPropIds = uniqueIds(propIds.map(propId => canonicalizeLegacyAssetId({
    dramaId: episode?.dramaId || 0,
    kind: 'prop',
    assetId: propId,
  })))
  const existingPropIds = uniqueIds(db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, storyboardId))
    .all()
    .map(link => canonicalizeLegacyAssetId({
      dramaId: episode?.dramaId || 0,
      kind: 'prop',
      assetId: link.propId,
    })))
  const sortedExisting = [...existingPropIds].sort((a, b) => a - b)
  const sortedNext = [...canonicalPropIds].sort((a, b) => a - b)
  const bindingsChanged = sortedExisting.length !== sortedNext.length
    || sortedExisting.some((id, index) => id !== sortedNext[index])

  try {
    setCanonicalStoryboardProps({
      storyboardId,
      propIds: canonicalPropIds,
      source: 'manual_storyboard_props',
    })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (bindingsChanged) {
    invalidateStoryboardOutputs(storyboardId, {
      resetFrames: true,
      resetVideos: true,
      reason: `Storyboard ${storyboardId} prop bindings updated; downstream outputs invalidated`,
    })
  }
  const rows = listCanonicalStoryboardProps(storyboardId)
  return success(c, toSnakeCaseArray(rows))
})

export default app
