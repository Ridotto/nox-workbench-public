import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getActiveDrama } from './production-guards.js'
import { getSceneStorageLocation } from './scene-reference.js'

type AssetKind = 'character' | 'scene' | 'prop'

type CharacterRow = typeof schema.characters.$inferSelect
type SceneRow = typeof schema.scenes.$inferSelect
type PropRow = typeof schema.props.$inferSelect
type CustomReferenceRow = typeof schema.assets.$inferSelect
type IdentityRow = typeof schema.assetIdentities.$inferSelect
type LinkRow = typeof schema.assetLegacyLinks.$inferSelect
type VersionRow = typeof schema.assetVersions.$inferSelect
type PendingConflictInfo = {
  candidateName: string
  conflictReason: string
  affectedEpisodeIds: number[]
}
type CharacterAssetRow = CharacterRow & {
  hasPendingConflict?: boolean
  pendingConflicts?: PendingConflictInfo[]
}
type SceneAssetRow = SceneRow & {
  hasPendingConflict?: boolean
  pendingConflicts?: PendingConflictInfo[]
}
type PropAssetRow = PropRow & {
  hasPendingConflict?: boolean
  pendingConflicts?: PendingConflictInfo[]
}
type AssetRowByKind = {
  character: CharacterAssetRow
  scene: SceneAssetRow
  prop: PropAssetRow
}

interface AssetBridgeContext {
  dramaId: number
  identities: IdentityRow[]
  identityById: Map<number, IdentityRow>
  linksByIdentityId: Map<number, LinkRow[]>
  identityIdByLegacyKey: Map<string, number>
  currentVersionByIdentityId: Map<number, VersionRow | null>
  charactersById: Map<number, CharacterRow>
  scenesById: Map<number, SceneRow>
  propsById: Map<number, PropRow>
  customReferencesById: Map<number, CustomReferenceRow>
}

export type LinkableKind = AssetKind | 'custom_reference'

export interface CanonicalAssetAlias {
  kind: LinkableKind
  id: number
  alias: string
  assetIdentityId: number
}

