import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { assertUniqueReferenceName, type ReferenceAssetKind } from './asset-reference-names.js'
import { syncAssetLibraryFromLegacy } from './asset-library-sync.js'
import { getActiveDrama, requireActiveDrama } from './production-guards.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from './asset-visual-invalidation.js'
import { invalidateReferenceResolutionCache } from './asset-reference-cache.js'
import {
  createCanonicalCharacterAsset,
  createCanonicalPropAsset,
  createCanonicalSceneAsset,
  linkCanonicalCharacterToEpisode,
  linkCanonicalPropToEpisode,
  linkCanonicalSceneToEpisode,
  unlinkCanonicalCharacterFromEpisode,
  unlinkCanonicalPropFromEpisode,
  unlinkCanonicalSceneFromEpisode,
} from './canonical-asset-service.js'

type AssetLibraryKind = 'character' | 'scene' | 'prop' | 'custom_reference'
type AssetLibraryScope = 'episode' | 'global'
type AliasCandidateStatus = 'pending' | 'accepted' | 'rejected'
type TxExecutor = any

function parseJsonText(value: unknown) {
  const raw = String(value ?? '').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

function jsonText(value: unknown) {
  return JSON.stringify(value ?? {})
}

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizeEpisodeIds(value: unknown) {
  const list = Array.isArray(value) ? value : [value]
  return [...new Set(list.map((item) => Number(item || 0)).filter((item) => Number.isFinite(item) && item > 0))]
}

function pendingEpisodeIds(record: Record<string, unknown>) {
  const explicit = normalizeEpisodeIds(record.affected_episode_ids || record.affectedEpisodeIds || record.episode_ids || record.episodeIds)
  if (explicit.length) return explicit
  const fallback = Number(record.episode_id || record.episodeId || 0)
  return fallback > 0 ? [fallback] : []
}

function replacePendingEpisodeIds(record: Record<string, unknown>, episodeIds: number[]) {
  return {
    ...record,
    episode_id: episodeIds[episodeIds.length - 1] || null,
    affected_episode_ids: episodeIds,
  } as Record<string, unknown>
}

function normalizeScope(scope: unknown): AssetLibraryScope {
  return scope === 'global' ? 'global' : 'episode'
}

function normalizeAliasStatus(status: unknown): AliasCandidateStatus {
  if (status === 'accepted' || status === 'rejected') return status
  if (status === 'pending') return 'pending'
  throw new Error('alias status must be accepted or rejected')
}

function isConfirmedSameVisualAsset(value: unknown) {
  return value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true'
}

function assertSameVisualAssetConfirmed(value: unknown) {
  if (isConfirmedSameVisualAsset(value)) return
  throw new Error('请先确认合并对象是同一生产形象、空间或物件版本；同名但外观不同不能合并')
}

function activeIdentity(identity: typeof schema.assetIdentities.$inferSelect | undefined | null) {
  return !!identity && !identity.deletedAt && identity.status !== 'archived'
}

function getIdentityOrThrow(assetIdentityId: number, executor: TxExecutor = db) {
  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, assetIdentityId)).all()
  if (!activeIdentity(identity)) throw new Error('Asset identity not found')
  if (!getActiveDrama(identity.dramaId)) throw new Error('Asset identity not found')
  return identity
}

function identityIdForLegacyAsset(options: {
  dramaId: number
  kind: AssetLibraryKind
  legacyId: number
}, executor: TxExecutor = db) {
  const dramaId = Number(options.dramaId || 0)
  const legacyId = Number(options.legacyId || 0)
  if (!dramaId || !legacyId) return 0
  const [link] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, options.kind),
      eq(schema.assetLegacyLinks.legacyId, legacyId),
    )).all()
  if (!link) return 0
  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, link.assetIdentityId)).all()
  if (!activeIdentity(identity) || identity.dramaId !== dramaId || identity.kind !== options.kind) return 0
  return identity.id
}

function listLinksForIdentity(assetIdentityId: number) {
  return db.select().from(schema.assetLegacyLinks)
    .where(eq(schema.assetLegacyLinks.assetIdentityId, assetIdentityId)).all()
}

function listVersionsForIdentity(assetIdentityId: number) {
  return db.select().from(schema.assetVersions)
    .where(and(
      eq(schema.assetVersions.assetIdentityId, assetIdentityId),
      isNull(schema.assetVersions.deletedAt),
    )).all()
}

function listOccurrencesForIdentity(assetIdentityId: number) {
  return db.select().from(schema.assetOccurrences)
    .where(and(
      eq(schema.assetOccurrences.assetIdentityId, assetIdentityId),
      isNull(schema.assetOccurrences.deletedAt),
    )).all()
}

function identityKindLabel(kind: AssetLibraryKind) {
  const map: Record<AssetLibraryKind, string> = {
    character: '角色',
    scene: '场景',
    prop: '道具',
    custom_reference: '自定义参考',
  }
  return map[kind] || kind
}

function mergePreviewName(identity: typeof schema.assetIdentities.$inferSelect) {
  return compact(identity.canonicalName || identity.referenceName || `资产 #${identity.id}`, 120)
}

