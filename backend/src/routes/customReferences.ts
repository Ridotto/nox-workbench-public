import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { badRequest, created, success } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { generateImage } from '../services/image-generation.js'
import { assertUniqueReferenceName } from '../services/asset-reference-names.js'
import { listCanonicalDramaCustomReferences } from '../services/asset-library-read-bridge.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from '../services/asset-visual-invalidation.js'
import { promoteCustomReferenceToProductionAsset, type ProductionAssetKind } from '../services/asset-production-objects.js'
import { getActiveDrama, requireActiveDrama, requireActiveEpisodeForDrama } from '../services/production-guards.js'
import {
  archiveCanonicalCustomReferenceAsset,
  createCanonicalCustomReferenceAsset,
  setCurrentCustomReferenceVersionFromGeneration,
  updateCanonicalCustomReferenceAsset,
} from '../services/canonical-asset-service.js'

const app = new Hono()
const CUSTOM_REFERENCE_CATEGORY = 'custom_reference'
const PROMPT_SCOPE_ERROR = 'Prompt-scoped references must use /prompt-references'

function compact(value: unknown, max = 400) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizeStoredPath(value: unknown) {
  const raw = compact(value, 1000)
  if (!raw) return ''
  return raw.startsWith('/') ? raw.slice(1) : raw
}

function customRepairShotIdFromAsset(row: { storyboardNum?: number | null; storyboard_num?: number | null }) {
  return Number(row.storyboardNum || row.storyboard_num || 0) || 0
}

function isPromptScopedCustomReference(row: { storyboardId?: number | null; segmentId?: number | null; storyboardNum?: number | null }) {
  return !!(Number(row.storyboardId || 0) || Number(row.segmentId || 0) || customRepairShotIdFromAsset(row))
}

function hasPromptScope(input: Record<string, any>) {
  return !!(
    Number(input.storyboard_id ?? input.storyboardId ?? 0)
    || Number(input.segment_id ?? input.segmentId ?? 0)
    || Number(input.custom_repair_shot_id ?? input.customRepairShotId ?? 0)
  )
}

function serializeCustomReference(row: any) {
  return toSnakeCase(row)
}

function serializeCustomReferences(rows: any[]) {
  return rows.map(serializeCustomReference)
}

function findFormalCustomReference(id: number) {
  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, id)).all()
  if (!asset || asset.deletedAt || asset.category !== CUSTOM_REFERENCE_CATEGORY) return null
  if (isPromptScopedCustomReference(asset)) throw new Error(PROMPT_SCOPE_ERROR)
  requireActiveDrama(asset.dramaId || 0, 'Custom reference not found')
  return asset
}

function imagePathFromGeneration(generation: typeof schema.imageGenerations.$inferSelect | undefined) {
  if (!generation) return ''
  return normalizeStoredPath(generation.localPath || generation.imageUrl)
}

function resolveImageUpdateFromGeneration(
  generationId: number,
  requireReady: boolean,
  allowedDramaId?: number | null,
) {
  const [generation] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, generationId))
    .all()
  if (!generation) throw new Error('Image generation not found')
  if (allowedDramaId && generation.dramaId && generation.dramaId !== allowedDramaId) {
    throw new Error('Image generation does not belong to this drama')
  }

  const imagePath = imagePathFromGeneration(generation)
  if (requireReady && (generation.status !== 'completed' || !imagePath)) {
    throw new Error('Image generation is not ready')
  }

  return {
    imageGenId: generation.id,
    url: imagePath || null,
    localPath: imagePath || null,
  }
}

function resolveEpisodeId(dramaId: number, value: unknown) {
  const episodeId = Number(value || 0) || null
  if (episodeId) requireActiveEpisodeForDrama(episodeId, dramaId, 'Custom reference episode does not belong to this drama')
  return episodeId
}

function resolveCustomReferenceName(dramaId: number, value: unknown) {
  const explicitName = compact(value, 120)
  if (explicitName) {
    assertUniqueReferenceName({ dramaId, kind: CUSTOM_REFERENCE_CATEGORY, refName: explicitName })
    return explicitName
  }

  const base = '自定义参考'
  for (let index = 1; index <= 999; index += 1) {
    const candidate = index === 1 ? base : `${base} ${index}`
    try {
      assertUniqueReferenceName({ dramaId, kind: CUSTOM_REFERENCE_CATEGORY, refName: candidate })
      return candidate
    } catch {
      // Try the next default suffix.
    }
  }
  throw new Error('无法生成可用的自定义参考名称，请手动输入名称')
}

