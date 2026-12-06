import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { invalidateReferenceResolutionCache } from './asset-reference-cache.js'
import { projectAssetLibrary } from './asset-library-projection.js'
import { resolveAssetLibraryWriteBridgeConfig } from './asset-library-write-bridge.js'
import { getActiveDrama } from './production-guards.js'

type AssetLibraryProjection = ReturnType<typeof projectAssetLibrary>
type ProjectionIdentity = AssetLibraryProjection['identities'][number]
type ProjectionVersion = AssetLibraryProjection['versions'][number]
type ProjectionOccurrence = AssetLibraryProjection['occurrences'][number]
type ProjectionLegacyLink = AssetLibraryProjection['legacy_links'][number]
type AssetIdentityRow = typeof schema.assetIdentities.$inferSelect
type AssetLegacyLinkRow = typeof schema.assetLegacyLinks.$inferSelect
type AssetVersionRow = typeof schema.assetVersions.$inferSelect

interface SyncCounters {
  identities_inserted: number
  identities_updated: number
  versions_inserted: number
  versions_updated: number
  occurrences_replaced: number
  legacy_links_inserted: number
  legacy_links_updated: number
}

type SyncExecutor = any

const ASSET_LIBRARY_STALE_KEY = 'asset_library_stale'

function jsonText(value: unknown) {
  return JSON.stringify(value ?? {})
}

function textValue(value: unknown, fallback = '') {
  const raw = String(value ?? '').trim()
  return raw || fallback
}

function nullableText(value: unknown) {
  const raw = String(value ?? '').trim()
  return raw || null
}

function timestamp(value: unknown, fallback: string) {
  return textValue(value, fallback)
}

function parseJsonText(value: unknown) {
  const raw = String(value ?? '').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

function dramaMetadataWithAssetLibraryStale(metadata: unknown, nextValue: Record<string, unknown> | null) {
  const parsed = parseJsonText(metadata) as Record<string, unknown>
  const nextMetadata = { ...parsed }
  if (nextValue) nextMetadata[ASSET_LIBRARY_STALE_KEY] = nextValue
  else delete nextMetadata[ASSET_LIBRARY_STALE_KEY]
  return jsonText(nextMetadata)
}

function updateDramaAssetLibraryStaleState(
  executor: SyncExecutor,
  options: { dramaId: number; state: Record<string, unknown> | null; timestamp?: string },
) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) return false
  const [drama] = executor.select().from(schema.dramas)
    .where(eq(schema.dramas.id, dramaId)).all()
  if (!drama || drama.deletedAt) return false
  const ts = options.timestamp || now()
  executor.update(schema.dramas)
    .set({
      metadata: dramaMetadataWithAssetLibraryStale(drama.metadata, options.state),
      updatedAt: ts,
    })
    .where(eq(schema.dramas.id, dramaId))
    .run()
  return true
}

function clearDramaAssetLibraryStaleState(executor: SyncExecutor, dramaId: number, ts: string) {
  updateDramaAssetLibraryStaleState(executor, { dramaId, state: null, timestamp: ts })
}

function markDramaAssetLibraryStaleState(
  executor: SyncExecutor,
  options: { dramaId: number; reason?: string; lastError?: string; timestamp?: string },
) {
  const ts = options.timestamp || now()
  return updateDramaAssetLibraryStaleState(executor, {
    dramaId: options.dramaId,
    timestamp: ts,
    state: {
      stale: true,
      reason: textValue(options.reason, 'asset_library_sync_failed'),
      last_error: nullableText(options.lastError),
      updated_at: ts,
    },
  })
}

function normalizeIdentityScope(scope: unknown) {
  return scope === 'global' ? 'global' : 'episode'
}

function isActiveIdentity(identity: typeof schema.assetIdentities.$inferSelect | undefined | null) {
  return !!identity && !identity.deletedAt && identity.status !== 'archived'
}

function manualScopeFromMetadata(metadata: unknown) {
  const parsed = parseJsonText(metadata) as Record<string, unknown>
  const manualScope = parsed.manual_scope
  if (manualScope === 'global' || manualScope === 'episode') return manualScope
  return null
}

const PRESERVED_IDENTITY_METADATA_KEYS = [
  'manual_scope',
  'manual_scope_updated_at',
  'aliases',
  'alias_candidates',
  'alias_candidate_updated_at',
  'merged_from_identity_ids',
  'merge_updated_at',
]