function identityAliases(metadata: Record<string, unknown>) {
  const aliases = Array.isArray(metadata.aliases) ? metadata.aliases : []
  return [...new Set(aliases.map(item => compact(item, 120)).filter(Boolean))]
}

function aliasCandidateRecords(metadata: Record<string, unknown>) {
  const records = Array.isArray(metadata.alias_candidates) ? metadata.alias_candidates : []
  return records
    .map((item) => {
      const record = item && typeof item === 'object' ? item as Record<string, unknown> : {}
      const aliasName = compact(record.alias_name || record.aliasName, 120)
      if (!aliasName) return null
      const status = record.status === 'accepted' || record.status === 'rejected' ? record.status : 'pending'
      return {
        ...record,
        alias_name: aliasName,
        status,
      }
    })
    .filter(Boolean) as Array<Record<string, unknown> & { alias_name: string; status: AliasCandidateStatus }>
}

function normalizeConfidence(value: unknown) {
  if (value === null || value === undefined || value === '') return null
  const confidence = Number(value)
  if (!Number.isFinite(confidence)) return null
  return Math.max(0, Math.min(1, confidence))
}

function primaryLegacyIdForIdentity(assetIdentityId: number, kind: AssetLibraryKind) {
  const links = listLinksForIdentity(assetIdentityId)
    .filter(link => link.legacyKind === kind)
  if (!links.length) return null
  return (links.find(link => !!link.isPrimary) || links[0])?.legacyId || null
}

function upsertAliasCandidate(
  candidates: Array<Record<string, unknown> & { alias_name: string; status: AliasCandidateStatus }>,
  record: Record<string, unknown> & { alias_name: string; status: AliasCandidateStatus },
) {
  const next = candidates.filter(item => item.alias_name !== record.alias_name)
  next.push(record)
  return next
}

function aliasPayload(assetIdentityId: number, metadata: Record<string, unknown>) {
  return {
    asset_identity_id: assetIdentityId,
    aliases: identityAliases(metadata),
    alias_candidates: aliasCandidateRecords(metadata),
  }
}

function pendingConflictRecords(
  metadata: Record<string, unknown>,
  options?: { episodeId?: number | null }
) {
  const episodeId = Number(options?.episodeId || 0) || 0
  return aliasCandidateRecords(metadata).filter((record) => {
    if (record.status !== 'pending') return false
    if (!episodeId) return true
    return pendingEpisodeIds(record).includes(episodeId)
  })
}

function primaryReferenceName(identity: typeof schema.assetIdentities.$inferSelect) {
  return compact(identity.referenceName || identity.canonicalName, 120)
}

function uniqueSplitName(options: {
  dramaId: number
  kind: AssetLibraryKind
  baseName: string
}) {
  const baseName = compact(options.baseName, 120) || '新资产'
  const suffixBase = `${baseName}(新资产)`
  for (let index = 0; index < 100; index++) {
    const candidate = index === 0 ? suffixBase : `${suffixBase}${index + 1}`
    try {
      assertUniqueReferenceName({
        dramaId: options.dramaId,
        refName: candidate,
        kind: options.kind as ReferenceAssetKind,
      })
      return candidate
    } catch {}
  }
  throw new Error('无法生成可用的新资产名称')
}

function linkedLegacyIdsForIdentityByKind(assetIdentityId: number, kind: AssetLibraryKind) {
  return [
    ...new Set(
      listLinksForIdentity(assetIdentityId)
        .filter((link) => link.legacyKind === kind)
        .map((link) => link.legacyId)
        .filter(Boolean),
    ),
  ]
}

function shouldRetainEpisodeBindingForSplit(options: {
  kind: AssetLibraryKind
  assetIdentityId: number
  episodeId: number
}) {
  const episodeId = Number(options.episodeId || 0)
  if (!episodeId) return false
  const storyboardIds = db.select({ id: schema.storyboards.id }).from(schema.storyboards)
    .where(and(
      eq(schema.storyboards.episodeId, episodeId),
      isNull(schema.storyboards.deletedAt),
    ))
    .all()
    .map((row) => row.id)
  if (!storyboardIds.length) return false
  const linkedLegacyIds = linkedLegacyIdsForIdentityByKind(options.assetIdentityId, options.kind)
  if (!linkedLegacyIds.length) return false
  if (options.kind === 'character') {
    return db.select({ storyboardId: schema.storyboardCharacters.storyboardId }).from(schema.storyboardCharacters)
      .where(and(
        inArray(schema.storyboardCharacters.storyboardId, storyboardIds),
        inArray(schema.storyboardCharacters.characterId, linkedLegacyIds),
      ))
      .all()
      .length > 0
  }
  if (options.kind === 'scene') {
    return db.select({ id: schema.storyboards.id }).from(schema.storyboards)
      .where(and(
        inArray(schema.storyboards.id, storyboardIds),
        inArray(schema.storyboards.sceneId, linkedLegacyIds),
      ))
      .all()
      .length > 0
  }
  return db.select({ storyboardId: schema.storyboardProps.storyboardId }).from(schema.storyboardProps)
    .where(and(
      inArray(schema.storyboardProps.storyboardId, storyboardIds),
      inArray(schema.storyboardProps.propId, linkedLegacyIds),
    ))
    .all()
    .length > 0
}

