import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { invalidateReferenceResolutionCache } from './asset-reference-cache.js'

export type ReferenceInvalidationAssetKind = 'character' | 'scene' | 'prop' | 'custom_reference'

type ReferenceInvalidationScope = {
  dramaWide: boolean
  episodeIds: number[]
  episodeContextIds: number[]
  storyboardIds: number[]
}

function uniqPositiveIds(ids: Array<number | null | undefined>) {
  return [...new Set(ids.map(id => Number(id)).filter(id => Number.isFinite(id) && id > 0))]
}

export function listLinkedLegacyReferenceAssetIds(kind: ReferenceInvalidationAssetKind, assetIds: number[]) {
  const ids = uniqPositiveIds(assetIds)
  if (!ids.length) return []

  const directLinks = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, kind),
      inArray(schema.assetLegacyLinks.legacyId, ids),
    ))
    .all()
  const identityIds = uniqPositiveIds(directLinks.map(link => link.assetIdentityId))
  if (!identityIds.length) return ids

  const linkedRows = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, kind),
      inArray(schema.assetLegacyLinks.assetIdentityId, identityIds),
    ))
    .all()
  return uniqPositiveIds([...ids, ...linkedRows.map(link => link.legacyId)])
}

function hasGlobalAssetIdentity(kind: ReferenceInvalidationAssetKind, assetIds: number[]) {
  const ids = uniqPositiveIds(assetIds)
  if (!ids.length) return false
  const links = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, kind),
      inArray(schema.assetLegacyLinks.legacyId, ids),
    ))
    .all()
  const identityIds = uniqPositiveIds(links.map(link => link.assetIdentityId))
  if (!identityIds.length) return false
  return db.select().from(schema.assetIdentities)
    .where(and(
      inArray(schema.assetIdentities.id, identityIds),
      eq(schema.assetIdentities.scope, 'global'),
      isNull(schema.assetIdentities.deletedAt),
    ))
    .all()
    .some(identity => identity.status !== 'archived')
}

function referenceInvalidationScopeForAsset(
  kind: ReferenceInvalidationAssetKind,
  assetIds: number[],
): ReferenceInvalidationScope {
  const ids = listLinkedLegacyReferenceAssetIds(kind, assetIds)
  const scope: ReferenceInvalidationScope = {
    dramaWide: false,
    episodeIds: [],
    episodeContextIds: [],
    storyboardIds: [],
  }
  if (!ids.length) return scope

  if (hasGlobalAssetIdentity(kind, ids)) {
    scope.dramaWide = true
    return scope
  }

  if (kind === 'character') {
    const rows = db.select().from(schema.characters)
      .where(inArray(schema.characters.id, ids))
      .all()
    if (rows.some(row => row.isGlobal)) {
      scope.dramaWide = true
      return scope
    }
    const episodeLinks = db.select().from(schema.episodeCharacters)
      .where(inArray(schema.episodeCharacters.characterId, ids))
      .all()
    const storyboardLinks = db.select().from(schema.storyboardCharacters)
      .where(inArray(schema.storyboardCharacters.characterId, ids))
      .all()
    const storyboardIds = uniqPositiveIds(storyboardLinks.map(link => link.storyboardId))
    const storyboards = storyboardIds.length
      ? db.select().from(schema.storyboards)
        .where(inArray(schema.storyboards.id, storyboardIds))
        .all()
      : []
    scope.episodeIds = uniqPositiveIds(episodeLinks.map(link => link.episodeId))
    scope.episodeContextIds = uniqPositiveIds(storyboards.map(storyboard => storyboard.episodeId))
    scope.storyboardIds = storyboardIds
    return scope
  }

  if (kind === 'prop') {
    const rows = db.select().from(schema.props)
      .where(inArray(schema.props.id, ids))
      .all()
    if (rows.some(row => row.isGlobal)) {
      scope.dramaWide = true
      return scope
    }
    const episodeLinks = db.select().from(schema.episodeProps)
      .where(inArray(schema.episodeProps.propId, ids))
      .all()
    const storyboardLinks = db.select().from(schema.storyboardProps)
      .where(inArray(schema.storyboardProps.propId, ids))
      .all()
    const storyboardIds = uniqPositiveIds(storyboardLinks.map(link => link.storyboardId))
    const storyboards = storyboardIds.length
      ? db.select().from(schema.storyboards)
        .where(inArray(schema.storyboards.id, storyboardIds))
        .all()
      : []
    scope.episodeIds = uniqPositiveIds(episodeLinks.map(link => link.episodeId))
    scope.episodeContextIds = uniqPositiveIds(storyboards.map(storyboard => storyboard.episodeId))
    scope.storyboardIds = storyboardIds
    return scope
  }

  if (kind === 'scene') {
    const rows = db.select().from(schema.scenes)
      .where(inArray(schema.scenes.id, ids))
      .all()
    if (rows.some(row => row.isGlobal)) {
      scope.dramaWide = true
      return scope
    }
    const episodeLinks = db.select().from(schema.episodeScenes)
      .where(inArray(schema.episodeScenes.sceneId, ids))
      .all()
    const storyboards = db.select().from(schema.storyboards)
      .where(inArray(schema.storyboards.sceneId, ids))
      .all()
    scope.episodeIds = uniqPositiveIds([
      ...rows.map(row => row.episodeId),
      ...episodeLinks.map(link => link.episodeId),
    ])
    scope.episodeContextIds = uniqPositiveIds(storyboards.map(storyboard => storyboard.episodeId))
    scope.storyboardIds = uniqPositiveIds(storyboards.map(storyboard => storyboard.id))
    return scope
  }

  const rows = db.select().from(schema.assets)
    .where(and(
      inArray(schema.assets.id, ids),
      eq(schema.assets.category, 'custom_reference'),
      isNull(schema.assets.deletedAt),
    ))
    .all()
  if (rows.some(row => !row.episodeId && !row.storyboardId)) {
    scope.dramaWide = true
    return scope
  }
  const storyboardScopedRows = rows.filter(row => row.storyboardId)
  const storyboardIds = uniqPositiveIds(storyboardScopedRows.map(row => row.storyboardId))
  const storyboards = storyboardIds.length
    ? db.select().from(schema.storyboards)
      .where(inArray(schema.storyboards.id, storyboardIds))
      .all()
    : []
  scope.episodeIds = uniqPositiveIds(
    rows
      .filter(row => !row.storyboardId)
      .map(row => row.episodeId),
  )
  scope.episodeContextIds = uniqPositiveIds([
    ...storyboardScopedRows.map(row => row.episodeId),
    ...storyboards.map(storyboard => storyboard.episodeId),
  ])
  scope.storyboardIds = storyboardIds
  return scope
}

export function invalidateReferenceResolutionCacheForAssets(options: {
  dramaId: number
  kind: ReferenceInvalidationAssetKind
  assetIds: number[]
  storyboardIds?: number[]
}) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) return
  const scope = referenceInvalidationScopeForAsset(options.kind, options.assetIds)
  if (scope.dramaWide) {
    invalidateReferenceResolutionCache({ dramaId })
    return
  }

  const storyboardIds = uniqPositiveIds([...(scope.storyboardIds || []), ...(options.storyboardIds || [])])
  if (scope.episodeIds.length || scope.episodeContextIds.length || storyboardIds.length) {
    invalidateReferenceResolutionCache({
      dramaId,
      episodeIds: scope.episodeIds,
      episodeContextIds: scope.episodeContextIds,
      storyboardIds,
    })
    return
  }

  invalidateReferenceResolutionCache({ dramaId })
}
