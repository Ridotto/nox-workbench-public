import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { extractReferenceNamesFromPrompt } from './asset-reference-names.js'
import {
  invalidateReferenceResolutionCacheForAssets,
  listLinkedLegacyReferenceAssetIds,
} from './asset-reference-invalidation.js'
import { invalidateStoryboardOutputs } from './pipeline-governance.js'
import { getActiveDrama } from './production-guards.js'
import { resolveActiveEpisodeStoryboardVersion } from './storyboard-versions.js'

type VisualAssetKind = 'character' | 'scene' | 'prop' | 'custom_reference'

type InvalidateAssetVisualOptions = {
  dramaId: number
  kind: VisualAssetKind
  assetIds: number[]
  refNames?: string[]
  reason?: string
}

function uniqPositiveIds(ids: Array<number | null | undefined>) {
  return [...new Set(ids.map(id => Number(id)).filter(id => Number.isFinite(id) && id > 0))]
}

function listLinkedLegacyAssetIds(kind: VisualAssetKind, assetIds: number[]) {
  return listLinkedLegacyReferenceAssetIds(kind, assetIds)
}

function listStoryboardIdsForVisualAsset(kind: VisualAssetKind, assetIds: number[]) {
  const ids = listLinkedLegacyAssetIds(kind, assetIds)
  if (!ids.length) return []

  if (kind === 'character') {
    const links = db.select().from(schema.storyboardCharacters)
      .where(inArray(schema.storyboardCharacters.characterId, ids))
      .all()
    return uniqPositiveIds(links.map(link => link.storyboardId))
  }

  if (kind === 'prop') {
    const links = db.select().from(schema.storyboardProps)
      .where(inArray(schema.storyboardProps.propId, ids))
      .all()
    return uniqPositiveIds(links.map(link => link.storyboardId))
  }

  if (kind === 'custom_reference') {
    return []
  }

  const storyboards = db.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.sceneId, ids))
    .all()
  return uniqPositiveIds(storyboards.map(storyboard => storyboard.id))
}

function collectStoryboardPromptText(storyboard: typeof schema.storyboards.$inferSelect) {
  return [
    storyboard.title,
    storyboard.description,
    storyboard.action,
    storyboard.imagePrompt,
    storyboard.videoPrompt,
    storyboard.referenceImages,
  ].map(item => String(item || '')).filter(Boolean).join('\n')
}

function listStoryboardsMentioningCustomReference(dramaId: number, assetIds: number[], refNames: string[]) {
  const ids = listLinkedLegacyAssetIds('custom_reference', assetIds)
  if (!ids.length && !refNames.length) return []

  const assets = ids.length
    ? db.select().from(schema.assets)
      .where(and(
        inArray(schema.assets.id, ids),
        eq(schema.assets.category, 'custom_reference'),
        isNull(schema.assets.deletedAt),
      ))
      .all()
    : []
  const names = [...new Set([...refNames, ...assets.map(asset => asset.name)].map(name => String(name || '').trim()).filter(Boolean))]
  const directStoryboardIds = uniqPositiveIds(assets.map(asset => asset.storyboardId))
  const scopedEpisodeIds = uniqPositiveIds(assets.map(asset => asset.episodeId))
  const hasGlobalCandidate = assets.some(asset => !asset.episodeId && !asset.storyboardId)

  const episodeConditions = [
    eq(schema.episodes.dramaId, dramaId),
    isNull(schema.episodes.deletedAt),
  ]
  if (scopedEpisodeIds.length && !hasGlobalCandidate) {
    episodeConditions.push(inArray(schema.episodes.id, scopedEpisodeIds))
  }
  const episodes = db.select().from(schema.episodes)
    .where(and(...episodeConditions))
    .all()
  const episodeIds = uniqPositiveIds(episodes.map(episode => episode.id))
  if (!episodeIds.length) return directStoryboardIds

  const storyboards = db.select().from(schema.storyboards)
    .where(and(
      inArray(schema.storyboards.episodeId, episodeIds),
      isNull(schema.storyboards.deletedAt),
    ))
    .all()
  const matchedStoryboardIds = names.length
    ? storyboards
      .filter(storyboard => extractReferenceNamesFromPrompt(collectStoryboardPromptText(storyboard), names).matched.length > 0)
      .map(storyboard => storyboard.id)
    : []

  return uniqPositiveIds([...directStoryboardIds, ...matchedStoryboardIds])
}

export function invalidateCurrentVisualOutputsForDramaAssets(options: InvalidateAssetVisualOptions) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) return []
  if (!getActiveDrama(dramaId)) return []

  const storyboardIds = options.kind === 'custom_reference'
    ? listStoryboardsMentioningCustomReference(dramaId, options.assetIds, options.refNames || [])
    : listStoryboardIdsForVisualAsset(options.kind, options.assetIds)
  invalidateReferenceResolutionCacheForAssets({
    dramaId,
    kind: options.kind,
    assetIds: options.assetIds,
    storyboardIds,
  })
  if (!storyboardIds.length) {
    return []
  }

  const storyboards = db.select().from(schema.storyboards)
    .where(and(
      inArray(schema.storyboards.id, storyboardIds),
      isNull(schema.storyboards.deletedAt),
    ))
    .all()
  const episodeIds = uniqPositiveIds(storyboards.map(storyboard => storyboard.episodeId))
  if (!episodeIds.length) {
    return []
  }

  const episodes = db.select().from(schema.episodes)
    .where(and(
      inArray(schema.episodes.id, episodeIds),
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .all()
  const allowedEpisodeIds = new Set(episodes.map(episode => episode.id))
  if (!allowedEpisodeIds.size) return []

  const activeVersionByEpisode = new Map<number, number>()
  const invalidatedStoryboardIds: number[] = []
  for (const storyboard of storyboards) {
    if (!allowedEpisodeIds.has(storyboard.episodeId)) continue
    let activeVersionId = activeVersionByEpisode.get(storyboard.episodeId)
    if (!activeVersionId) {
      const activeVersion = resolveActiveEpisodeStoryboardVersion(storyboard.episodeId)
      if (!activeVersion) continue
      activeVersionId = activeVersion.id
      activeVersionByEpisode.set(storyboard.episodeId, activeVersionId)
    }
    if (storyboard.storyboardVersionId !== activeVersionId) continue
    invalidateStoryboardOutputs(storyboard.id, {
      resetFrames: true,
      resetVideos: true,
      reason: options.reason || `${options.kind} visual reference changed for storyboard ${storyboard.id}; downstream outputs invalidated`,
    })
    invalidatedStoryboardIds.push(storyboard.id)
  }

  return invalidatedStoryboardIds
}