export function updateAssetLibraryIdentityScope(options: {
  assetIdentityId: number
  scope: AssetLibraryScope
}) {
  const assetIdentityId = Number(options.assetIdentityId || 0)
  if (!assetIdentityId) throw new Error('asset_identity_id is required')
  const scope = normalizeScope(options.scope)
  const identity = getIdentityOrThrow(assetIdentityId)
  const metadata = parseJsonText(identity.metadataJson)
  const ts = now()

  db.update(schema.assetIdentities)
    .set({
      scope,
      metadataJson: jsonText({
        ...metadata,
        manual_scope: scope,
        manual_scope_updated_at: ts,
      }),
      updatedAt: ts,
    })
    .where(eq(schema.assetIdentities.id, assetIdentityId))
    .run()

  invalidateReferenceResolutionCache({ dramaId: identity.dramaId })
  return {
    asset_identity_id: assetIdentityId,
    previous_scope: identity.scope,
    scope,
  }
}

export function recordAssetLibraryAliasCandidate(options: {
  assetIdentityId: number
  aliasName: string
  source?: unknown
  episodeId?: unknown
  confidence?: unknown
}) {
  const assetIdentityId = Number(options.assetIdentityId || 0)
  if (!assetIdentityId) throw new Error('asset_identity_id is required')
  const aliasName = compact(options.aliasName, 120)
  if (!aliasName) throw new Error('alias_name is required')

  const identity = getIdentityOrThrow(assetIdentityId)
  if ([identity.canonicalName, identity.referenceName].map(value => compact(value, 120)).includes(aliasName)) {
    throw new Error('Alias already matches this asset name')
  }

  const metadata = parseJsonText(identity.metadataJson) as Record<string, unknown>
  const candidates = aliasCandidateRecords(metadata)
  const existing = candidates.find(item => item.alias_name === aliasName)
  const ts = now()
  const nextEpisodeIds = [
    ...new Set([
      ...pendingEpisodeIds(existing || {}),
      ...normalizeEpisodeIds(options.episodeId),
    ]),
  ]
  const nextRecord = {
    ...replacePendingEpisodeIds(existing || {}, nextEpisodeIds),
    alias_name: aliasName,
    status: 'pending' as const,
    source: compact(options.source ?? existing?.source ?? 'ai_extraction', 80) || 'ai_extraction',
    confidence: normalizeConfidence(options.confidence ?? existing?.confidence),
    created_at: existing?.created_at || ts,
    updated_at: ts,
  }
  const nextMetadata = {
    ...metadata,
    alias_candidates: upsertAliasCandidate(candidates, nextRecord),
    alias_candidate_updated_at: ts,
  }

  db.update(schema.assetIdentities)
    .set({
      metadataJson: jsonText(nextMetadata),
      updatedAt: ts,
    })
    .where(eq(schema.assetIdentities.id, assetIdentityId))
    .run()

  invalidateReferenceResolutionCache({ dramaId: identity.dramaId })
  return aliasPayload(assetIdentityId, nextMetadata)
}

export function resolveAssetLibraryAliasCandidate(options: {
  assetIdentityId: number
  aliasName: string
  status: AliasCandidateStatus
}) {
  const assetIdentityId = Number(options.assetIdentityId || 0)
  if (!assetIdentityId) throw new Error('asset_identity_id is required')
  const aliasName = compact(options.aliasName, 120)
  if (!aliasName) throw new Error('alias_name is required')
  const status = normalizeAliasStatus(options.status)
  if (status === 'pending') throw new Error('alias status must be accepted or rejected')

  const identity = getIdentityOrThrow(assetIdentityId)
  const kind = identity.kind as AssetLibraryKind
  if (!['character', 'scene', 'prop', 'custom_reference'].includes(kind)) throw new Error('Invalid asset kind')
  if ([identity.canonicalName, identity.referenceName].map(value => compact(value, 120)).includes(aliasName)) {
    throw new Error('Alias already matches this asset name')
  }

  if (status === 'accepted') {
    assertUniqueReferenceName({
      dramaId: identity.dramaId,
      refName: aliasName,
      kind: kind as ReferenceAssetKind,
      excludeId: primaryLegacyIdForIdentity(assetIdentityId, kind),
    })
  }

  const metadata = parseJsonText(identity.metadataJson) as Record<string, unknown>
  const candidates = aliasCandidateRecords(metadata)
  const existing = candidates.find(item => item.alias_name === aliasName)
  const ts = now()
  const nextAliases = status === 'accepted'
    ? [...new Set([...identityAliases(metadata), aliasName])]
    : identityAliases(metadata).filter(item => item !== aliasName)
  const nextRecord = {
    ...replacePendingEpisodeIds(existing || {}, pendingEpisodeIds(existing || {})),
    alias_name: aliasName,
    status,
    source: compact(existing?.source || 'ai_extraction', 80) || 'ai_extraction',
    confidence: normalizeConfidence(existing?.confidence),
    created_at: existing?.created_at || ts,
    updated_at: ts,
    resolved_at: ts,
  }
  const nextMetadata = {
    ...metadata,
    aliases: nextAliases,
    alias_candidates: upsertAliasCandidate(candidates, nextRecord),
    alias_candidate_updated_at: ts,
  }

  db.update(schema.assetIdentities)
    .set({
      metadataJson: jsonText(nextMetadata),
      updatedAt: ts,
    })
    .where(eq(schema.assetIdentities.id, assetIdentityId))
    .run()

  invalidateReferenceResolutionCache({ dramaId: identity.dramaId })
  return aliasPayload(assetIdentityId, nextMetadata)
}