function mergeIdentityMetadata(projectedMetadata: unknown, existingMetadata: unknown) {
  const projected = parseJsonText(projectedMetadata) as Record<string, unknown>
  const existing = parseJsonText(existingMetadata) as Record<string, unknown>
  const merged: Record<string, unknown> = { ...projected }
  for (const key of PRESERVED_IDENTITY_METADATA_KEYS) {
    if (existing[key] !== undefined) merged[key] = existing[key]
  }
  return jsonText(merged)
}

function publicIdentityId(id: number) {
  return `asset_identity:${id}`
}

function publicVersionId(id: number) {
  return `asset_version:${id}`
}

function publicOccurrenceId(id: number) {
  return `asset_occurrence:${id}`
}

function publicLegacyLinkId(id: number) {
  return `asset_legacy_link:${id}`
}

function findLegacyLink(
  links: ProjectionLegacyLink[],
  identityPreviewId: string,
) {
  return links.find(item => item.asset_identity_preview_id === identityPreviewId) || null
}

function identityValues(identity: ProjectionIdentity, ts: string) {
  return {
    dramaId: identity.drama_id,
    kind: identity.kind,
    canonicalName: textValue(identity.canonical_name, '未命名资产'),
    referenceName: nullableText(identity.reference_name),
    scope: identity.scope,
    description: textValue(identity.description),
    status: identity.status,
    metadataJson: jsonText(identity.metadata_json),
    updatedAt: timestamp(identity.updated_at, ts),
    deletedAt: identity.deleted_at || null,
  }
}

function versionValues(
  version: ProjectionVersion,
  assetIdentityId: number,
  ts: string,
  isCurrent: boolean,
) {
  return {
    assetIdentityId,
    label: nullableText(version.label),
    stateName: nullableText(version.state_name),
    prompt: textValue(version.prompt),
    imageGenerationId: version.image_generation_id || null,
    imageUrl: nullableText(version.image_url),
    localPath: nullableText(version.local_path),
    isCurrent,
    metadataJson: jsonText(version.metadata_json),
    updatedAt: timestamp(version.updated_at, ts),
    deletedAt: version.deleted_at || null,
  }
}

function occurrenceValues(
  occurrence: ProjectionOccurrence,
  assetIdentityId: number,
  assetVersionId: number | null,
  ts: string,
) {
  return {
    assetIdentityId,
    assetVersionId,
    episodeId: occurrence.episode_id || null,
    storyboardId: occurrence.storyboard_id || null,
    roleInScene: textValue(occurrence.role_in_scene),
    notes: textValue(occurrence.notes),
    metadataJson: jsonText(occurrence.metadata_json),
    createdAt: timestamp(occurrence.created_at, ts),
    updatedAt: timestamp(occurrence.updated_at, ts),
    deletedAt: occurrence.deleted_at || null,
  }
}

function existingVersionFor(tx: any, assetIdentityId: number, version: ProjectionVersion) {
  if (version.image_generation_id) {
    return tx.select().from(schema.assetVersions).where(and(
      eq(schema.assetVersions.assetIdentityId, assetIdentityId),
      eq(schema.assetVersions.imageGenerationId, version.image_generation_id),
    )).all()[0] || null
  }

  return tx.select().from(schema.assetVersions).where(and(
    eq(schema.assetVersions.assetIdentityId, assetIdentityId),
    eq(schema.assetVersions.label, textValue(version.label, '当前版本')),
    eq(schema.assetVersions.localPath, textValue(version.local_path)),
  )).all()[0] || null
}