function legacyKey(kind: LinkableKind, legacyId: number) {
  return `${kind}:${legacyId}`
}

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function parseJsonText(value: unknown) {
  const raw = String(value ?? '').trim()
  if (!raw) return {} as Record<string, unknown>
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

function metadataAliases(metadataJson: unknown) {
  const metadata = parseJsonText(metadataJson)
  const aliases = Array.isArray(metadata.aliases) ? metadata.aliases : []
  return [...new Set(aliases.map(item => compact(item)).filter(Boolean))]
}

function pendingEpisodeIds(record: Record<string, unknown>) {
  const explicit = Array.isArray(record.affected_episode_ids)
    ? record.affected_episode_ids
    : Array.isArray(record.affectedEpisodeIds)
      ? record.affectedEpisodeIds
      : Array.isArray(record.episode_ids)
        ? record.episode_ids
        : []
  const ids = explicit
    .map((item) => Number(item || 0))
    .filter((item) => Number.isFinite(item) && item > 0)
  if (ids.length) return [...new Set(ids)]
  const fallback = Number(record.episode_id || record.episodeId || 0)
  return fallback > 0 ? [fallback] : []
}

function pendingConflictsForEpisode(identity: IdentityRow, episodeId: number): PendingConflictInfo[] {
  const metadata = parseJsonText(identity.metadataJson)
  const candidates = Array.isArray(metadata.alias_candidates) ? metadata.alias_candidates : []
  return candidates
    .map((item) => item && typeof item === 'object' ? item as Record<string, unknown> : {})
    .map((record) => ({
      candidateName: compact(record.alias_name || record.aliasName, 120),
      status: compact(record.status, 20) || 'pending',
      conflictReason: compact(record.conflict_reason || record.conflictReason, 200),
      affectedEpisodeIds: pendingEpisodeIds(record),
    }))
    .filter((record) => record.candidateName && record.status === 'pending' && record.affectedEpisodeIds.includes(episodeId))
    .map((record) => ({
      candidateName: record.candidateName,
      conflictReason: record.conflictReason || 'same_or_near_name_visual_conflict',
      affectedEpisodeIds: record.affectedEpisodeIds,
    }))
}

function sortByNumericId<T extends { id: number }>(rows: T[]) {
  return [...rows].sort((a, b) => a.id - b.id)
}

function currentVersionForIdentity(versions: VersionRow[], identityId: number) {
  const matching = versions.filter(item => item.assetIdentityId === identityId && !item.deletedAt)
  if (!matching.length) return null
  return matching.find(item => item.isCurrent) || matching.sort((a, b) => b.id - a.id)[0] || null
}

function loadBridgeContext(dramaId: number): AssetBridgeContext {
  const identities = sortByNumericId(
    db.select().from(schema.assetIdentities)
      .where(and(
        eq(schema.assetIdentities.dramaId, dramaId),
        isNull(schema.assetIdentities.deletedAt),
        ne(schema.assetIdentities.status, 'archived'),
      ))
      .all()
  )
  const identityIds = identities.map(item => item.id)
  const links = identityIds.length
    ? db.select().from(schema.assetLegacyLinks)
      .where(inArray(schema.assetLegacyLinks.assetIdentityId, identityIds))
      .all()
    : []
  const versions = identityIds.length
    ? db.select().from(schema.assetVersions)
      .where(and(
        inArray(schema.assetVersions.assetIdentityId, identityIds),
        isNull(schema.assetVersions.deletedAt),
      ))
      .all()
    : []
  const linksByIdentityId = new Map<number, LinkRow[]>()
  const identityIdByLegacyKey = new Map<string, number>()
  for (const link of links) {
    const list = linksByIdentityId.get(link.assetIdentityId) || []
    list.push(link)
    linksByIdentityId.set(link.assetIdentityId, list)
    if (
      link.legacyKind === 'character'
      || link.legacyKind === 'scene'
      || link.legacyKind === 'prop'
      || link.legacyKind === 'custom_reference'
    ) {
      identityIdByLegacyKey.set(legacyKey(link.legacyKind, link.legacyId), link.assetIdentityId)
    }
  }

  const characters = sortByNumericId(
    db.select().from(schema.characters)
      .where(and(
        eq(schema.characters.dramaId, dramaId),
        isNull(schema.characters.deletedAt),
      ))
      .all()
  )
  const scenes = sortByNumericId(
    db.select().from(schema.scenes)
      .where(and(
        eq(schema.scenes.dramaId, dramaId),
        isNull(schema.scenes.deletedAt),
      ))
      .all()
  )
  const props = sortByNumericId(
    db.select().from(schema.props)
      .where(and(
        eq(schema.props.dramaId, dramaId),
        isNull(schema.props.deletedAt),
      ))
      .all()
  )
  const customReferences = sortByNumericId(
    db.select().from(schema.assets)
      .where(and(
        eq(schema.assets.dramaId, dramaId),
        eq(schema.assets.category, 'custom_reference'),
        isNull(schema.assets.deletedAt),
      ))
      .all()
      .filter(item => !item.storyboardNum && !item.storyboardId && !item.segmentId)
  )

  return {
    dramaId,
    identities,
    identityById: new Map(identities.map(item => [item.id, item])),
    linksByIdentityId,
    identityIdByLegacyKey,
    currentVersionByIdentityId: new Map(identityIds.map(id => [id, currentVersionForIdentity(versions, id)])),
    charactersById: new Map(characters.map(item => [item.id, item])),
    scenesById: new Map(scenes.map(item => [item.id, item])),
    propsById: new Map(props.map(item => [item.id, item])),
    customReferencesById: new Map(customReferences.map(item => [item.id, item])),
  }
}

function legacyRowForKind<K extends AssetKind>(
  context: AssetBridgeContext,
  kind: K,
  legacyId: number,
) : AssetRowByKind[K] | null {
  if (kind === 'character') return (context.charactersById.get(legacyId) || null) as AssetRowByKind[K] | null
  if (kind === 'scene') return (context.scenesById.get(legacyId) || null) as AssetRowByKind[K] | null
  return (context.propsById.get(legacyId) || null) as AssetRowByKind[K] | null
}

function linksForKind(
  context: AssetBridgeContext,
  identityId: number,
  kind: LinkableKind,
) {
  return (context.linksByIdentityId.get(identityId) || [])
    .filter(link => link.legacyKind === kind)
    .filter(link => (
      kind === 'custom_reference'
        ? !!context.customReferencesById.get(link.legacyId)
        : !!legacyRowForKind(context, kind, link.legacyId)
    ))
}

function primaryLinkForKind(
  context: AssetBridgeContext,
  identityId: number,
  kind: LinkableKind,
) {
  const links = linksForKind(context, identityId, kind)
  if (!links.length) return null
  return links.find(link => !!link.isPrimary) || links[0] || null
}

function canonicalLegacyIdForIdentity(
  context: AssetBridgeContext,
  identityId: number,
  kind: LinkableKind,
) {
  return primaryLinkForKind(context, identityId, kind)?.legacyId || 0
}

function canonicalLegacyIdForLegacyId(
  context: AssetBridgeContext,
  kind: LinkableKind,
  legacyId: number,
) {
  const identityId = context.identityIdByLegacyKey.get(legacyKey(kind, legacyId))
  if (!identityId) return legacyId
  return canonicalLegacyIdForIdentity(context, identityId, kind) || legacyId
}

function characterFromIdentity(context: AssetBridgeContext, identity: IdentityRow) {
  const link = primaryLinkForKind(context, identity.id, 'character')
  const legacy = link ? context.charactersById.get(link.legacyId) || null : null
  if (!legacy || !link) return null
  const metadata = parseJsonText(identity.metadataJson)
  const version = context.currentVersionByIdentityId.get(identity.id) || null
  return {
    ...legacy,
    id: link.legacyId,
    name: compact(identity.referenceName || identity.canonicalName || legacy.name),
    role: compact(metadata.role || legacy.role),
    voiceStyle: compact(metadata.voice_style || legacy.voiceStyle),
    voiceSampleUrl: compact(metadata.voice_sample_url || legacy.voiceSampleUrl),
    imageUrl: compact(version?.imageUrl || version?.localPath || legacy.imageUrl),
    localPath: compact(version?.localPath || legacy.localPath),
    selectedImageGenId: version?.imageGenerationId ?? legacy.selectedImageGenId ?? null,
    isGlobal: identity.scope === 'global',
    updatedAt: identity.updatedAt || legacy.updatedAt,
    deletedAt: null,
  }
}

function sceneFromIdentity(context: AssetBridgeContext, identity: IdentityRow) {
  const link = primaryLinkForKind(context, identity.id, 'scene')
  const legacy = link ? context.scenesById.get(link.legacyId) || null : null
  if (!legacy || !link) return null
  const metadata = parseJsonText(identity.metadataJson)
  const version = context.currentVersionByIdentityId.get(identity.id) || null
  const time = compact(metadata.time || legacy.time)
  const location = compact(
    metadata.location
      || getSceneStorageLocation({
        location: legacy.location || identity.referenceName || identity.canonicalName,
        time,
      }),
  )
  return {
    ...legacy,
    id: link.legacyId,
    location,
    time,
    description: compact(identity.description || legacy.prompt),
    prompt: compact(version?.prompt || legacy.prompt || identity.description),
    imageUrl: compact(version?.imageUrl || version?.localPath || legacy.imageUrl),
    localPath: compact(version?.localPath || legacy.localPath),
    selectedImageGenId: version?.imageGenerationId ?? legacy.selectedImageGenId ?? null,
    isGlobal: identity.scope === 'global',
    updatedAt: identity.updatedAt || legacy.updatedAt,
    deletedAt: null,
  }
}

function propFromIdentity(context: AssetBridgeContext, identity: IdentityRow) {
  const link = primaryLinkForKind(context, identity.id, 'prop')
  const legacy = link ? context.propsById.get(link.legacyId) || null : null
  if (!legacy || !link) return null
  const version = context.currentVersionByIdentityId.get(identity.id) || null
  return {
    ...legacy,
    id: link.legacyId,
    name: compact(identity.referenceName || identity.canonicalName || legacy.name),
    imageUrl: compact(version?.imageUrl || version?.localPath || legacy.imageUrl),
    localPath: compact(version?.localPath || legacy.localPath),
    selectedImageGenId: version?.imageGenerationId ?? legacy.selectedImageGenId ?? null,
    isGlobal: identity.scope === 'global',
    updatedAt: identity.updatedAt || legacy.updatedAt,
    deletedAt: null,
  }
}

function withEpisodePendingConflicts<K extends AssetKind>(
  row: AssetRowByKind[K] | null,
  identity: IdentityRow,
  episodeId?: number,
) : AssetRowByKind[K] | null {
  if (!row || !episodeId) return row
  const pendingConflicts = pendingConflictsForEpisode(identity, episodeId)
  if (!pendingConflicts.length) return row
  return {
    ...row,
    hasPendingConflict: true,
    pendingConflicts,
  } as AssetRowByKind[K]
}

function customReferenceFromIdentity(context: AssetBridgeContext, identity: IdentityRow) {
  const link = primaryLinkForKind(context, identity.id, 'custom_reference')
  const legacy = link ? context.customReferencesById.get(link.legacyId) || null : null
  if (!legacy || !link) return null
  const version = context.currentVersionByIdentityId.get(identity.id) || null
  const imageUrl = compact(version?.imageUrl || version?.localPath || legacy.localPath || legacy.url)
  return {
    ...legacy,
    id: link.legacyId,
    name: compact(identity.referenceName || identity.canonicalName || legacy.name),
    description: compact(identity.description || legacy.description),
    url: imageUrl || null,
    localPath: compact(version?.localPath || imageUrl || legacy.localPath),
    imageGenId: version?.imageGenerationId ?? legacy.imageGenId ?? null,
    updatedAt: identity.updatedAt || legacy.updatedAt,
    deletedAt: null,
  }
}

function rowFromIdentity<K extends AssetKind>(
  context: AssetBridgeContext,
  kind: K,
  identity: IdentityRow,
  episodeId?: number,
) : AssetRowByKind[K] | null {
  if (kind === 'character') return withEpisodePendingConflicts(characterFromIdentity(context, identity) as AssetRowByKind[K] | null, identity, episodeId)
  if (kind === 'scene') return withEpisodePendingConflicts(sceneFromIdentity(context, identity) as AssetRowByKind[K] | null, identity, episodeId)
  return withEpisodePendingConflicts(propFromIdentity(context, identity) as AssetRowByKind[K] | null, identity, episodeId)
}

function rawRowsForKind<K extends AssetKind>(context: AssetBridgeContext, kind: K): AssetRowByKind[K][] {
  if (kind === 'character') return [...context.charactersById.values()] as AssetRowByKind[K][]
  if (kind === 'scene') return [...context.scenesById.values()] as AssetRowByKind[K][]
  return [...context.propsById.values()] as AssetRowByKind[K][]
}

export function listCanonicalDramaAssets<K extends AssetKind>(options: { dramaId: number; kind: K }): AssetRowByKind[K][] {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) return []
  if (!getActiveDrama(dramaId)) return []
  const context = loadBridgeContext(dramaId)
  const rows: AssetRowByKind[K][] = []
  const coveredLegacyIds = new Set<number>()
  const emittedIds = new Set<number>()

  for (const identity of context.identities.filter(item => item.kind === options.kind)) {
    for (const link of linksForKind(context, identity.id, options.kind)) {
      coveredLegacyIds.add(link.legacyId)
    }
    const row = rowFromIdentity(context, options.kind, identity)
    if (!row || emittedIds.has(row.id)) continue
    emittedIds.add(row.id)
    rows.push(row)
  }

  for (const row of rawRowsForKind(context, options.kind)) {
    if (coveredLegacyIds.has(row.id) || emittedIds.has(row.id)) continue
    emittedIds.add(row.id)
    rows.push(row)
  }

  return rows.sort((a, b) => a.id - b.id)
}

