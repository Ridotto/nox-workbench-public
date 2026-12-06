import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getSceneReferenceName } from './asset-reference-names.js'
import {
  listCanonicalDramaAssets,
  listCanonicalEpisodeAssets,
} from './asset-library-read-bridge.js'
import { getActiveDrama } from './production-guards.js'

type AssetScopeKind = 'character' | 'scene' | 'prop'
type AssetScopeCandidateReason = 'duplicate_exact_name' | 'multi_episode_usage'

interface LinkedEpisode {
  id: number
  episodeNumber: number
  title: string | null
}

interface ScopeCandidate {
  kind: AssetScopeKind
  id: number
  name: string
  is_global: boolean
  episode_ids: number[]
  episode_numbers: number[]
  episodes: LinkedEpisode[]
  duplicate_ids: number[]
  reason: AssetScopeCandidateReason
  suggestion: 'promote_to_global'
}

interface CandidateInput {
  kind: AssetScopeKind
  id: number
  name: string
  isGlobal: boolean
  episodeIds: number[]
  duplicateIds?: number[]
  hasCurrentImage?: boolean
  hasPendingConflict?: boolean
  hasSceneTimeConflict?: boolean
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function parseJsonText(value: unknown) {
  const raw = compact(value)
  if (!raw) return {} as Record<string, unknown>
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

function uniqueNumbers(values: number[]) {
  return [...new Set(values.map(Number).filter(value => Number.isFinite(value) && value > 0))]
}

function hasCurrentImage(asset: {
  selectedImageGenId?: number | null
  imageUrl?: string | null
  localPath?: string | null
}) {
  return !!asset.selectedImageGenId || !!compact(asset.imageUrl) || !!compact(asset.localPath)
}

function assetIdentityForLegacy(options: {
  dramaId: number
  kind: AssetScopeKind
  legacyId: number
}) {
  const [link] = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, options.kind),
      eq(schema.assetLegacyLinks.legacyId, options.legacyId),
    ))
    .all()
  if (!link) return null
  const [identity] = db.select().from(schema.assetIdentities)
    .where(and(
      eq(schema.assetIdentities.id, link.assetIdentityId),
      eq(schema.assetIdentities.dramaId, options.dramaId),
      isNull(schema.assetIdentities.deletedAt),
    ))
    .all()
  return identity || null
}

function hasPendingConflict(options: {
  dramaId: number
  kind: AssetScopeKind
  legacyId: number
}) {
  const identity = assetIdentityForLegacy(options)
  const metadata = parseJsonText(identity?.metadataJson)
  return (Array.isArray(metadata.alias_candidates) ? metadata.alias_candidates : [])
    .some((item: any) => compact(item?.status || 'pending') === 'pending')
}

function sceneHasTimeConflict(dramaId: number, sceneId: number) {
  const identity = assetIdentityForLegacy({ dramaId, kind: 'scene', legacyId: sceneId })
  if (!identity) return false
  const links = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.assetIdentityId, identity.id),
      eq(schema.assetLegacyLinks.legacyKind, 'scene'),
    ))
    .all()
  const sceneIds = uniqueNumbers(links.map(link => Number(link.legacyId || 0)))
  if (!sceneIds.length) return false
  const scenes = db.select().from(schema.scenes).all()
    .filter(scene => sceneIds.includes(scene.id) && !scene.deletedAt)
  const times = [...new Set(scenes.map(scene => compact(scene.time).toLowerCase()).filter(Boolean))]
  return times.length > 1
}

function episodeMapForDrama(dramaId: number) {
  const rows = db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    )).all()
  return new Map(rows.map(item => [item.id, {
    id: item.id,
    episodeNumber: item.episodeNumber,
    title: item.title,
  } satisfies LinkedEpisode]))
}

function episodeList(map: Map<number, LinkedEpisode>, ids: number[]) {
  return uniqueNumbers(ids)
    .map(id => map.get(id))
    .filter(Boolean)
    .sort((a, b) => (a!.episodeNumber || 0) - (b!.episodeNumber || 0)) as LinkedEpisode[]
}

function episodeIdsByCanonicalAssetId(options: {
  dramaId: number
  kind: AssetScopeKind
  episodeMap: Map<number, LinkedEpisode>
}) {
  const result = new Map<number, number[]>()
  for (const episode of options.episodeMap.values()) {
    const assets = listCanonicalEpisodeAssets({ episodeId: episode.id, kind: options.kind })
    for (const asset of assets) {
      const list = result.get(asset.id) || []
      list.push(episode.id)
      result.set(asset.id, list)
    }
  }
  return result
}

function collectDuplicateGroups<T extends { id: number }>(
  rows: T[],
  keyFor: (row: T) => string,
) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key = keyFor(row)
    if (!key) continue
    groups.set(key, [...(groups.get(key) || []), row])
  }
  return groups
}