export function acceptAssetLibraryAliasForLegacyAsset(options: {
  dramaId: number
  kind: AssetLibraryKind
  legacyId: number
  aliasName: string
  source?: unknown
  episodeId?: unknown
}) {
  const dramaId = Number(options.dramaId || 0)
  const legacyId = Number(options.legacyId || 0)
  const aliasName = compact(options.aliasName, 120)
  const kind = options.kind
  if (!dramaId) throw new Error('drama_id is required')
  if (!['character', 'scene', 'prop', 'custom_reference'].includes(kind)) throw new Error('Invalid asset kind')
  if (!legacyId) throw new Error('legacy_id is required')
  if (!aliasName) throw new Error('alias_name is required')

  const assetIdentityId = identityIdForLegacyAsset({ dramaId, kind, legacyId })
  if (!assetIdentityId) throw new Error('Asset identity not found')
  const identity = getIdentityOrThrow(assetIdentityId)
  if (identity.dramaId !== dramaId || identity.kind !== kind) throw new Error('Asset identity not found')
  if ([identity.canonicalName, identity.referenceName].map(value => compact(value, 120)).includes(aliasName)) {
    return aliasPayload(assetIdentityId, parseJsonText(identity.metadataJson) as Record<string, unknown>)
  }

  assertUniqueReferenceName({
    dramaId,
    refName: aliasName,
    kind: kind as ReferenceAssetKind,
    excludeId: primaryLegacyIdForIdentity(assetIdentityId, kind),
  })

  const metadata = parseJsonText(identity.metadataJson) as Record<string, unknown>
  const candidates = aliasCandidateRecords(metadata)
  const existing = candidates.find(item => item.alias_name === aliasName)
  const ts = now()
  const nextAliases = [...new Set([...identityAliases(metadata), aliasName])]
  const nextRecord = {
    ...replacePendingEpisodeIds(existing || {}, [
      ...new Set([
        ...pendingEpisodeIds(existing || {}),
        ...normalizeEpisodeIds(options.episodeId),
      ]),
    ]),
    alias_name: aliasName,
    status: 'accepted' as const,
    source: compact(options.source ?? existing?.source ?? 'manual_rename', 80) || 'manual_rename',
    confidence: normalizeConfidence(existing?.confidence),
    created_at: existing?.created_at || ts,
    updated_at: ts,
    resolved_at: ts,
  }
  const nextMetadata = {
    ...metadata,
    aliases: nextAliases,
    alias_candidates: upsertAliasCandidate(candidates, nextRecord),
    alias_candidate_updated_at: ts,
  }

  db.update(schema.assetIdentities)
    .set({
      metadataJson: jsonText(nextMetadata),
      updatedAt: ts,
    })
    .where(eq(schema.assetIdentities.id, assetIdentityId))
    .run()

  invalidateReferenceResolutionCache({ dramaId })
  return aliasPayload(assetIdentityId, nextMetadata)
}

export function recordAssetLibraryPendingConflict(options: {
  dramaId: number
  kind: AssetLibraryKind
  legacyId: number
  candidateName: string
  episodeId?: unknown
  reason?: unknown
  evidence?: Record<string, unknown>
  executor?: TxExecutor
}) {
  const executor = options.executor || db
  const dramaId = Number(options.dramaId || 0)
  const legacyId = Number(options.legacyId || 0)
  const kind = options.kind
  const candidateName = compact(options.candidateName, 120)
  if (!dramaId) throw new Error('drama_id is required')
  if (!['character', 'scene', 'prop', 'custom_reference'].includes(kind)) throw new Error('Invalid asset kind')
  if (!legacyId) throw new Error('legacy_id is required')
  if (!candidateName) throw new Error('candidate_name is required')

  const assetIdentityId = identityIdForLegacyAsset({ dramaId, kind, legacyId }, executor)
  if (!assetIdentityId) throw new Error('Asset identity not found')
  const identity = getIdentityOrThrow(assetIdentityId, executor)
  if (identity.dramaId !== dramaId || identity.kind !== kind) throw new Error('Asset identity not found')

  const metadata = parseJsonText(identity.metadataJson) as Record<string, unknown>
  const candidates = aliasCandidateRecords(metadata)
  const existing = candidates.find(item => item.alias_name === candidateName)
  const ts = now()
  const nextEpisodeIds = [
    ...new Set([
      ...pendingEpisodeIds(existing || {}),
      ...normalizeEpisodeIds(options.episodeId),
    ]),
  ]
  const nextRecord = {
    ...replacePendingEpisodeIds(existing || {}, nextEpisodeIds),
    alias_name: candidateName,
    status: 'pending' as const,
    source: 'ai_extraction_conflict',
    confidence: null,
    conflict_reason: compact(options.reason || 'same_or_near_name_visual_conflict', 200),
    evidence: options.evidence || {},
    created_at: existing?.created_at || ts,
    updated_at: ts,
  }
  const nextMetadata = {
    ...metadata,
    alias_candidates: upsertAliasCandidate(candidates, nextRecord),
    alias_candidate_updated_at: ts,
  }

  executor.update(schema.assetIdentities)
    .set({
      metadataJson: jsonText(nextMetadata),
      updatedAt: ts,
    })
    .where(eq(schema.assetIdentities.id, assetIdentityId))
    .run()

  return aliasPayload(assetIdentityId, nextMetadata)
}