export function listCanonicalDramaCustomReferences(options: { dramaId: number }): CustomReferenceRow[] {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) return []
  if (!getActiveDrama(dramaId)) return []
  const context = loadBridgeContext(dramaId)
  const rows: CustomReferenceRow[] = []
  const coveredLegacyIds = new Set<number>()
  const emittedIds = new Set<number>()

  for (const identity of context.identities.filter(item => item.kind === 'custom_reference')) {
    for (const link of linksForKind(context, identity.id, 'custom_reference')) {
      coveredLegacyIds.add(link.legacyId)
    }
    const row = customReferenceFromIdentity(context, identity)
    if (!row || emittedIds.has(row.id)) continue
    emittedIds.add(row.id)
    rows.push(row)
  }

  for (const row of context.customReferencesById.values()) {
    if (coveredLegacyIds.has(row.id) || emittedIds.has(row.id)) continue
    emittedIds.add(row.id)
    rows.push(row)
  }

  return rows.sort((a, b) => a.id - b.id)
}

export function listCanonicalAssetAliases(options: {
  dramaId: number
  kind?: LinkableKind
  assetId?: number | null
}): CanonicalAssetAlias[] {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) return []
  if (!getActiveDrama(dramaId)) return []
  const context = loadBridgeContext(dramaId)
  const assetId = Number(options.assetId || 0)
  const aliases: CanonicalAssetAlias[] = []
  const seen = new Set<string>()

  for (const identity of context.identities) {
    const kind = identity.kind as LinkableKind
    if (!['character', 'scene', 'prop', 'custom_reference'].includes(kind)) continue
    if (options.kind && kind !== options.kind) continue
    const legacyId = canonicalLegacyIdForIdentity(context, identity.id, kind)
    if (!legacyId || (assetId && legacyId !== assetId)) continue
    for (const alias of metadataAliases(identity.metadataJson)) {
      const key = `${kind}:${legacyId}:${alias}`
      if (seen.has(key)) continue
      seen.add(key)
      aliases.push({
        kind,
        id: legacyId,
        alias,
        assetIdentityId: identity.id,
      })
    }
  }

  return aliases
}