function syncAssetLibraryFromLegacyWithExecutor(executor: SyncExecutor, dramaId: number) {
  const projection = projectAssetLibrary({ dramaId })
  const ts = now()
  const counters: SyncCounters = {
    identities_inserted: 0,
    identities_updated: 0,
    versions_inserted: 0,
    versions_updated: 0,
    occurrences_replaced: 0,
    legacy_links_inserted: 0,
    legacy_links_updated: 0,
  }

  const result = (() => {
    const identityIdByPreview = new Map<string, number>()
    const versionIdByPreview = new Map<string, number>()
    const projectedLegacyKeys = new Set(projection.legacy_links.map(link => `${link.legacy_kind}:${link.legacy_id}`))
    const existingLinkByPreview = new Map<string, AssetLegacyLinkRow | null>()
    const existingIdentities: AssetIdentityRow[] = executor.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    const existingIdentityById = new Map<number, AssetIdentityRow>(existingIdentities.map((item) => [item.id, item]))

    for (const identity of projection.identities) {
      const legacyLink = findLegacyLink(projection.legacy_links, identity.preview_id)
      if (!legacyLink) continue

      const existingLink: AssetLegacyLinkRow | null = executor.select().from(schema.assetLegacyLinks).where(and(
        eq(schema.assetLegacyLinks.legacyKind, legacyLink.legacy_kind),
        eq(schema.assetLegacyLinks.legacyId, legacyLink.legacy_id),
      )).all()[0] || null

      const values = identityValues(identity, ts)
      let assetIdentityId = existingLink?.assetIdentityId || 0
      existingLinkByPreview.set(identity.preview_id, existingLink)

      if (assetIdentityId) {
        const existingIdentity = existingIdentityById.get(assetIdentityId) || null
        if (!existingLink || existingLink.isPrimary) {
          const manualScope = manualScopeFromMetadata(existingIdentity?.metadataJson)
          const metadataJson = mergeIdentityMetadata(values.metadataJson, existingIdentity?.metadataJson)
          executor.update(schema.assetIdentities)
            .set({
              ...values,
              metadataJson,
              scope: manualScope || normalizeIdentityScope(values.scope),
            })
            .where(eq(schema.assetIdentities.id, assetIdentityId))
            .run()
          counters.identities_updated += 1
        } else if (existingIdentity?.deletedAt || existingIdentity?.status === 'archived') {
          executor.update(schema.assetIdentities)
            .set({
              status: 'active',
              deletedAt: null,
              updatedAt: ts,
            })
            .where(eq(schema.assetIdentities.id, assetIdentityId))
            .run()
          counters.identities_updated += 1
        }
      } else {
        const insert = executor.insert(schema.assetIdentities).values({
          ...values,
          createdAt: timestamp(identity.created_at, ts),
        }).run()
        assetIdentityId = Number(insert.lastInsertRowid)
        counters.identities_inserted += 1
      }

      const refreshedIdentity = executor.select().from(schema.assetIdentities)
        .where(eq(schema.assetIdentities.id, assetIdentityId)).all()[0] || null
      if (refreshedIdentity) existingIdentityById.set(assetIdentityId, refreshedIdentity)
      identityIdByPreview.set(identity.preview_id, assetIdentityId)

      if (existingLink) {
        const existingPrimaryForKind = executor.select().from(schema.assetLegacyLinks).where(and(
          eq(schema.assetLegacyLinks.assetIdentityId, assetIdentityId),
          eq(schema.assetLegacyLinks.legacyKind, existingLink.legacyKind),
          eq(schema.assetLegacyLinks.isPrimary, true),
        )).all()[0] || null
        const nextIsPrimary = existingLink.isPrimary || !existingPrimaryForKind
        executor.update(schema.assetLegacyLinks)
          .set({
            assetIdentityId,
            isPrimary: nextIsPrimary,
          })
          .where(eq(schema.assetLegacyLinks.id, existingLink.id))
          .run()
        counters.legacy_links_updated += 1
      } else {
        executor.insert(schema.assetLegacyLinks).values({
          assetIdentityId,
          legacyKind: legacyLink.legacy_kind,
          legacyId: legacyLink.legacy_id,
          isPrimary: legacyLink.is_primary,
          createdAt: timestamp(legacyLink.created_at, ts),
        }).run()
        counters.legacy_links_inserted += 1
      }
    }

    const dramaIdentities: AssetIdentityRow[] = executor.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    const dramaIdentityIds = dramaIdentities.map(item => item.id)
    const existingDramaLinks: AssetLegacyLinkRow[] = dramaIdentityIds.length
      ? executor.select().from(schema.assetLegacyLinks)
        .where(inArray(schema.assetLegacyLinks.assetIdentityId, dramaIdentityIds)).all()
      : []
    const activeProjectedIdentityIds = new Set(
      existingDramaLinks
        .filter(link => projectedLegacyKeys.has(`${link.legacyKind}:${link.legacyId}`))
        .map(link => link.assetIdentityId),
    )
    for (const identity of dramaIdentities) {
      if (activeProjectedIdentityIds.has(identity.id)) continue
      executor.update(schema.assetIdentities)
        .set({ status: 'archived', deletedAt: ts, updatedAt: ts })
        .where(eq(schema.assetIdentities.id, identity.id))
        .run()
    }

    for (const version of projection.versions) {
      const assetIdentityId = identityIdByPreview.get(version.asset_identity_preview_id)
      if (!assetIdentityId) continue
      const existingLink = existingLinkByPreview.get(version.asset_identity_preview_id) || null
      const shouldBeCurrent = Boolean(
        version.is_current
        && (!existingLink || existingLink.isPrimary),
      )

      if (shouldBeCurrent) {
        executor.update(schema.assetVersions)
          .set({ isCurrent: false, updatedAt: ts })
          .where(eq(schema.assetVersions.assetIdentityId, assetIdentityId))
          .run()
      }

      const existing = existingVersionFor(executor, assetIdentityId, version)
      const values = versionValues(version, assetIdentityId, ts, shouldBeCurrent)
      let assetVersionId = existing?.id || 0

      if (assetVersionId) {
        executor.update(schema.assetVersions)
          .set(values)
          .where(eq(schema.assetVersions.id, assetVersionId))
          .run()
        counters.versions_updated += 1
      } else {
        const insert = executor.insert(schema.assetVersions).values({
          ...values,
          createdAt: timestamp(version.created_at, ts),
        }).run()
        assetVersionId = Number(insert.lastInsertRowid)
        counters.versions_inserted += 1
      }

      versionIdByPreview.set(version.preview_id, assetVersionId)
    }

    const identityIds = Array.from(identityIdByPreview.values())
    if (identityIds.length) {
      const deleted = executor.delete(schema.assetOccurrences)
        .where(inArray(schema.assetOccurrences.assetIdentityId, identityIds))
        .run()
      counters.occurrences_replaced = Number(deleted.changes || 0)
    }

    let occurrencesInserted = 0
    for (const occurrence of projection.occurrences) {
      const assetIdentityId = identityIdByPreview.get(occurrence.asset_identity_preview_id)
      if (!assetIdentityId) continue

      executor.insert(schema.assetOccurrences).values(occurrenceValues(
        occurrence,
        assetIdentityId,
        occurrence.asset_version_preview_id
          ? versionIdByPreview.get(occurrence.asset_version_preview_id) || null
          : null,
        ts,
      )).run()
      occurrencesInserted += 1
    }

    for (const assetIdentityId of identityIds) {
      const currentVersions = executor.select().from(schema.assetVersions)
        .where(and(
          eq(schema.assetVersions.assetIdentityId, assetIdentityId),
          eq(schema.assetVersions.isCurrent, true),
          isNull(schema.assetVersions.deletedAt),
        )).all()
      if (currentVersions.length) continue
      const fallbackVersion = (executor.select().from(schema.assetVersions)
        .where(and(
          eq(schema.assetVersions.assetIdentityId, assetIdentityId),
          isNull(schema.assetVersions.deletedAt),
        )).all()
        .sort((a: AssetVersionRow, b: AssetVersionRow) => {
          const updatedDiff = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
          return updatedDiff || Number(b.id) - Number(a.id)
        })[0]) as AssetVersionRow | undefined
      if (!fallbackVersion) continue
      executor.update(schema.assetVersions)
        .set({ isCurrent: true, updatedAt: ts })
        .where(eq(schema.assetVersions.id, fallbackVersion.id))
        .run()
    }

    clearDramaAssetLibraryStaleState(executor, dramaId, ts)

    return {
      mode: 'legacy_projection_sync' as const,
      drama_id: dramaId,
      source_projection_counts: projection.counts,
      sync_counts: {
        ...counters,
        occurrences_inserted: occurrencesInserted,
      },
    }
  })()

  return {
    ...result,
    persisted_counts: countPersistedAssetLibrary({ dramaId }),
  }
}

