import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { buildStoryboardReferenceAssetsByPrompt, listReferenceEntriesForStoryboard } from './asset-reference-names.js'
import { listCanonicalDramaAssets } from './asset-library-read-bridge.js'
import { getActiveEpisode } from './production-guards.js'

const STORYBOARD_REFERENCE_IMAGE_LIMIT = 6

type AssetReferenceKind = 'character' | 'scene' | 'prop'

interface ReferenceSnapshotRow {
  sourceType?: unknown
  source_type?: unknown
  kind?: unknown
  entityId?: unknown
  entity_id?: unknown
  id?: unknown
  imageUrl?: unknown
  image_url?: unknown
  url?: unknown
  refName?: unknown
  ref_name?: unknown
}

function pushUniqueReferenceImage(refs: string[], value?: string | null) {
  const raw = String(value || '').trim()
  if (!raw || refs.includes(raw) || refs.length >= STORYBOARD_REFERENCE_IMAGE_LIMIT) return
  refs.push(raw)
}

function safeParseReferenceImages(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.map((item) => String(item || '').trim()).filter(Boolean)
      : []
  } catch {
    return []
  }
}

export function normalizeReferenceImageInput(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean)
  }
  const raw = String(value || '').trim()
  return raw ? [raw] : []
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function normalizeImageKey(value: unknown) {
  const raw = compact(value)
  return raw.startsWith('/static/') ? raw.slice(1) : raw
}

function parseReferenceSnapshot(value: unknown): ReferenceSnapshotRow[] {
  if (Array.isArray(value)) return value.filter((item): item is ReferenceSnapshotRow => !!item && typeof item === 'object')
  const raw = compact(value)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is ReferenceSnapshotRow => !!item && typeof item === 'object')
      : []
  } catch {
    return []
  }
}

function normalizeAssetReferenceKind(value: unknown): AssetReferenceKind | '' {
  const raw = compact(value)
  if (raw === 'character' || raw === 'scene' || raw === 'prop') return raw
  return ''
}

function snapshotAssetKind(row: ReferenceSnapshotRow): AssetReferenceKind | '' {
  return normalizeAssetReferenceKind(row.kind) || normalizeAssetReferenceKind(row.sourceType || row.source_type)
}

function snapshotImageUrl(row: ReferenceSnapshotRow) {
  return compact(row.imageUrl || row.image_url || row.url)
}

function snapshotEntityId(row: ReferenceSnapshotRow) {
  return Number(row.entityId || row.entity_id || row.id || 0) || 0
}

function currentLegacyAssetImage(kind: AssetReferenceKind, entityId: number, dramaId?: number | null) {
  if (kind === 'character') {
    const [row] = db.select().from(schema.characters).where(eq(schema.characters.id, entityId)).all()
    if (!row || row.deletedAt || (dramaId && row.dramaId !== dramaId)) return ''
    return compact(row.localPath || row.imageUrl)
  }
  if (kind === 'scene') {
    const [row] = db.select().from(schema.scenes).where(eq(schema.scenes.id, entityId)).all()
    if (!row || row.deletedAt || (dramaId && row.dramaId !== dramaId)) return ''
    return compact(row.localPath || row.imageUrl)
  }
  const [row] = db.select().from(schema.props).where(eq(schema.props.id, entityId)).all()
  if (!row || row.deletedAt || (dramaId && row.dramaId !== dramaId)) return ''
  return compact(row.localPath || row.imageUrl)
}

function currentAssetImage(kind: AssetReferenceKind, entityId: number, dramaId?: number | null) {
  const id = Number(entityId || 0)
  const scopedDramaId = Number(dramaId || 0)
  if (!id) return ''
  if (scopedDramaId) {
    const canonical = listCanonicalDramaAssets({ dramaId: scopedDramaId, kind }).find((row) => row.id === id)
    const canonicalImage = compact(canonical?.localPath || canonical?.imageUrl)
    if (canonicalImage) return canonicalImage
  }
  return currentLegacyAssetImage(kind, id, scopedDramaId || undefined)
}

export function resolveCurrentAssetReferenceImages(options: {
  referenceImages: string[]
  referenceSnapshot?: unknown
  dramaId?: number | null
}): { referenceImages: string[]; referenceSnapshot?: unknown } {
  const snapshot = parseReferenceSnapshot(options.referenceSnapshot)
  if (!options.referenceImages.length || !snapshot.length) {
    return { referenceImages: options.referenceImages, referenceSnapshot: options.referenceSnapshot }
  }

  const replacementByImage = new Map<string, string>()
  const refreshedSnapshot = snapshot.map((row) => {
    const kind = snapshotAssetKind(row)
    const entityId = snapshotEntityId(row)
    const imageUrl = snapshotImageUrl(row)
    if (!kind || !entityId || !imageUrl) return row

    const currentImageUrl = currentAssetImage(kind, entityId, options.dramaId)
    if (!currentImageUrl) return row
    replacementByImage.set(normalizeImageKey(imageUrl), currentImageUrl)
    return {
      ...row,
      imageUrl: currentImageUrl,
      image_url: row.image_url !== undefined ? currentImageUrl : row.image_url,
    }
  })

  if (!replacementByImage.size) {
    return { referenceImages: options.referenceImages, referenceSnapshot: options.referenceSnapshot }
  }

  return {
    referenceImages: options.referenceImages.map((imageUrl) => replacementByImage.get(normalizeImageKey(imageUrl)) || imageUrl),
    referenceSnapshot: refreshedSnapshot,
  }
}

export function collectStoryboardReferenceImages(storyboardId: number, prompt?: string | null): string[] {
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) return []
  if (!getActiveEpisode(storyboard.episodeId)) return []

  const refs: string[] = []
  const promptMatchedEntries = prompt
    ? buildStoryboardReferenceAssetsByPrompt(storyboardId, prompt).assets
    : []
  for (const entry of promptMatchedEntries) {
    pushUniqueReferenceImage(refs, entry.imageUrl)
  }

  const entries = listReferenceEntriesForStoryboard(storyboardId)
  for (const scene of entries.filter((item) => item.kind === 'scene')) {
    pushUniqueReferenceImage(refs, scene.imageUrl)
  }
  for (const character of entries.filter((item) => item.kind === 'character')) {
    pushUniqueReferenceImage(refs, character.imageUrl)
  }
  for (const prop of entries.filter((item) => item.kind === 'prop')) {
    pushUniqueReferenceImage(refs, prop.imageUrl)
  }

  for (const extraRef of safeParseReferenceImages(storyboard.referenceImages)) {
    pushUniqueReferenceImage(refs, extraRef)
  }

  pushUniqueReferenceImage(refs, storyboard.firstFrameImage)
  pushUniqueReferenceImage(refs, storyboard.lastFrameImage)

  return refs
}