export function listCanonicalStoryboardCustomReferences(storyboardId: number): CustomReferenceRow[] {
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) return []
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
  if (!episode || episode.deletedAt || !getActiveDrama(episode.dramaId)) return []
  return listCanonicalDramaCustomReferences({ dramaId: episode.dramaId })
    .filter((item) => {
      if (item.segmentId) return false
      if (item.storyboardId) return item.storyboardId === storyboardId
      return !item.episodeId || item.episodeId === episode.id
    })
}

export function resolveDramaCharacterVoiceStyle(options: {
  dramaId: number
  speaker: string
}) {
  const dramaId = Number(options.dramaId || 0)
  const speaker = compact(options.speaker)
  if (!dramaId || !speaker) return null
  if (!getActiveDrama(dramaId)) return null
  const context = loadBridgeContext(dramaId)
  const normalizedSpeaker = speaker.toLowerCase()

  for (const identity of context.identities.filter(item => item.kind === 'character')) {
    const canonicalCharacter = characterFromIdentity(context, identity)
    if (!canonicalCharacter) continue
    const candidateNames = [
      canonicalCharacter.name,
      ...linksForKind(context, identity.id, 'character')
        .map(link => context.charactersById.get(link.legacyId)?.name || ''),
    ]
      .map(value => compact(value).toLowerCase())
      .filter(Boolean)
    if (!candidateNames.includes(normalizedSpeaker)) continue
    return compact(canonicalCharacter.voiceStyle) || null
  }

  const fallback = [...context.charactersById.values()]
    .find(item => compact(item.name).toLowerCase() === normalizedSpeaker)
  return compact(fallback?.voiceStyle) || null
}

