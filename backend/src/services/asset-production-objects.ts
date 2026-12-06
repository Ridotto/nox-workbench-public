import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { requireActiveDrama, requireActiveEpisodeForDrama } from './production-guards.js'
import { createCanonicalCharacterAsset, createCanonicalPropAsset, createCanonicalSceneAsset } from './canonical-asset-service.js'

export type ProductionAssetKind = 'character' | 'scene' | 'prop'

type CreateProductionAssetInput = {
  kind: ProductionAssetKind
  dramaId: number
  episodeId?: number | null
  name: string
  role?: string
  description?: string
  appearance?: string
  personality?: string
  prompt?: string
  imagePrompt?: string
  voiceStyle?: string
  type?: string
  time?: string
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  isGlobal?: boolean
  isCustom?: boolean
}

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizePath(value: unknown) {
  const raw = compact(value, 1000)
  return raw.startsWith('/') ? raw.slice(1) : raw
}

function resolveEpisodeId(dramaId: number, episodeId?: number | null) {
  const id = Number(episodeId || 0)
  if (!id) return 0
  requireActiveEpisodeForDrama(id, dramaId, 'Asset episode does not belong to this drama')
  return id
}

function legacyAssetCustomRepairShotId(row: { storyboardNum?: number | null; storyboard_num?: number | null }) {
  return Number(row.storyboardNum || row.storyboard_num || 0) || 0
}

function isLegacyPromptScopedCustomReference(row: { storyboardId?: number | null; segmentId?: number | null; storyboardNum?: number | null }) {
  return !!(Number(row.storyboardId || 0) || Number(row.segmentId || 0) || legacyAssetCustomRepairShotId(row))
}

export function createProductionAsset(input: CreateProductionAssetInput) {
  const dramaId = Number(input.dramaId || 0)
  const episodeId = resolveEpisodeId(dramaId, input.episodeId)
  const name = compact(input.name, 120)
  if (!dramaId) throw new Error('drama_id is required')
  if (!name) throw new Error(input.kind === 'scene' ? 'location is required' : 'name is required')
  requireActiveDrama(dramaId)

  const localPath = normalizePath(input.localPath || input.imageUrl)
  const imageUrl = normalizePath(input.imageUrl || localPath) || null
  const isGlobal = !!input.isGlobal
  const isCustom = input.isCustom !== undefined ? !!input.isCustom : true
  if (input.kind === 'character') {
    return createCanonicalCharacterAsset({
      dramaId,
      episodeId,
      name,
      role: compact(input.role, 500),
      description: compact(input.description, 2000),
      appearance: compact(input.appearance || input.description, 2000),
      personality: compact(input.personality, 1000),
      imagePrompt: compact(input.imagePrompt || input.prompt || input.description, 4000),
      voiceStyle: compact(input.voiceStyle, 1000),
      imageUrl,
      localPath: localPath || null,
      imageGenerationId: Number(input.imageGenerationId || 0) || null,
      isGlobal,
      isCustom,
      source: 'production_asset',
    })
  }

  if (input.kind === 'scene') {
    const time = compact(input.time, 120)
    return createCanonicalSceneAsset({
      dramaId,
      episodeId,
      location: name,
      time,
      prompt: compact(input.prompt || input.description || name, 4000) || name,
      imageUrl,
      localPath: localPath || null,
      imageGenerationId: Number(input.imageGenerationId || 0) || null,
      isGlobal,
      isCustom,
      source: 'production_asset',
    })
  }

  return createCanonicalPropAsset({
    dramaId,
    episodeId,
    name,
    type: compact(input.type, 500),
    description: compact(input.description, 2000),
    prompt: compact(input.prompt || input.description || name, 4000) || name,
    imageUrl,
    localPath: localPath || null,
    imageGenerationId: Number(input.imageGenerationId || 0) || null,
    isGlobal,
    isCustom,
    source: 'production_asset',
  })
}

export function promoteCustomReferenceToProductionAsset(options: {
  assetId: number
  kind: ProductionAssetKind
  name?: string
  episodeId?: number | null
  isGlobal?: boolean
}) {
  const assetId = Number(options.assetId || 0)
  if (!assetId) throw new Error('asset_id is required')
  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()
  if (!asset || asset.deletedAt || asset.category !== 'custom_reference') throw new Error('Custom reference not found')
  if (isLegacyPromptScopedCustomReference(asset)) {
    throw new Error('Legacy prompt-scoped custom references are read-only; create a new /prompt-references record instead')
  }
  const dramaId = Number(asset.dramaId || 0)
  requireActiveDrama(dramaId, 'Custom reference not found')
  const name = compact(options.name || asset.name, 120)
  if (!name) throw new Error('name is required')

  return createProductionAsset({
    kind: options.kind,
    dramaId,
    episodeId: options.episodeId !== undefined ? Number(options.episodeId || 0) || null : asset.episodeId,
    name,
    description: compact(asset.description, 2000),
    appearance: options.kind === 'character' ? compact(asset.description, 2000) : '',
    prompt: compact(asset.description, 4000) || name,
    imageUrl: asset.url || asset.localPath || null,
    localPath: asset.localPath || asset.url || null,
    imageGenerationId: asset.imageGenId,
    isGlobal: !!options.isGlobal,
    isCustom: true,
  })
}

export function promotePromptReferenceToProductionAsset(options: {
  promptReferenceId: number
  kind: ProductionAssetKind
  name?: string
  episodeId?: number | null
  isGlobal?: boolean
}) {
  const promptReferenceId = Number(options.promptReferenceId || 0)
  if (!promptReferenceId) throw new Error('prompt_reference_id is required')
  const [ref] = db.select().from(schema.promptReferences).where(eq(schema.promptReferences.id, promptReferenceId)).all()
  if (!ref || ref.deletedAt) throw new Error('Prompt reference not found')
  const dramaId = Number(ref.dramaId || 0)
  requireActiveDrama(dramaId, 'Prompt reference not found')
  const name = compact(options.name || ref.name, 120)
  if (!name) throw new Error('name is required')

  return createProductionAsset({
    kind: options.kind,
    dramaId,
    episodeId: options.episodeId !== undefined ? Number(options.episodeId || 0) || null : ref.episodeId,
    name,
    description: compact(ref.description, 2000),
    appearance: options.kind === 'character' ? compact(ref.description, 2000) : '',
    prompt: compact(ref.description, 4000) || name,
    imageUrl: ref.url || ref.localPath || null,
    localPath: ref.localPath || ref.url || null,
    imageGenerationId: ref.imageGenId,
    isGlobal: !!options.isGlobal,
    isCustom: true,
  })
}