function buildSplitAssetFromPendingConflict(options: {
  kind: AssetLibraryKind
  dramaId: number
  episodeId: number
  identity: typeof schema.assetIdentities.$inferSelect
  candidateName: string
  evidence: Record<string, unknown>
  nameOverride?: unknown
}) {
  const requestedName = compact(options.nameOverride, 120)
  const splitName = requestedName || uniqueSplitName({
    dramaId: options.dramaId,
    kind: options.kind,
    baseName: compact(options.evidence.incoming_name || options.candidateName, 120) || primaryReferenceName(options.identity),
  })
  if (options.kind === 'character') {
    return createCanonicalCharacterAsset({
      dramaId: options.dramaId,
      episodeId: options.episodeId,
      name: splitName,
      role: compact(options.evidence.incoming_role, 120),
      description: compact(options.evidence.incoming_description, 2000),
      appearance: compact(options.evidence.incoming_appearance, 2000),
      personality: compact(options.evidence.incoming_personality, 2000),
      isGlobal: false,
      isCustom: false,
      source: 'pending_split',
    })
  }
  if (options.kind === 'scene') {
    return createCanonicalSceneAsset({
      dramaId: options.dramaId,
      episodeId: options.episodeId,
      location: splitName,
      time: compact(options.evidence.incoming_time, 120),
      prompt: compact(options.evidence.incoming_prompt, 4000) || splitName,
      isCustom: false,
      source: 'pending_split',
    })
  }
  return createCanonicalPropAsset({
    dramaId: options.dramaId,
    episodeId: options.episodeId,
    name: splitName,
    type: compact(options.evidence.incoming_type, 120),
    description: compact(options.evidence.incoming_description, 2000),
    prompt: compact(options.evidence.incoming_prompt, 4000) || splitName,
    isGlobal: false,
    isCustom: false,
    source: 'pending_split',
  })
}

function ensureEpisodeLinkForIdentity(options: {
  kind: AssetLibraryKind
  legacyId: number
  episodeId: number
}) {
  if (options.kind === 'character') {
    linkCanonicalCharacterToEpisode({ characterId: options.legacyId, episodeId: options.episodeId, source: 'pending_keep_existing' })
    return
  }
  if (options.kind === 'scene') {
    linkCanonicalSceneToEpisode({ sceneId: options.legacyId, episodeId: options.episodeId, source: 'pending_keep_existing' })
    return
  }
  linkCanonicalPropToEpisode({ propId: options.legacyId, episodeId: options.episodeId, source: 'pending_keep_existing' })
}

function maybeUnlinkIdentityFromEpisodeAfterSplit(options: {
  kind: AssetLibraryKind
  legacyId: number
  episodeId: number
  assetIdentityId: number
}) {
  if (shouldRetainEpisodeBindingForSplit({
    kind: options.kind,
    episodeId: options.episodeId,
    assetIdentityId: options.assetIdentityId,
  })) {
    return true
  }
  if (options.kind === 'character') {
    unlinkCanonicalCharacterFromEpisode({ characterId: options.legacyId, episodeId: options.episodeId })
    return false
  }
  if (options.kind === 'scene') {
    unlinkCanonicalSceneFromEpisode({ sceneId: options.legacyId, episodeId: options.episodeId })
    return false
  }
  unlinkCanonicalPropFromEpisode({ propId: options.legacyId, episodeId: options.episodeId })
  return false
}