function dramaIdForEpisode(episodeId: number) {
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  const dramaId = Number(episode?.dramaId || 0)
  if (!dramaId || !getActiveDrama(dramaId) || episode?.deletedAt) return 0
  return dramaId
}

function linkedLegacyIdsForEpisode(episodeId: number, kind: AssetKind) {
  if (kind === 'character') {
    return db.select().from(schema.episodeCharacters)
      .where(eq(schema.episodeCharacters.episodeId, episodeId)).all()
      .map(item => item.characterId)
  }
  if (kind === 'scene') {
    const linkedIds = db.select().from(schema.episodeScenes)
      .where(eq(schema.episodeScenes.episodeId, episodeId)).all()
      .map(item => item.sceneId)
    const legacySceneIds = db.select().from(schema.scenes)
      .where(eq(schema.scenes.episodeId, episodeId)).all()
      .filter(item => !item.deletedAt)
      .map(item => item.id)
    return [...new Set([...linkedIds, ...legacySceneIds])]
  }
  return db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, episodeId)).all()
    .map(item => item.propId)
}

function identityForLegacyRow(
  kind: AssetKind,
  legacyId: number,
): IdentityRow | null {
  const [link] = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, kind),
      eq(schema.assetLegacyLinks.legacyId, legacyId),
    ))
    .all()
  if (!link) return null
  const [identity] = db.select().from(schema.assetIdentities)
    .where(and(
      eq(schema.assetIdentities.id, link.assetIdentityId),
      isNull(schema.assetIdentities.deletedAt),
      ne(schema.assetIdentities.status, 'archived'),
    ))
    .all()
  return identity || null
}

function rowsForLegacyIds<K extends AssetKind>(
  context: AssetBridgeContext,
  kind: K,
  legacyIds: number[],
  episodeId?: number,
) : AssetRowByKind[K][] {
  const rows: AssetRowByKind[K][] = []
  const emittedIds = new Set<number>()
  for (const legacyId of legacyIds) {
    const canonicalLegacyId = canonicalLegacyIdForLegacyId(context, kind, legacyId)
    if (emittedIds.has(canonicalLegacyId)) continue
      const identityId = context.identityIdByLegacyKey.get(legacyKey(kind, legacyId))
      if (identityId) {
        const identity = context.identityById.get(identityId) || null
        let row = identity ? rowFromIdentity(context, kind, identity, episodeId) : null
        if (row && identity && episodeId) {
          const pendingConflicts = pendingConflictsForEpisode(identity, episodeId)
          if (pendingConflicts.length) {
            row = {
              ...row,
              hasPendingConflict: true,
              pendingConflicts,
            } as AssetRowByKind[K]
          }
        }
        if (row) {
          emittedIds.add(row.id)
          rows.push(row)
          continue
      }
    }
    const legacyRow = legacyRowForKind(context, kind, canonicalLegacyId)
    if (!legacyRow || emittedIds.has(legacyRow.id)) continue
    emittedIds.add(legacyRow.id)
    rows.push(legacyRow)
  }
  return rows
}

