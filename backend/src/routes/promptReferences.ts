import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { badRequest, created, success } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { generateImage } from '../services/image-generation.js'
import {
  applyGenerationToPromptReference,
  createPromptReference,
  findPromptReference,
  listPromptReferences,
  serializePromptReference,
  softDeletePromptReference,
  updatePromptReference,
} from '../services/prompt-references.js'
import { promotePromptReferenceToProductionAsset, type ProductionAssetKind } from '../services/asset-production-objects.js'
import { requireActiveDrama } from '../services/production-guards.js'
import {
  validateReferences,
  type PromptReferenceValidationTarget,
} from '../services/prompt-reference-validation.js'

const app = new Hono()

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizeStoredPath(value: unknown) {
  const raw = compact(value, 1000)
  return raw.startsWith('/') ? raw.slice(1) : raw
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

function referenceImagesFromBody(body: Record<string, any>) {
  return Array.isArray(body.reference_images)
    ? body.reference_images.map((item: unknown) => normalizeStoredPath(item)).filter(Boolean)
    : undefined
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? Math.floor(id) : 0
}

function normalizeValidateTarget(body: Record<string, any>): PromptReferenceValidationTarget {
  const targetType = compact(body.target_type || body.targetType, 80)
  if (targetType === 'storyboard') {
    const storyboardId = positiveId(body.storyboard_id ?? body.storyboardId)
    if (!storyboardId) throw new Error('storyboard_id is required')
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    if (!storyboard || storyboard.deletedAt) throw new Error('Storyboard not found')
    const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
    if (!episode || episode.deletedAt) throw new Error('Episode not found')
    const dramaId = positiveId(body.drama_id ?? body.dramaId)
    if (dramaId && dramaId !== episode.dramaId) throw new Error('Prompt reference target drama mismatch')
    requireActiveDrama(episode.dramaId)
    return { type: 'storyboard', storyboardId }
  }
  if (targetType === 'segment') {
    const segmentId = positiveId(body.segment_id ?? body.segmentId)
    if (!segmentId) throw new Error('segment_id is required')
    const [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
    if (!segment || segment.deletedAt || segment.status === 'outdated') throw new Error('Segment not found')
    const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, segment.episodeId)).all()
    if (!episode || episode.deletedAt) throw new Error('Episode not found')
    const dramaId = positiveId(body.drama_id ?? body.dramaId)
    if (dramaId && dramaId !== episode.dramaId) throw new Error('Prompt reference target drama mismatch')
    requireActiveDrama(episode.dramaId)
    return { type: 'segment', segmentId }
  }
  if (targetType === 'custom_shot_repair') {
    const customRepairShotId = positiveId(body.custom_repair_shot_id ?? body.customRepairShotId)
    if (!customRepairShotId) throw new Error('custom_repair_shot_id is required')
    const [repairShot] = db.select().from(schema.customRepairShots)
      .where(eq(schema.customRepairShots.id, customRepairShotId))
      .all()
    if (!repairShot || repairShot.deletedAt) throw new Error('Custom repair shot not found')
    const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, repairShot.episodeId)).all()
    if (!episode || episode.deletedAt) throw new Error('Episode not found')
    const dramaId = positiveId(body.drama_id ?? body.dramaId)
    if (dramaId && dramaId !== episode.dramaId) throw new Error('Prompt reference target drama mismatch')
    requireActiveDrama(episode.dramaId)
    return { type: 'custom_shot_repair', customRepairShotId }
  }
  throw new Error('target_type must be storyboard, segment, or custom_shot_repair')
}

function serializeReferenceCard(asset: any, matchedNames: Set<string>, sendableUrls: Set<string>) {
  const imageUrl = compact(asset.imageUrl || asset.image_url || asset.localPath || asset.url, 1000)
  const referenced = matchedNames.has(compact(asset.refName || asset.ref_name, 200))
  return {
    kind: asset.kind,
    entity_id: Number(asset.id || asset.entityId || 0),
    ref_name: compact(asset.refName || asset.ref_name, 200),
    label: compact(asset.refName || asset.ref_name, 200),
    image_url: imageUrl,
    is_global: !!asset.isGlobal,
    status: !referenced
      ? 'unreferenced'
      : imageUrl && sendableUrls.has(imageUrl)
        ? 'ready'
        : imageUrl
          ? 'unsent'
          : 'missing',
    status_label: !referenced
      ? '未引用'
      : imageUrl && sendableUrls.has(imageUrl)
        ? '会发送'
        : imageUrl
          ? '未发送'
          : '缺图，仅文本',
  }
}