function buildCandidate(
  input: CandidateInput,
  episodeMap: Map<number, LinkedEpisode>,
  minEpisodeCount: number,
): ScopeCandidate | null {
  const episodes = episodeList(episodeMap, input.episodeIds)
  const duplicateIds = uniqueNumbers(input.duplicateIds || []).filter(id => id !== input.id)
  const hasDuplicateSuggestion = duplicateIds.length > 0
  const hasRepeatedSafeAsset = episodes.length >= minEpisodeCount
    && !!input.hasCurrentImage
    && !input.hasSceneTimeConflict
  const shouldSuggest = !input.isGlobal
    && !input.hasPendingConflict
    && (hasRepeatedSafeAsset || hasDuplicateSuggestion)
  if (!shouldSuggest) return null

  return {
    kind: input.kind,
    id: input.id,
    name: input.name,
    is_global: input.isGlobal,
    episode_ids: episodes.map(item => item.id),
    episode_numbers: episodes.map(item => item.episodeNumber),
    episodes,
    duplicate_ids: duplicateIds,
    reason: hasDuplicateSuggestion ? 'duplicate_exact_name' : 'multi_episode_usage',
    suggestion: 'promote_to_global',
  }
}

export function listAssetScopeCandidates(options: {
  dramaId: number
  minEpisodeCount?: number
}) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) throw new Error('drama_id is required')
  if (!getActiveDrama(dramaId)) throw new Error('Drama not found')
  const minEpisodeCount = Math.max(2, Number(options.minEpisodeCount || 2))
  const episodeMap = episodeMapForDrama(dramaId)
  const candidates: ScopeCandidate[] = []

  const characters = listCanonicalDramaAssets({ dramaId, kind: 'character' })
    .filter(item => !item.deletedAt)
  const characterEpisodeIds = episodeIdsByCanonicalAssetId({ dramaId, kind: 'character', episodeMap })
  const characterGroups = collectDuplicateGroups(characters, item => compact(item.name))
  for (const character of characters) {
    const candidate = buildCandidate({
      kind: 'character',
      id: character.id,
      name: compact(character.name),
      isGlobal: !!character.isGlobal,
      episodeIds: characterEpisodeIds.get(character.id) || [],
      duplicateIds: (characterGroups.get(compact(character.name)) || []).map(item => item.id),
      hasCurrentImage: hasCurrentImage(character),
      hasPendingConflict: hasPendingConflict({ dramaId, kind: 'character', legacyId: character.id }),
    }, episodeMap, minEpisodeCount)
    if (candidate) candidates.push(candidate)
  }

  const scenes = listCanonicalDramaAssets({ dramaId, kind: 'scene' })
    .filter(item => !item.deletedAt)
  const sceneEpisodeIds = episodeIdsByCanonicalAssetId({ dramaId, kind: 'scene', episodeMap })
  const sceneGroups = collectDuplicateGroups(scenes, item => getSceneReferenceName(item))
  for (const scene of scenes) {
    const name = getSceneReferenceName(scene)
    const candidate = buildCandidate({
      kind: 'scene',
      id: scene.id,
      name,
      isGlobal: !!scene.isGlobal,
      episodeIds: sceneEpisodeIds.get(scene.id) || [],
      duplicateIds: (sceneGroups.get(name) || []).map(item => item.id),
      hasCurrentImage: hasCurrentImage(scene),
      hasPendingConflict: hasPendingConflict({ dramaId, kind: 'scene', legacyId: scene.id }),
      hasSceneTimeConflict: sceneHasTimeConflict(dramaId, scene.id),
    }, episodeMap, minEpisodeCount)
    if (candidate) candidates.push(candidate)
  }

  const props = listCanonicalDramaAssets({ dramaId, kind: 'prop' })
    .filter(item => !item.deletedAt)
  const propEpisodeIds = episodeIdsByCanonicalAssetId({ dramaId, kind: 'prop', episodeMap })
  const propGroups = collectDuplicateGroups(props, item => compact(item.name))
  for (const prop of props) {
    const candidate = buildCandidate({
      kind: 'prop',
      id: prop.id,
      name: compact(prop.name),
      isGlobal: !!prop.isGlobal,
      episodeIds: propEpisodeIds.get(prop.id) || [],
      duplicateIds: (propGroups.get(compact(prop.name)) || []).map(item => item.id),
      hasCurrentImage: hasCurrentImage(prop),
      hasPendingConflict: hasPendingConflict({ dramaId, kind: 'prop', legacyId: prop.id }),
    }, episodeMap, minEpisodeCount)
    if (candidate) candidates.push(candidate)
  }

  return candidates.sort((a, b) => {
    const byEpisodes = (b.episode_numbers?.length || 0) - (a.episode_numbers?.length || 0)
    if (byEpisodes) return byEpisodes
    return String(a.kind).localeCompare(String(b.kind)) || String(a.name).localeCompare(String(b.name))
  })
}