export function listCanonicalEpisodeAssets<K extends AssetKind>(options: { episodeId: number; kind: K }): AssetRowByKind[K][] {
  const episodeId = Number(options.episodeId || 0)
  if (!episodeId) return []
  const dramaId = dramaIdForEpisode(episodeId)
  if (!dramaId) return []
  const context = loadBridgeContext(dramaId)
  const rows = rowsForLegacyIds(context, options.kind, linkedLegacyIdsForEpisode(episodeId, options.kind), episodeId)
  return rows.map((row) => {
    const identity = identityForLegacyRow(options.kind, row.id)
    if (!identity) return row
    const pendingConflicts = pendingConflictsForEpisode(identity, episodeId)
    if (!pendingConflicts.length) return row
    return {
      ...row,
      hasPendingConflict: true,
      pendingConflicts,
    } as AssetRowByKind[K]
  })
}

export function listCanonicalStoryboardProps(storyboardId: number): PropRow[] {
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard) return []
  const dramaId = dramaIdForEpisode(storyboard.episodeId)
  if (!dramaId) return []
  const context = loadBridgeContext(dramaId)
  const legacyIds = db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, storyboardId)).all()
    .map(item => item.propId)
  return rowsForLegacyIds(context, 'prop', legacyIds)
}

export function canonicalizeStoryboardBindings(options: {
  dramaId: number
  sceneId?: number | null
  characterIds?: number[]
  propIds?: number[]
}) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) {
    return {
      sceneId: options.sceneId || null,
      characterIds: [...new Set((options.characterIds || []).filter(Boolean))],
      propIds: [...new Set((options.propIds || []).filter(Boolean))],
    }
  }
  const context = loadBridgeContext(dramaId)
  const sceneId = options.sceneId
    ? canonicalLegacyIdForLegacyId(context, 'scene', Number(options.sceneId))
    : null
  const characterIds = [...new Set((options.characterIds || []).filter(Boolean).map(id => (
    canonicalLegacyIdForLegacyId(context, 'character', Number(id))
  )))]
  const propIds = [...new Set((options.propIds || []).filter(Boolean).map(id => (
    canonicalLegacyIdForLegacyId(context, 'prop', Number(id))
  )))]

  return { sceneId, characterIds, propIds }
}

export function canonicalizeLegacyAssetId(options: {
  dramaId: number
  kind: AssetKind
  assetId: number
}) {
  const dramaId = Number(options.dramaId || 0)
  const assetId = Number(options.assetId || 0)
  if (!dramaId || !assetId) return assetId
  const context = loadBridgeContext(dramaId)
  return canonicalLegacyIdForLegacyId(context, options.kind, assetId)
}

export function canonicalizeLegacyCustomReferenceId(options: {
  dramaId: number
  assetId: number
}) {
  const dramaId = Number(options.dramaId || 0)
  const assetId = Number(options.assetId || 0)
  if (!dramaId || !assetId) return assetId
  const context = loadBridgeContext(dramaId)
  return canonicalLegacyIdForLegacyId(context, 'custom_reference', assetId)
}

export function episodeAllowsCanonicalAssetId(options: {
  episodeId: number
  kind: AssetKind
  assetId: number
}) {
  const episodeId = Number(options.episodeId || 0)
  const assetId = Number(options.assetId || 0)
  if (!episodeId || !assetId) return false
  const linkedIds = linkedLegacyIdsForEpisode(episodeId, options.kind)
  if (linkedIds.includes(assetId)) return true
  const dramaId = dramaIdForEpisode(episodeId)
  if (!dramaId) return false
  const context = loadBridgeContext(dramaId)
  const targetIdentityId = context.identityIdByLegacyKey.get(legacyKey(options.kind, assetId))
  if (!targetIdentityId) return false
  return linkedIds.some(linkedId => context.identityIdByLegacyKey.get(legacyKey(options.kind, linkedId)) === targetIdentityId)
}