export function markDramaAssetLibraryStale(options: {
  dramaId: number
  reason?: string
  lastError?: string
}) {
  return markDramaAssetLibraryStaleState(db, options)
}

export function clearDramaAssetLibraryStale(options: { dramaId: number }) {
  return updateDramaAssetLibraryStaleState(db, { dramaId: options.dramaId, state: null })
}

export function withCriticalAssetLibrarySync<T>(options: {
  dramaId: number
  write: (tx: SyncExecutor) => T
}) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) throw new Error('drama_id is required')
  if (!getActiveDrama(dramaId)) throw new Error('Drama not found')
  return db.transaction((tx) => {
    const result = options.write(tx)
    syncAssetLibraryFromLegacyWithExecutor(tx, dramaId)
    invalidateReferenceResolutionCache({ dramaId })
    return result
  })
}

export function syncAssetLibraryFromLegacy(options: { dramaId: number }) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) throw new Error('drama_id is required')
  if (!getActiveDrama(dramaId)) throw new Error('Drama not found')
  return db.transaction((tx) => {
    const result = syncAssetLibraryFromLegacyWithExecutor(tx, dramaId)
    invalidateReferenceResolutionCache({ dramaId })
    return result
  })
}

export function countPersistedAssetLibrary(options: { dramaId: number }) {
  const dramaId = Number(options.dramaId || 0)
  const identities = db.select().from(schema.assetIdentities)
    .where(and(
      eq(schema.assetIdentities.dramaId, dramaId),
      isNull(schema.assetIdentities.deletedAt),
      ne(schema.assetIdentities.status, 'archived'),
    )).all()
  const identityIds = identities.map(item => item.id)
  const versions = identityIds.length
    ? db.select().from(schema.assetVersions)
      .where(and(
        inArray(schema.assetVersions.assetIdentityId, identityIds),
        isNull(schema.assetVersions.deletedAt),
      )).all()
    : []
  const occurrences = identityIds.length
    ? db.select().from(schema.assetOccurrences)
      .where(and(
        inArray(schema.assetOccurrences.assetIdentityId, identityIds),
        isNull(schema.assetOccurrences.deletedAt),
      )).all()
    : []
  const legacyLinks = identityIds.length
    ? db.select().from(schema.assetLegacyLinks)
      .where(inArray(schema.assetLegacyLinks.assetIdentityId, identityIds)).all()
    : []

  return {
    identities: identities.length,
    versions: versions.length,
    occurrences: occurrences.length,
    legacy_links: legacyLinks.length,
  }
}