function referenceImagesFromBody(body: Record<string, any>) {
  return Array.isArray(body.reference_images)
    ? body.reference_images.map((item: unknown) => normalizeStoredPath(item)).filter(Boolean)
    : undefined
}

function invalidateCustomReferenceVisuals(before: any, after: any, reason: string) {
  const dramaId = Number(before?.dramaId || after?.dramaId || 0)
  if (!dramaId) return
  invalidateCurrentVisualOutputsForDramaAssets({
    dramaId,
    kind: CUSTOM_REFERENCE_CATEGORY,
    assetIds: [Number(after?.id || before?.id || 0)].filter(Boolean),
    refNames: [before?.name, after?.name].map(name => compact(name, 120)).filter(Boolean),
    reason,
  })
}

// GET /custom-references?drama_id=1&episode_id=2
app.get('/', async (c) => {
  try {
    const dramaId = Number(c.req.query('drama_id') || 0)
    const episodeId = Number(c.req.query('episode_id') || 0)
    if (!dramaId) throw new Error('drama_id is required')
    if (!getActiveDrama(dramaId)) throw new Error('Drama not found')
    if (episodeId) requireActiveEpisodeForDrama(episodeId, dramaId)

    const rows = listCanonicalDramaCustomReferences({ dramaId })
      .filter(row => !isPromptScopedCustomReference(row))
      .filter(row => episodeId ? !Number(row.episodeId || 0) || Number(row.episodeId || 0) === episodeId : !Number(row.episodeId || 0))
    return success(c, serializeCustomReferences(rows))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /custom-references — create a formal reusable reference image.
app.post('/', async (c) => {
  try {
    const body = await c.req.json()
    if (hasPromptScope(body)) throw new Error(PROMPT_SCOPE_ERROR)
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    if (!dramaId) throw new Error('drama_id is required')
    requireActiveDrama(dramaId)
    const isGlobal = !!(body.is_global ?? body.isGlobal)
    const episodeId = isGlobal ? null : resolveEpisodeId(dramaId, body.episode_id ?? body.episodeId)

    const imageGenerationId = Number(body.image_generation_id || body.imageGenId || 0)
    const imageUpdate = imageGenerationId
      ? resolveImageUpdateFromGeneration(imageGenerationId, false, dramaId)
      : {}
    const localPath = normalizeStoredPath(body.local_path || body.localPath || body.path)
    const url = normalizeStoredPath(body.url || localPath)
    const row = createCanonicalCustomReferenceAsset({
      dramaId,
      episodeId,
      name: resolveCustomReferenceName(dramaId, body.name),
      description: compact(body.description, 1000),
      type: compact(body.type, 80) || 'image',
      imageUrl: (imageUpdate as any).url ?? url,
      localPath: (imageUpdate as any).localPath ?? (localPath || url),
      imageGenerationId: (imageUpdate as any).imageGenId ?? null,
      isGlobal,
      source: 'manual',
    })
    return created(c, serializeCustomReference(row))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// PATCH /custom-references/:id — update a formal reference image.
app.patch('/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    if (hasPromptScope(body)) throw new Error(PROMPT_SCOPE_ERROR)
    const asset = findFormalCustomReference(id)
    if (!asset) throw new Error('Custom reference not found')
    const imageUpdate = body.image_generation_id !== undefined || body.imageGenId !== undefined
      ? resolveImageUpdateFromGeneration(Number(body.image_generation_id ?? body.imageGenId), true, asset.dramaId)
      : {}
    const hasPathUpdate = body.url !== undefined || body.local_path !== undefined || body.localPath !== undefined || body.path !== undefined
    const localPath = hasPathUpdate ? normalizeStoredPath(body.local_path || body.localPath || body.path || body.url) : undefined
    const hasGlobalUpdate = body.is_global !== undefined || body.isGlobal !== undefined
    const nextIsGlobal = hasGlobalUpdate ? !!(body.is_global ?? body.isGlobal) : undefined
    const hasEpisodeUpdate = body.episode_id !== undefined || body.episodeId !== undefined
    const row = updateCanonicalCustomReferenceAsset({
      assetId: id,
      fields: {
        name: body.name !== undefined ? body.name : undefined,
        description: body.description !== undefined ? body.description : undefined,
        type: body.type !== undefined ? body.type : undefined,
        episodeId: hasEpisodeUpdate || nextIsGlobal === true
          ? nextIsGlobal ? null : resolveEpisodeId(asset.dramaId || 0, body.episode_id ?? body.episodeId)
          : undefined,
        isGlobal: nextIsGlobal,
        ...(hasPathUpdate ? {
          localPath: localPath || null,
          imageUrl: normalizeStoredPath(body.url || localPath) || null,
        } : {}),
        ...(imageUpdate as any).imageGenId ? {
          imageGenerationId: (imageUpdate as any).imageGenId,
          imageUrl: (imageUpdate as any).url,
          localPath: (imageUpdate as any).localPath,
        } : {},
        source: 'manual_update',
      },
    })
    const visualChanged = ['name', 'description', 'url', 'local_path', 'localPath', 'path', 'image_gen_id', 'image_generation_id', 'imageGenId']
      .some(key => body[key] !== undefined)
    if (visualChanged) {
      invalidateCustomReferenceVisuals(asset, row, `Custom reference ${row.id} edited; downstream outputs invalidated`)
    }
    return success(c, serializeCustomReference(row))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// DELETE /custom-references/:id — archive a formal reference image without deleting files.
app.delete('/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const asset = findFormalCustomReference(id)
    if (!asset) throw new Error('Custom reference not found')
    const row = archiveCanonicalCustomReferenceAsset(id)
    invalidateCustomReferenceVisuals(asset, row, `Custom reference ${row.id} removed; downstream outputs invalidated`)
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /custom-references/:id/generate-image — generate a new image for a formal reference.
app.post('/:id/generate-image', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    if (hasPromptScope(body)) throw new Error(PROMPT_SCOPE_ERROR)
    const asset = findFormalCustomReference(id)
    if (!asset) throw new Error('Custom reference not found')
    const prompt = compact(body.prompt || asset.description || asset.name, 3000)
    if (!prompt) throw new Error('prompt is required')

    const imageGenerationId = await generateImage({
      dramaId: asset.dramaId || undefined,
      episodeId: asset.episodeId || undefined,
      targetType: CUSTOM_REFERENCE_CATEGORY,
      imageType: CUSTOM_REFERENCE_CATEGORY,
      frameType: `${CUSTOM_REFERENCE_CATEGORY}_asset:${asset.id}`,
      label: compact(asset.name, 80),
      prompt,
      size: body.size,
      quality: body.quality,
      configId: body.config_id != null ? Number(body.config_id) : undefined,
      referenceImages: referenceImagesFromBody(body),
    })
    const row = updateCanonicalCustomReferenceAsset({
      assetId: id,
      fields: {
        imageGenerationId,
        imageUrl: null,
        localPath: null,
        source: 'image_generation',
      },
    })
    invalidateCustomReferenceVisuals(asset, row, `Custom reference ${row.id} image generation started; downstream outputs invalidated`)
    return success(c, { custom_reference: serializeCustomReference(row), image_generation_id: imageGenerationId })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /custom-references/:id/apply-generation — select a completed image generation as current.
app.post('/:id/apply-generation', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    if (hasPromptScope(body)) throw new Error(PROMPT_SCOPE_ERROR)
    const generationId = Number(body.image_generation_id || body.imageGenId || 0)
    if (!generationId) throw new Error('image_generation_id is required')
    const asset = findFormalCustomReference(id)
    if (!asset) throw new Error('Custom reference not found')
    const updates = resolveImageUpdateFromGeneration(generationId, true, asset.dramaId)
    const result = setCurrentCustomReferenceVersionFromGeneration({
      assetId: id,
      generationId,
      imagePath: updates.localPath || updates.url || '',
      prompt: asset.description,
    })
    const [row] = db.select().from(schema.assets).where(eq(schema.assets.id, result.assetId)).all()
    invalidateCustomReferenceVisuals(asset, row, `Custom reference ${row.id} image version changed; downstream outputs invalidated`)
    return success(c, { custom_reference: serializeCustomReference(row), image_url: updates.url })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /custom-references/:id/save-as-production-asset — explicitly promote a formal reference to character, scene, or prop.
app.post('/:id/save-as-production-asset', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const kind = compact(body.kind || body.target_kind || body.targetKind, 80) as ProductionAssetKind
    if (!['character', 'scene', 'prop'].includes(kind)) throw new Error('target_kind must be character, scene, or prop')
    const asset = findFormalCustomReference(id)
    if (!asset) throw new Error('Custom reference not found')
    const row = promoteCustomReferenceToProductionAsset({
      assetId: id,
      kind,
      name: body.name,
      episodeId: body.episode_id ?? body.episodeId,
      isGlobal: body.is_global ?? body.isGlobal,
    })
    return created(c, toSnakeCase(row))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

export default app