// POST /prompt-references/validate — validate @ references through the same backend rules used by video generation.
app.post('/validate', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const target = normalizeValidateTarget(body)
    const result = validateReferences(compact(body.prompt, 20000), target, {
      referenceImageUrls: body.reference_image_urls ?? body.referenceImageUrls,
      imageUrl: body.image_url ?? body.imageUrl,
      referenceMode: body.reference_mode ?? body.referenceMode,
    })
    const matchedNames = new Set(result.matchedAssets.map(asset => compact(asset.refName, 200)))
    const sendableUrls = new Set(result.referenceImageUrls)
    const cardAssets = result.allowedAssets?.length ? result.allowedAssets : result.matchedAssets
    return success(c, {
      matched: result.matched,
      unknown: result.unknown,
      ambiguous: result.ambiguous,
      normalized_prompt: result.normalizedPrompt,
      normalizedPrompt: result.normalizedPrompt,
      reference_image_urls: result.referenceImageUrls,
      image_url: result.imageUrl,
      reference_mode: result.referenceMode,
      cards: cardAssets.map(asset => serializeReferenceCard(asset, matchedNames, sendableUrls)),
    })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /prompt-references?drama_id=1&storyboard_id=2
app.get('/', async (c) => {
  try {
    const rows = listPromptReferences({
      dramaId: Number(c.req.query('drama_id') || 0),
      episodeId: Number(c.req.query('episode_id') || 0),
      storyboardId: Number(c.req.query('storyboard_id') || 0),
      segmentId: Number(c.req.query('segment_id') || 0),
      customRepairShotId: Number(c.req.query('custom_repair_shot_id') || c.req.query('customRepairShotId') || 0),
    })
    return success(c, rows.map(serializePromptReference))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /prompt-references — create a one-off prompt reference that does not enter the production asset library.
app.post('/', async (c) => {
  try {
    const body = await c.req.json()
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    if (!dramaId) throw new Error('drama_id is required')
    requireActiveDrama(dramaId)

    const imageGenerationId = Number(body.image_generation_id || body.imageGenId || 0)
    const imageUpdate = imageGenerationId
      ? resolveImageUpdateFromGeneration(imageGenerationId, false, dramaId)
      : {}
    const localPath = normalizeStoredPath(body.local_path || body.localPath || body.path)
    const url = normalizeStoredPath(body.url || localPath)
    const row = createPromptReference({
      dramaId,
      episodeId: body.episode_id ?? body.episodeId,
      storyboardId: body.storyboard_id ?? body.storyboardId,
      segmentId: body.segment_id ?? body.segmentId,
      customRepairShotId: body.custom_repair_shot_id ?? body.customRepairShotId,
      name: body.name,
      description: body.description,
      type: body.type || 'image',
      url: (imageUpdate as any).url ?? url,
      localPath: (imageUpdate as any).localPath ?? (localPath || url),
      imageGenId: (imageUpdate as any).imageGenId ?? null,
    })
    return created(c, serializePromptReference(row))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// PATCH /prompt-references/:id — update metadata or current image.
app.patch('/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const row = findPromptReference(id)
    if (!row) throw new Error('Prompt reference not found')
    let patch = body
    if (body.image_generation_id !== undefined || body.imageGenId !== undefined) {
      const imageUpdate = resolveImageUpdateFromGeneration(Number(body.image_generation_id ?? body.imageGenId), true, row.dramaId)
      patch = { ...body, ...imageUpdate }
    }
    const updated = updatePromptReference(id, patch)
    return success(c, serializePromptReference(updated))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// DELETE /prompt-references/:id — soft-delete the temporary record; files and history stay intact.
app.delete('/:id', async (c) => {
  try {
    softDeletePromptReference(Number(c.req.param('id')))
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /prompt-references/:id/generate-image — generate a current image for a temporary prompt reference.
app.post('/:id/generate-image', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const ref = findPromptReference(id)
    if (!ref) throw new Error('Prompt reference not found')
    requireActiveDrama(ref.dramaId, 'Prompt reference not found')
    const prompt = compact(body.prompt || ref.description || ref.name, 3000)
    if (!prompt) throw new Error('prompt is required')

    const imageGenerationId = await generateImage({
      dramaId: ref.dramaId,
      episodeId: ref.episodeId || undefined,
      imageType: 'prompt_reference',
      frameType: `prompt_reference:${ref.id}`,
      label: compact(ref.name, 80),
      prompt,
      size: body.size,
      quality: body.quality,
      configId: body.config_id != null ? Number(body.config_id) : undefined,
      referenceImages: referenceImagesFromBody(body),
    })
    const updated = updatePromptReference(id, {
      image_generation_id: imageGenerationId,
      url: null,
      local_path: null,
    })
    return success(c, { prompt_reference: serializePromptReference(updated), image_generation_id: imageGenerationId })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /prompt-references/:id/apply-generation — select a completed image generation as current.
app.post('/:id/apply-generation', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const generationId = Number(body.image_generation_id || body.imageGenId || 0)
    if (!generationId) throw new Error('image_generation_id is required')
    const ref = findPromptReference(id)
    if (!ref) throw new Error('Prompt reference not found')
    const updates = resolveImageUpdateFromGeneration(generationId, true, ref.dramaId)
    const updated = applyGenerationToPromptReference(id, updates.imageGenId, updates.localPath || updates.url || '')
    return success(c, { prompt_reference: serializePromptReference(updated), image_url: updates.url })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /prompt-references/:id/save-as-production-asset — explicit promotion to character, scene, or prop.
app.post('/:id/save-as-production-asset', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const kind = compact(body.kind || body.target_kind || body.targetKind, 80) as ProductionAssetKind
    if (!['character', 'scene', 'prop'].includes(kind)) throw new Error('target_kind must be character, scene, or prop')
    const row = promotePromptReferenceToProductionAsset({
      promptReferenceId: id,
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
