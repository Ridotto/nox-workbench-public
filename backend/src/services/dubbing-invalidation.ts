import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { invalidateStoryboardOutputs } from './pipeline-governance.js'
import { getActiveDrama } from './production-guards.js'
import { resolveActiveEpisodeStoryboardVersion } from './storyboard-versions.js'

type InvalidateCharacterDubbingOptions = {
  dramaId: number
  characterIds: number[]
  episodeId?: number
  reason?: string
}

function uniqPositiveIds(ids: Array<number | null | undefined>) {
  return [...new Set(ids.map(id => Number(id)).filter(id => Number.isFinite(id) && id > 0))]
}

export function listLinkedCharacterIdsForDubbing(characterIds: number[]) {
  const ids = uniqPositiveIds(characterIds)
  if (!ids.length) return []

  const directLinks = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      inArray(schema.assetLegacyLinks.legacyId, ids),
    ))
    .all()
  const identityIds = uniqPositiveIds(directLinks.map(link => link.assetIdentityId))
  if (!identityIds.length) return ids

  const linkedRows = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      inArray(schema.assetLegacyLinks.assetIdentityId, identityIds),
    ))
    .all()
  return uniqPositiveIds([...ids, ...linkedRows.map(link => link.legacyId)])
}

export function invalidateCurrentDubbingForDramaCharacters(options: InvalidateCharacterDubbingOptions) {
  const dramaId = Number(options.dramaId || 0)
  const linkedCharacterIds = listLinkedCharacterIdsForDubbing(options.characterIds)
  if (!dramaId || !linkedCharacterIds.length) return []
  if (!getActiveDrama(dramaId)) return []

  const storyboardLinks = db.select().from(schema.storyboardCharacters)
    .where(inArray(schema.storyboardCharacters.characterId, linkedCharacterIds))
    .all()
  const storyboardIds = uniqPositiveIds(storyboardLinks.map(link => link.storyboardId))
  if (!storyboardIds.length) return []

  const storyboards = db.select().from(schema.storyboards)
    .where(and(
      inArray(schema.storyboards.id, storyboardIds),
      isNull(schema.storyboards.deletedAt),
    ))
    .all()
  const episodeIds = uniqPositiveIds(storyboards.map(storyboard => storyboard.episodeId))
  if (!episodeIds.length) return []

  const episodeConditions = [
    inArray(schema.episodes.id, episodeIds),
    eq(schema.episodes.dramaId, dramaId),
    isNull(schema.episodes.deletedAt),
  ]
  if (options.episodeId) episodeConditions.push(eq(schema.episodes.id, Number(options.episodeId)))
  const episodes = db.select().from(schema.episodes)
    .where(and(...episodeConditions))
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
      resetDubbing: true,
      reason: options.reason || `Character voice changed for storyboard ${storyboard.id}; dubbing outputs invalidated`,
    })
    invalidatedStoryboardIds.push(storyboard.id)
  }

  return invalidatedStoryboardIds
}