function hasPersistedAssetLibraryForDrama(dramaId: number) {
  if (!dramaId) return false
  return Boolean(db.select({ id: schema.assetIdentities.id })
    .from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()[0])
}

export function readPersistedAssetLibrary(options: { dramaId: number }) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) throw new Error('drama_id is required')
  if (!getActiveDrama(dramaId)) throw new Error('Drama not found')

  const identities = db.select().from(schema.assetIdentities)
    .where(and(
      eq(schema.assetIdentities.dramaId, dramaId),
      isNull(schema.assetIdentities.deletedAt),
      ne(schema.assetIdentities.status, 'archived'),
    )).all()
  const identityIds = identities.map(item => item.id)
  const versions = identityIds.length
    ? db.select().from(schema.assetVersions)
      .where(and(
        inArray(schema.assetVersions.assetIdentityId, identityIds),
        isNull(schema.assetVersions.deletedAt),
      )).all()
    : []
  const occurrences = identityIds.length
    ? db.select().from(schema.assetOccurrences)
      .where(and(
        inArray(schema.assetOccurrences.assetIdentityId, identityIds),
        isNull(schema.assetOccurrences.deletedAt),
      )).all()
    : []
  const legacyLinks = identityIds.length
    ? db.select().from(schema.assetLegacyLinks)
      .where(inArray(schema.assetLegacyLinks.assetIdentityId, identityIds)).all()
    : []
  const episodeIds = [...new Set(occurrences.map(item => item.episodeId).filter((id): id is number => Boolean(id)))]
  const storyboardIds = [...new Set(occurrences.map(item => item.storyboardId).filter((id): id is number => Boolean(id)))]
  const episodes = episodeIds.length
    ? db.select().from(schema.episodes).where(inArray(schema.episodes.id, episodeIds)).all()
    : []
  const storyboards = storyboardIds.length
    ? db.select().from(schema.storyboards).where(inArray(schema.storyboards.id, storyboardIds)).all()
    : []
  const episodeById = new Map(episodes.map(item => [item.id, item]))
  const storyboardById = new Map(storyboards.map(item => [item.id, item]))
  const currentVersionByIdentityId = new Map(
    versions.filter(item => item.isCurrent).map(item => [item.assetIdentityId, item.id]),
  )

  return {
    mode: 'persisted_asset_library' as const,
    counts: {
      identities: identities.length,
      versions: versions.length,
      occurrences: occurrences.length,
      legacy_links: legacyLinks.length,
    },
    identities: identities.map(item => ({
      id: item.id,
      preview_id: publicIdentityId(item.id),
      drama_id: item.dramaId,
      kind: item.kind,
      canonical_name: item.canonicalName,
      reference_name: item.referenceName || '',
      scope: item.scope,
      description: item.description || '',
      status: item.status,
      metadata_json: parseJsonText(item.metadataJson),
      created_at: item.createdAt,
      updated_at: item.updatedAt,
      deleted_at: item.deletedAt,
    })),
    versions: versions.map(item => ({
      id: item.id,
      preview_id: publicVersionId(item.id),
      asset_identity_id: item.assetIdentityId,
      asset_identity_preview_id: publicIdentityId(item.assetIdentityId),
      label: item.label || '',
      state_name: item.stateName || '',
      prompt: item.prompt || '',
      image_generation_id: item.imageGenerationId || null,
      image_url: item.imageUrl || '',
      local_path: item.localPath || '',
      is_current: !!item.isCurrent,
      metadata_json: parseJsonText(item.metadataJson),
      created_at: item.createdAt,
      updated_at: item.updatedAt,
      deleted_at: item.deletedAt,
    })),
    occurrences: occurrences.map(item => {
      const episode = item.episodeId ? episodeById.get(item.episodeId) : null
      const storyboard = item.storyboardId ? storyboardById.get(item.storyboardId) : null
      const effectiveVersionId = item.assetVersionId || currentVersionByIdentityId.get(item.assetIdentityId) || null
      return {
        id: item.id,
        preview_id: publicOccurrenceId(item.id),
        asset_identity_id: item.assetIdentityId,
        asset_identity_preview_id: publicIdentityId(item.assetIdentityId),
        asset_version_id: effectiveVersionId,
        asset_version_preview_id: effectiveVersionId ? publicVersionId(effectiveVersionId) : null,
        episode_id: item.episodeId || null,
        episode_number: episode?.episodeNumber || null,
        storyboard_id: item.storyboardId || null,
        storyboard_number: storyboard?.storyboardNumber || null,
        role_in_scene: item.roleInScene || '',
        notes: item.notes || '',
        metadata_json: parseJsonText(item.metadataJson),
        created_at: item.createdAt,
        updated_at: item.updatedAt,
        deleted_at: item.deletedAt,
      }
    }),
    legacy_links: legacyLinks.map(item => ({
      id: item.id,
      preview_id: publicLegacyLinkId(item.id),
      asset_identity_id: item.assetIdentityId,
      asset_identity_preview_id: publicIdentityId(item.assetIdentityId),
      legacy_kind: item.legacyKind,
      legacy_id: item.legacyId,
      is_primary: !!item.isPrimary,
      created_at: item.createdAt,
    })),
  }
}