export function resolveEpisodePendingAssetConflict(options: {
  dramaId: number
  episodeId: number
  kind: AssetLibraryKind
  legacyId: number
  candidateName: string
  action: 'keep_existing' | 'split_new'
  name?: string
}) {
  const dramaId = Number(options.dramaId || 0)
  const episodeId = Number(options.episodeId || 0)
  const legacyId = Number(options.legacyId || 0)
  const kind = options.kind
  const candidateName = compact(options.candidateName, 120)
  const action = options.action
  if (!dramaId) throw new Error('drama_id is required')
  if (!episodeId) throw new Error('episode_id is required')
  if (!legacyId) throw new Error('legacy_id is required')
  if (!['character', 'scene', 'prop'].includes(kind)) throw new Error('Invalid asset kind')
  if (!candidateName) throw new Error('candidate_name is required')
  if (action !== 'keep_existing' && action !== 'split_new') throw new Error('Invalid pending action')
  requireActiveDrama(dramaId)

  const assetIdentityId = identityIdForLegacyAsset({ dramaId, kind, legacyId })
  if (!assetIdentityId) throw new Error('Asset identity not found')
  const identity = getIdentityOrThrow(assetIdentityId)
  if (identity.dramaId !== dramaId || identity.kind !== kind) throw new Error('Asset identity not found')

  const metadata = parseJsonText(identity.metadataJson) as Record<string, unknown>
  const candidates = aliasCandidateRecords(metadata)
  const existing = candidates.find((item) => item.alias_name === candidateName && item.status === 'pending')
  if (!existing) throw new Error('Pending conflict not found')
  const impactedEpisodes = pendingEpisodeIds(existing)
  if (!impactedEpisodes.includes(episodeId)) throw new Error('Pending conflict does not affect this episode')

  const remainingEpisodeIds = impactedEpisodes.filter((item) => item !== episodeId)
  const ts = now()
  const isAliasCandidate = ![identity.canonicalName, identity.referenceName]
    .map((value) => compact(value, 120))
    .includes(candidateName)

  ensureEpisodeLinkForIdentity({ kind, legacyId, episodeId })

  let splitAssetId: number | null = null
  let retainedExistingBinding = false
  if (action === 'split_new') {
    const created = buildSplitAssetFromPendingConflict({
      kind,
      dramaId,
      episodeId,
      identity,
      candidateName,
      evidence: (existing.evidence as Record<string, unknown>) || {},
      nameOverride: options.name,
    }) as { id?: number }
    splitAssetId = Number(created?.id || 0) || null
    retainedExistingBinding = maybeUnlinkIdentityFromEpisodeAfterSplit({
      kind,
      legacyId,
      episodeId,
      assetIdentityId,
    })
  }

  const nextAliases = action === 'keep_existing' && isAliasCandidate
    ? [...new Set([...identityAliases(metadata), candidateName])]
    : identityAliases(metadata)
  const resolvedRecordBase: Record<string, unknown> & { alias_name: string; status: AliasCandidateStatus } = {
    ...existing,
    alias_name: candidateName,
    status: remainingEpisodeIds.length ? 'pending' : (action === 'keep_existing' ? 'accepted' : 'rejected'),
    updated_at: ts,
    resolved_at: remainingEpisodeIds.length ? existing.resolved_at : ts,
  }
  const nextRecord: Record<string, unknown> & { alias_name: string; status: AliasCandidateStatus } = {
    ...replacePendingEpisodeIds(resolvedRecordBase, remainingEpisodeIds),
    alias_name: candidateName,
    status: resolvedRecordBase.status,
  }
  const nextMetadata = {
    ...metadata,
    aliases: nextAliases,
    alias_candidates: upsertAliasCandidate(candidates, nextRecord),
    alias_candidate_updated_at: ts,
  }

  db.update(schema.assetIdentities)
    .set({
      metadataJson: jsonText(nextMetadata),
      updatedAt: ts,
    })
    .where(eq(schema.assetIdentities.id, assetIdentityId))
    .run()

  invalidateReferenceResolutionCache({ dramaId, episodeId })
  return {
    asset_identity_id: assetIdentityId,
    action,
    candidate_name: candidateName,
    remaining_episode_ids: remainingEpisodeIds,
    aliases: nextAliases,
    split_asset_id: splitAssetId,
    retained_existing_binding: retainedExistingBinding,
  }
}

export function previewAssetLibraryMerge(options: {
  dramaId: number
  sourceIdentityId: number
  targetIdentityId: number
}) {
  const dramaId = Number(options.dramaId || 0)
  const sourceIdentityId = Number(options.sourceIdentityId || 0)
  const targetIdentityId = Number(options.targetIdentityId || 0)
  if (!dramaId) throw new Error('drama_id is required')
  if (!sourceIdentityId || !targetIdentityId) throw new Error('source_identity_id and target_identity_id are required')
  if (sourceIdentityId === targetIdentityId) throw new Error('Cannot merge an identity into itself')

  const source = getIdentityOrThrow(sourceIdentityId)
  const target = getIdentityOrThrow(targetIdentityId)
  if (source.dramaId !== dramaId || target.dramaId !== dramaId) {
    throw new Error('Source and target must belong to the same drama')
  }
  if (source.kind !== target.kind) {
    throw new Error('Only same-kind asset identities can be merged')
  }

  const sourceVersions = listVersionsForIdentity(sourceIdentityId)
  const targetVersions = listVersionsForIdentity(targetIdentityId)
  const sourceOccurrences = listOccurrencesForIdentity(sourceIdentityId)
  const targetOccurrences = listOccurrencesForIdentity(targetIdentityId)
  const sourceLinks = listLinksForIdentity(sourceIdentityId)
  const targetLinks = listLinksForIdentity(targetIdentityId)

  const targetCurrentVersion = targetVersions.find(item => item.isCurrent) || null
  const sourceCurrentVersion = sourceVersions.find(item => item.isCurrent) || null
  const targetEpisodes = new Set(targetOccurrences.map(item => item.episodeId).filter(Boolean))
  const sourceEpisodes = new Set(sourceOccurrences.map(item => item.episodeId).filter(Boolean))

  return {
    drama_id: dramaId,
    source_identity: {
      id: source.id,
      kind: source.kind,
      name: mergePreviewName(source),
      scope: source.scope,
      current_version_id: sourceCurrentVersion?.id || null,
      legacy_links: sourceLinks.map(item => ({ id: item.id, legacy_kind: item.legacyKind, legacy_id: item.legacyId })),
      versions: sourceVersions.length,
      occurrences: sourceOccurrences.length,
      episode_count: sourceEpisodes.size,
    },
    target_identity: {
      id: target.id,
      kind: target.kind,
      name: mergePreviewName(target),
      scope: target.scope,
      current_version_id: targetCurrentVersion?.id || null,
      legacy_links: targetLinks.map(item => ({ id: item.id, legacy_kind: item.legacyKind, legacy_id: item.legacyId })),
      versions: targetVersions.length,
      occurrences: targetOccurrences.length,
      episode_count: targetEpisodes.size,
    },
    effect_preview: {
      merged_scope: target.scope === 'global' || source.scope === 'global' ? 'global' : 'episode',
      move_legacy_links: sourceLinks.length,
      move_occurrences: sourceOccurrences.length,
      archive_source_identity: true,
      source_current_version_becomes_current: !targetCurrentVersion && !!sourceCurrentVersion,
      duplicate_image_generation_ids: sourceVersions
        .filter(sourceVersion => sourceVersion.imageGenerationId)
        .map(sourceVersion => sourceVersion.imageGenerationId)
        .filter((id, index, arr) => arr.indexOf(id) === index)
        .filter(id => targetVersions.some(targetVersion => targetVersion.imageGenerationId === id)),
    },
    constraints: [
      '不会自动合并；必须显式确认后才会改 asset_legacy_links 和 asset_occurrences。',
      '不会删除旧主流程表，也不会切换旧主流程读取。',
      '仅允许同 drama、同 kind 的资产身份合并。',
      '仅允许合并同一个生产资产版本；同名但形象、状态、年龄阶段、空间状态或道具外观不同的对象不能合并。',
    ],
  }
}

