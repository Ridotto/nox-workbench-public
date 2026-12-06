import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, created, badRequest, now } from '../utils/response.js'
import { generateImage } from '../services/image-generation.js'
import { logTaskError, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { buildProductionPrompt } from '../services/production-prompt-actions.js'
import { getSceneReferenceName } from '../services/asset-reference-names.js'
import { canonicalizeLegacyAssetId, episodeAllowsCanonicalAssetId, listCanonicalDramaAssets } from '../services/asset-library-read-bridge.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from '../services/asset-visual-invalidation.js'
import { acceptAssetLibraryAliasForLegacyAsset } from '../services/asset-library-admin.js'
import {
  buildCustomDraftReferenceName,
  isLegacyCustomPlaceholderReferenceName,
  isReferenceNameConflictError,
  isSystemGeneratedAssetReferenceName,
  wantsAutoDraftReferenceName,
} from '../services/asset-draft-names.js'
import { getActiveDrama, requireActiveDrama, requireActiveEpisode, requireActiveEpisodeForDrama } from '../services/production-guards.js'
import {
  archiveCanonicalSceneAsset,
  createCanonicalSceneAsset,
  unlinkCanonicalSceneFromEpisode,
  updateCanonicalSceneAsset,
} from '../services/canonical-asset-service.js'

const app = new Hono()
const BATCH_IMAGE_START_DELAY_MS = 1000

function changed(updates: Record<string, any>, target: Record<string, any>, key: string) {
  return key in updates && updates[key] !== target[key]
}

function createSceneWithDraftName(options: {
  episodeNumber?: number | null
  create: (location: string) => ReturnType<typeof createCanonicalSceneAsset>
}) {
  let lastError: unknown
  for (let index = 1; index <= 999; index += 1) {
    const candidate = buildCustomDraftReferenceName('场景', options.episodeNumber, index)
    try {
      return options.create(candidate)
    } catch (error) {
      if (!isReferenceNameConflictError(error)) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('无法生成可用的自定义场景名称，请手动输入名称')
}

function sceneForProductionPrompt(scene: typeof schema.scenes.$inferSelect) {
  const canonicalScene = listCanonicalDramaAssets({ dramaId: scene.dramaId, kind: 'scene' })
    .find(item => Number(item.id) === Number(scene.id)) as ({ description?: string | null } | undefined)
  const canonicalDescription = String(canonicalScene?.description || '').trim()
  return {
    ...scene,
    description: canonicalDescription || scene.prompt || scene.location,
    prompt: scene.prompt || canonicalDescription || scene.location,
  }
}

// GET /scenes?drama_id=1
app.get('/', async (c) => {
  const dramaId = Number(c.req.query('drama_id') || 0)
  if (dramaId && !getActiveDrama(dramaId)) return badRequest(c, 'Drama not found')
  const rows = dramaId
    ? listCanonicalDramaAssets({ dramaId, kind: 'scene' })
    : db.select().from(schema.scenes).where(and(
      isNull(schema.scenes.deletedAt),
    )).all()
  return success(c, rows)
})

// POST /scenes
app.post('/', async (c) => {
  const body = await c.req.json()
  try {
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const episodeId = Number(body.episode_id || body.episodeId || 0)
    const requestedLocation = String(body.location || '').trim()
    const explicitCustom = body.is_custom !== undefined || body.isCustom !== undefined
    const isCustom = !!(body.is_custom ?? body.isCustom ?? true)
    const useDraftName = wantsAutoDraftReferenceName(body)
      || (explicitCustom && isCustom && isLegacyCustomPlaceholderReferenceName(requestedLocation))
    if (!dramaId) return badRequest(c, 'drama_id is required')
    if (!requestedLocation && !useDraftName) return badRequest(c, 'location is required')
    requireActiveDrama(dramaId)
    let episode: typeof schema.episodes.$inferSelect | null = null
    if (episodeId) {
      episode = requireActiveEpisodeForDrama(episodeId, dramaId, 'Scene episode does not belong to this drama')
    }
    const create = (location: string) => createCanonicalSceneAsset({
      dramaId,
      episodeId,
      location,
      time: body.time || '',
      description: body.description,
      prompt: body.prompt || location,
      imageUrl: body.image_url ?? body.imageUrl ?? null,
      localPath: body.local_path ?? body.localPath ?? null,
      isGlobal: !!(body.is_global ?? body.isGlobal),
      isCustom,
    })
    const result = useDraftName
      ? createSceneWithDraftName({ episodeNumber: episode?.episodeNumber, create })
      : create(requestedLocation)
    return created(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// PUT /scenes/:id
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  try {
    const [current] = db.select().from(schema.scenes).where(eq(schema.scenes.id, id)).all()
    if (!current) return badRequest(c, 'Scene not found')
    const sceneId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'scene', assetId: id })
    const [target] = sceneId === id
      ? [current]
      : db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
    if (!target || target.deletedAt) return badRequest(c, 'Scene not found')
    requireActiveDrama(target.dramaId, 'Scene not found')
    const updates: Record<string, any> = { updatedAt: now() }
    if (body.location !== undefined) updates.location = body.location
    if (body.time !== undefined) updates.time = body.time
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
    const previousRefName = getSceneReferenceName(target)
    const nextRefName = getSceneReferenceName({
      location: 'location' in updates ? updates.location : target.location,
      time: 'time' in updates ? updates.time : target.time,
    })
    const renamed = !!previousRefName && !!nextRefName && previousRefName !== nextRefName
    const visualChanged = ['location', 'time', 'prompt', 'imageUrl', 'localPath']
      .some(key => changed(updates, target as any, key))
      || ('description' in updates && updates.description !== (target as any).description && updates.description !== target.prompt)
    updateCanonicalSceneAsset({
      sceneId,
      fields: {
        location: updates.location,
        time: updates.time,
        description: updates.description,
        prompt: updates.prompt,
        imageUrl: updates.imageUrl,
        localPath: updates.localPath,
        isGlobal: updates.isGlobal,
        isCustom: updates.isCustom,
        source: 'manual_update',
      },
    })
    if (renamed && !isSystemGeneratedAssetReferenceName(previousRefName)) {
      acceptAssetLibraryAliasForLegacyAsset({
        dramaId: target.dramaId,
        kind: 'scene',
        legacyId: sceneId,
        aliasName: previousRefName,
        source: 'manual_rename',
      })
    }
    if (visualChanged) {
      invalidateCurrentVisualOutputsForDramaAssets({
        dramaId: target.dramaId,
        kind: 'scene',
        assetIds: [sceneId],
        reason: `Scene ${sceneId} visual reference edited; downstream outputs invalidated`,
      })
    }
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /scenes/:id/generate-image
app.post('/:id/generate-image', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const [requestedScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, id)).all()
  if (!requestedScene || requestedScene.deletedAt) return badRequest(c, 'Scene not found')
  const sceneId = canonicalizeLegacyAssetId({ dramaId: requestedScene.dramaId, kind: 'scene', assetId: id })
  const [scene] = sceneId === id
    ? [requestedScene]
    : db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  if (!scene || scene.deletedAt) return badRequest(c, 'Scene not found')
  if (!body.episode_id) return badRequest(c, 'episode_id is required')
  let ep: typeof schema.episodes.$inferSelect
  try {
    requireActiveDrama(scene.dramaId, 'Scene not found')
    ep = requireActiveEpisodeForDrama(Number(body.episode_id), scene.dramaId, 'Scene does not belong to this episode drama')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (!episodeAllowsCanonicalAssetId({ episodeId: ep.id, kind: 'scene', assetId: sceneId })) {
    return badRequest(c, 'Scene does not belong to this episode')
  }
  const resolvedConfigId = body.config_id != null ? Number(body.config_id) : ep.imageConfigId
  const [imageConfig] = resolvedConfigId != null
    ? db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, resolvedConfigId)).all()
    : [null]
  const promptResult = buildProductionPrompt({
    action: 'scene_image',
    dramaId: scene.dramaId,
    provider: imageConfig?.provider || null,
    input: { scene: sceneForProductionPrompt(scene) },
    userOverride: body.prompt,
  })
  try {
    logTaskStart('SceneImage', 'generate', { sceneId, requestedSceneId: id, episodeId: ep.id, dramaId: scene.dramaId, location: scene.location })
    db.update(schema.scenes).set({ status: 'processing', updatedAt: now() }).where(eq(schema.scenes.id, sceneId)).run()
    const genId = await generateImage({
	      sceneId,
	      targetType: 'scene',
	      dramaId: scene.dramaId,
      episodeId: ep.id,
      prompt: promptResult.finalPrompt,
      promptSourceEvidence: promptResult.promptSourceEvidence,
      size: body.size,
      quality: body.quality,
      configId: resolvedConfigId ?? undefined,
    })
    logTaskSuccess('SceneImage', 'generate', { sceneId, requestedSceneId: id, generationId: genId })
    return success(c, { image_generation_id: genId })
  } catch (err: any) {
    logTaskError('SceneImage', 'generate', { sceneId, requestedSceneId: id, error: err.message })
    db.update(schema.scenes).set({ status: 'failed', updatedAt: now() }).where(eq(schema.scenes.id, sceneId)).run()
    return badRequest(c, err.message)
  }
})

// POST /scenes/batch-generate-images
app.post('/batch-generate-images', async (c) => {
  const body = await c.req.json()
  const ids: number[] = Array.isArray(body.scene_ids)
    ? body.scene_ids.map((item: any) => Number(item)).filter(Boolean)
    : []
  if (!body.episode_id) return badRequest(c, 'episode_id is required')
  let ep: typeof schema.episodes.$inferSelect
  try {
    ep = requireActiveEpisode(Number(body.episode_id))
    requireActiveDrama(ep.dramaId, 'Episode not found')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  const resolvedConfigId = body.config_id != null ? Number(body.config_id) : ep.imageConfigId
  const [imageConfig] = resolvedConfigId != null
    ? db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, resolvedConfigId)).all()
    : [null]
  const results: number[] = []
  const skipped: Array<{ id: number; reason: string }> = []
  const seenSceneIds = new Set<number>()

  for (const sceneId of ids) {
    const [requestedScene] = db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
    if (!requestedScene || requestedScene.deletedAt) {
      skipped.push({ id: sceneId, reason: 'not_found' })
      continue
    }
    const canonicalSceneId = canonicalizeLegacyAssetId({ dramaId: requestedScene.dramaId, kind: 'scene', assetId: sceneId })
    if (seenSceneIds.has(canonicalSceneId)) continue
    seenSceneIds.add(canonicalSceneId)
    const [scene] = canonicalSceneId === sceneId
      ? [requestedScene]
      : db.select().from(schema.scenes).where(eq(schema.scenes.id, canonicalSceneId)).all()
    if (!scene || scene.deletedAt) {
      skipped.push({ id: sceneId, reason: 'not_found' })
      continue
    }
    if (scene.dramaId !== ep.dramaId) {
      skipped.push({ id: sceneId, reason: 'wrong_drama' })
      continue
    }
    if (!episodeAllowsCanonicalAssetId({ episodeId: ep.id, kind: 'scene', assetId: canonicalSceneId })) {
      skipped.push({ id: sceneId, reason: 'not_in_episode' })
      continue
    }
    const promptResult = buildProductionPrompt({
      action: 'scene_image',
      dramaId: scene.dramaId,
      provider: imageConfig?.provider || null,
      input: { scene: sceneForProductionPrompt(scene) },
      userOverride: body.prompt,
    })
    try {
      db.update(schema.scenes).set({ status: 'processing', updatedAt: now() }).where(eq(schema.scenes.id, canonicalSceneId)).run()
      const genId = await generateImage({
	        sceneId: canonicalSceneId,
	        targetType: 'scene',
	        dramaId: scene.dramaId,
        episodeId: ep.id,
        prompt: promptResult.finalPrompt,
        promptSourceEvidence: promptResult.promptSourceEvidence,
        size: body.size,
        quality: body.quality,
        configId: resolvedConfigId ?? undefined,
        startDelayMs: results.length * BATCH_IMAGE_START_DELAY_MS,
      })
      results.push(genId)
    } catch (err: any) {
      logTaskError('SceneImage', 'batch-generate-item', { sceneId, error: err.message })
      db.update(schema.scenes).set({ status: 'failed', updatedAt: now() }).where(eq(schema.scenes.id, canonicalSceneId)).run()
    }
  }

  logTaskSuccess('SceneImage', 'batch-generate', { episodeId: ep.id, requested: ids.length, started: results.length })
  return success(c, { count: results.length, ids: results, skipped })
})

// DELETE /scenes/:id/episodes/:episodeId — unlink from one episode without deleting the canonical scene.
app.delete('/:id/episodes/:episodeId', async (c) => {
  const id = Number(c.req.param('id'))
  const episodeId = Number(c.req.param('episodeId'))
  const [current] = db.select().from(schema.scenes).where(eq(schema.scenes.id, id)).all()
  if (!current || current.deletedAt) return badRequest(c, 'Scene not found')
  const sceneId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'scene', assetId: id })
  const [target] = sceneId === id
    ? [current]
    : db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  if (!target || target.deletedAt) return badRequest(c, 'Scene not found')

  try {
    requireActiveDrama(target.dramaId, 'Scene not found')
    requireActiveEpisodeForDrama(episodeId, target.dramaId, 'Scene episode does not belong to this drama')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (!episodeAllowsCanonicalAssetId({ episodeId, kind: 'scene', assetId: sceneId })) {
    return badRequest(c, 'Scene does not belong to this episode')
  }

  try {
    const result = unlinkCanonicalSceneFromEpisode({ sceneId, episodeId })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// DELETE /scenes/:id
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [current] = db.select().from(schema.scenes).where(eq(schema.scenes.id, id)).all()
  if (!current || current.deletedAt) return badRequest(c, 'Scene not found')
  const sceneId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'scene', assetId: id })
  const [target] = sceneId === id
    ? [current]
    : db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()
  if (!target || target.deletedAt) return badRequest(c, 'Scene not found')
  if (!getActiveDrama(target.dramaId)) return badRequest(c, 'Scene not found')
  invalidateCurrentVisualOutputsForDramaAssets({
    dramaId: target.dramaId,
    kind: 'scene',
    assetIds: [sceneId],
    reason: `Scene ${sceneId} removed; downstream outputs invalidated`,
  })
  try {
    archiveCanonicalSceneAsset(sceneId)
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

export default app