function refreshAssetLibraryOccurrencesFromLegacyWithExecutor(executor: SyncExecutor, dramaId: number) {
  const projection = projectAssetLibrary({ dramaId })
  const projectedLinkByPreviewIdentity = new Map(
    projection.legacy_links.map(link => [link.asset_identity_preview_id, link]),
  )
  const ts = now()

  return (() => {
    const dramaIdentities: AssetIdentityRow[] = executor.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    const dramaIdentityIds = dramaIdentities.map(item => item.id)
    if (!dramaIdentityIds.length) {
      return {
        skipped: true,
        reason: 'asset library has not been synced for this drama',
        occurrences_replaced: 0,
        occurrences_inserted: 0,
      }
    }

    const activeIdentityIds = new Set(
      dramaIdentities.filter(isActiveIdentity).map(item => item.id),
    )
    const legacyLinks: AssetLegacyLinkRow[] = executor.select().from(schema.assetLegacyLinks)
      .where(inArray(schema.assetLegacyLinks.assetIdentityId, dramaIdentityIds)).all()
    const legacyLinkByKey = new Map(legacyLinks.map(link => [`${link.legacyKind}:${link.legacyId}`, link]))
    const versions: AssetVersionRow[] = executor.select().from(schema.assetVersions)
      .where(and(
        inArray(schema.assetVersions.assetIdentityId, dramaIdentityIds),
        isNull(schema.assetVersions.deletedAt),
      )).all()
    const currentVersionByIdentityId = new Map<number, number>()
    for (const identityId of dramaIdentityIds) {
      const matching = versions.filter(item => item.assetIdentityId === identityId)
      const current = matching.find(item => item.isCurrent)
        || matching.sort((a: AssetVersionRow, b: AssetVersionRow) => {
          const updatedDiff = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
          return updatedDiff || Number(b.id) - Number(a.id)
        })[0]
      if (current) currentVersionByIdentityId.set(identityId, current.id)
    }

    const deleted = executor.delete(schema.assetOccurrences)
      .where(inArray(schema.assetOccurrences.assetIdentityId, dramaIdentityIds))
      .run()

    const seenOccurrences = new Set<string>()
    let occurrencesInserted = 0
    for (const occurrence of projection.occurrences) {
      const projectedLink = projectedLinkByPreviewIdentity.get(occurrence.asset_identity_preview_id)
      if (!projectedLink) continue
      const legacyLink = legacyLinkByKey.get(`${projectedLink.legacy_kind}:${projectedLink.legacy_id}`)
      if (!legacyLink || !activeIdentityIds.has(legacyLink.assetIdentityId)) continue

      const dedupeKey = [
        legacyLink.assetIdentityId,
        occurrence.episode_id || '',
        occurrence.storyboard_id || '',
        occurrence.role_in_scene || '',
      ].join(':')
      if (seenOccurrences.has(dedupeKey)) continue
      seenOccurrences.add(dedupeKey)

      executor.insert(schema.assetOccurrences).values(occurrenceValues(
        occurrence,
        legacyLink.assetIdentityId,
        currentVersionByIdentityId.get(legacyLink.assetIdentityId) || null,
        ts,
      )).run()
      occurrencesInserted += 1
    }

    return {
      skipped: false,
      mode: 'legacy_occurrence_refresh' as const,
      drama_id: dramaId,
      occurrences_replaced: Number(deleted.changes || 0),
      occurrences_inserted: occurrencesInserted,
    }
  })()
}