export function mergeAssetLibraryIdentity(options: {
  dramaId: number
  sourceIdentityId: number
  targetIdentityId: number
  confirmedSameVisualAsset?: unknown
}) {
  const dramaId = Number(options.dramaId || 0)
  const sourceIdentityId = Number(options.sourceIdentityId || 0)
  const targetIdentityId = Number(options.targetIdentityId || 0)
  const preview = previewAssetLibraryMerge({ dramaId, sourceIdentityId, targetIdentityId })
  assertSameVisualAssetConfirmed(options.confirmedSameVisualAsset)
  const ts = now()
  const kind = preview.source_identity.kind as AssetLibraryKind
  const affectedLegacyIds = [...new Set([
    ...listLinksForIdentity(sourceIdentityId),
    ...listLinksForIdentity(targetIdentityId),
  ]
    .filter(link => link.legacyKind === kind)
    .map(link => link.legacyId)
    .filter(Boolean))]

  const result = db.transaction((tx) => {
    const sourceVersions = tx.select().from(schema.assetVersions)
      .where(and(
        eq(schema.assetVersions.assetIdentityId, sourceIdentityId),
        isNull(schema.assetVersions.deletedAt),
      )).all()
    const targetVersions = tx.select().from(schema.assetVersions)
      .where(and(
        eq(schema.assetVersions.assetIdentityId, targetIdentityId),
        isNull(schema.assetVersions.deletedAt),
      )).all()
    const targetCurrentVersion = targetVersions.find(item => item.isCurrent) || null

    tx.update(schema.assetLegacyLinks)
      .set({ assetIdentityId: targetIdentityId, isPrimary: false })
      .where(eq(schema.assetLegacyLinks.assetIdentityId, sourceIdentityId))
      .run()

    tx.update(schema.assetOccurrences)
      .set({ assetIdentityId: targetIdentityId, updatedAt: ts })
      .where(eq(schema.assetOccurrences.assetIdentityId, sourceIdentityId))
      .run()

    for (const version of sourceVersions) {
      const duplicate = version.imageGenerationId
        ? targetVersions.find(item => item.imageGenerationId === version.imageGenerationId)
        : targetVersions.find(item =>
          compact(item.label, 120) === compact(version.label, 120)
          && compact(item.localPath, 1000) === compact(version.localPath, 1000),
        )

      if (duplicate) {
        tx.update(schema.assetOccurrences)
          .set({ assetVersionId: duplicate.id, updatedAt: ts })
          .where(eq(schema.assetOccurrences.assetVersionId, version.id))
          .run()

        tx.update(schema.assetVersions)
          .set({
            deletedAt: ts,
            isCurrent: false,
            updatedAt: ts,
            metadataJson: jsonText({
              ...parseJsonText(version.metadataJson),
              merged_into_version_id: duplicate.id,
              merged_at: ts,
            }),
          })
          .where(eq(schema.assetVersions.id, version.id))
          .run()
        continue
      }

      tx.update(schema.assetVersions)
        .set({
          assetIdentityId: targetIdentityId,
          isCurrent: !targetCurrentVersion && !!version.isCurrent,
          updatedAt: ts,
        })
        .where(eq(schema.assetVersions.id, version.id))
        .run()
    }

    const [sourceIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, sourceIdentityId)).all()
    const [targetIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, targetIdentityId)).all()
    const targetMetadata = parseJsonText(targetIdentity?.metadataJson)

    tx.update(schema.assetIdentities)
      .set({
        scope: preview.effect_preview.merged_scope,
        metadataJson: jsonText({
          ...targetMetadata,
          merged_from_identity_ids: [
            ...(Array.isArray(targetMetadata.merged_from_identity_ids) ? targetMetadata.merged_from_identity_ids : []),
            sourceIdentityId,
          ].filter((value, index, arr) => arr.indexOf(value) === index),
          merge_updated_at: ts,
        }),
        updatedAt: ts,
      })
      .where(eq(schema.assetIdentities.id, targetIdentityId))
      .run()

    tx.update(schema.assetIdentities)
      .set({
        status: 'archived',
        deletedAt: ts,
        updatedAt: ts,
        metadataJson: jsonText({
          ...parseJsonText(sourceIdentity?.metadataJson),
          merged_into_identity_id: targetIdentityId,
          merged_at: ts,
        }),
      })
      .where(eq(schema.assetIdentities.id, sourceIdentityId))
      .run()

    const targetLinks = tx.select().from(schema.assetLegacyLinks)
      .where(eq(schema.assetLegacyLinks.assetIdentityId, targetIdentityId)).all()
    const groupedPrimary = new Map<AssetLibraryKind, typeof schema.assetLegacyLinks.$inferSelect[]>()
    for (const link of targetLinks) {
      if (!link.isPrimary) continue
      const kind = link.legacyKind as AssetLibraryKind
      const list = groupedPrimary.get(kind) || []
      list.push(link)
      groupedPrimary.set(kind, list)
    }

    for (const links of groupedPrimary.values()) {
      if (links.length <= 1) continue
      const keep = links.sort((a, b) => a.id - b.id)[0]
      const demoteIds = links.filter(item => item.id !== keep.id).map(item => item.id)
      if (!demoteIds.length) continue
      tx.update(schema.assetLegacyLinks)
        .set({ isPrimary: false })
        .where(inArray(schema.assetLegacyLinks.id, demoteIds))
        .run()
    }

    return {
      moved_legacy_links: preview.effect_preview.move_legacy_links,
      moved_occurrences: preview.effect_preview.move_occurrences,
      archived_source_identity: true,
    }
  })

  const invalidatedStoryboardIds = ['character', 'scene', 'prop', 'custom_reference'].includes(kind)
    ? invalidateCurrentVisualOutputsForDramaAssets({
      dramaId,
      kind: kind as AssetLibraryKind,
      assetIds: affectedLegacyIds,
      reason: `${identityKindLabel(kind)}资产合并后，相关当前图/视频需重新确认或生成`,
    })
    : []
  invalidateReferenceResolutionCache({ dramaId })

  return {
    drama_id: dramaId,
    source_identity_id: sourceIdentityId,
    target_identity_id: targetIdentityId,
    confirmed_same_visual_asset: isConfirmedSameVisualAsset(options.confirmedSameVisualAsset),
    result,
    invalidated_storyboard_ids: invalidatedStoryboardIds,
  }
}