export function refreshAssetLibraryOccurrencesFromLegacy(options: { dramaId: number }) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) {
    return {
      skipped: true,
      reason: 'drama_id is required',
      occurrences_replaced: 0,
      occurrences_inserted: 0,
    }
  }
  if (!getActiveDrama(dramaId)) {
    return {
      skipped: true,
      reason: 'Drama not found',
      occurrences_replaced: 0,
      occurrences_inserted: 0,
    }
  }
  return db.transaction((tx) => refreshAssetLibraryOccurrencesFromLegacyWithExecutor(tx, dramaId))
}

export function refreshAssetLibraryOccurrencesAfterLegacyWrite(options: { dramaId: number }) {
  const dramaId = Number(options.dramaId || 0)
  try {
    const result = refreshAssetLibraryOccurrencesFromLegacy(options)
    if (dramaId) invalidateReferenceResolutionCache({ dramaId })
    return result
  } catch (error: any) {
    if (dramaId) {
      markDramaAssetLibraryStale({
        dramaId,
        reason: 'legacy_occurrence_refresh_failed',
        lastError: error?.message || 'Asset library occurrence refresh failed',
      })
    }
    return {
      skipped: true,
      drama_id: dramaId,
      reason: error?.message || 'Asset library occurrence refresh failed',
      stale_marked: true,
      occurrences_replaced: 0,
      occurrences_inserted: 0,
    }
  }
}

export function syncAssetLibraryAfterLegacyWrite(options: { dramaId: number }) {
  const dramaId = Number(options.dramaId || 0)
  const config = resolveAssetLibraryWriteBridgeConfig()
  if (!dramaId) {
    return {
      skipped: true,
      reason: config.reason,
      mode: config.mode,
    }
  }

  const shouldMaintainExistingLibrary = !config.enabled && hasPersistedAssetLibraryForDrama(dramaId)

  try {
    return {
      skipped: false,
      mode: config.enabled
        ? config.mode
        : shouldMaintainExistingLibrary
          ? 'existing_library_maintenance'
          : 'automatic_library_maintenance',
      result: syncAssetLibraryFromLegacy({ dramaId }),
    }
  } catch (error: any) {
    markDramaAssetLibraryStale({
      dramaId,
      reason: 'legacy_projection_sync_failed',
      lastError: error.message || 'Asset library maintenance sync failed',
    })
    if (config.transactional) throw error
    return {
      skipped: true,
      mode: config.enabled
        ? config.mode
        : shouldMaintainExistingLibrary
          ? 'existing_library_maintenance'
          : 'automatic_library_maintenance',
      reason: error.message || 'Asset library maintenance sync failed',
      stale_marked: true,
      warnings: config.warnings,
    }
  }
}