export function mergeAssetLibraryLegacyAssets(options: {
  dramaId: number
  kind: AssetLibraryKind
  targetLegacyId: number
  sourceLegacyIds: number[]
  promoteToGlobal?: boolean
  confirmedSameVisualAsset?: unknown
}) {
  const dramaId = Number(options.dramaId || 0)
  const kind = options.kind
  const targetLegacyId = Number(options.targetLegacyId || 0)
  const sourceLegacyIds = [...new Set((options.sourceLegacyIds || [])
    .map(Number)
    .filter(id => Number.isFinite(id) && id > 0 && id !== targetLegacyId))]
  if (!dramaId) throw new Error('drama_id is required')
  if (!['character', 'scene', 'prop', 'custom_reference'].includes(kind)) throw new Error('Invalid asset kind')
  if (!targetLegacyId) throw new Error('target_legacy_id is required')
  if (!sourceLegacyIds.length) throw new Error('source_legacy_ids is required')
  assertSameVisualAssetConfirmed(options.confirmedSameVisualAsset)

  syncAssetLibraryFromLegacy({ dramaId })

  const targetIdentityId = identityIdForLegacyAsset({ dramaId, kind, legacyId: targetLegacyId })
  if (!targetIdentityId) throw new Error('Target asset is not available for merge')

  const merged: Array<ReturnType<typeof mergeAssetLibraryIdentity>> = []
  const skipped: number[] = []
  for (const sourceLegacyId of sourceLegacyIds) {
    const sourceIdentityId = identityIdForLegacyAsset({ dramaId, kind, legacyId: sourceLegacyId })
    if (!sourceIdentityId || sourceIdentityId === targetIdentityId) {
      skipped.push(sourceLegacyId)
      continue
    }
    merged.push(mergeAssetLibraryIdentity({
      dramaId,
      sourceIdentityId,
      targetIdentityId,
      confirmedSameVisualAsset: options.confirmedSameVisualAsset,
    }))
  }

  if (options.promoteToGlobal) {
    updateAssetLibraryIdentityScope({ assetIdentityId: targetIdentityId, scope: 'global' })
  }

  return {
    drama_id: dramaId,
    kind,
    target_legacy_id: targetLegacyId,
    target_identity_id: targetIdentityId,
    merged_count: merged.length,
    skipped_legacy_ids: skipped,
    merges: merged,
    scope: options.promoteToGlobal ? 'global' : getIdentityOrThrow(targetIdentityId).scope,
  }
}
