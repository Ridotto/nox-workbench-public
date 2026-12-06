import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { invalidateReferenceResolutionCache } from './asset-reference-cache.js'
import { canonicalizeLegacyAssetId, canonicalizeLegacyCustomReferenceId } from './asset-library-read-bridge.js'
import { isSystemGeneratedAssetReferenceName } from './asset-draft-names.js'
import { requireActiveDrama, requireActiveEpisodeForDrama } from './production-guards.js'
import { firstUserFacingAssetPrompt, userFacingAssetPrompt } from './prompt-sanitizer.js'
import { getSceneReferenceName, getSceneStorageLocation } from './scene-reference.js'
import { buildReferenceAliases } from './prompt-reference-parser.js'

type AssetKind = 'character' | 'scene' | 'prop' | 'custom_reference'
type TxExecutor = any

interface PropFields {
  name?: string
  type?: string
  description?: string
  prompt?: string
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  isGlobal?: boolean
  isCustom?: boolean
  source?: string
}

interface CharacterFields {
  name?: string
  role?: string
  description?: string
  appearance?: string
  personality?: string
  imagePrompt?: string
  voiceStyle?: string | null
  voiceProvider?: string | null
  voiceSampleUrl?: string | null
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  isGlobal?: boolean
  isCustom?: boolean
  source?: string
}

interface SceneFields {
  location?: string
  time?: string
  description?: string
  prompt?: string
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  episodeId?: number | null
  isGlobal?: boolean
  isCustom?: boolean
  source?: string
}

interface CustomReferenceFields {
  name?: string
  description?: string
  type?: string
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  episodeId?: number | null
  isGlobal?: boolean
  source?: string
}

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizePath(value: unknown) {
  const raw = compact(value, 1000)
  return raw.startsWith('/') ? raw.slice(1) : raw
}

function runCharacterWrite<T>(executor: TxExecutor | undefined, write: (tx: TxExecutor) => T) {
  return executor ? write(executor) : db.transaction(write)
}

function jsonText(value: unknown) {
  return JSON.stringify(value ?? {})
}

function parseJsonText(value: unknown) {
  const raw = compact(value, 100000)
  if (!raw) return {} as Record<string, unknown>
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

function propMetadata(fields: PropFields, existing?: typeof schema.assetIdentities.$inferSelect | null) {
  const previous = parseJsonText(existing?.metadataJson)
  return {
    ...previous,
    type: compact(fields.type ?? previous.type, 500),
    source: compact(fields.source ?? previous.source ?? 'manual', 120),
  }
}

function characterMetadata(
  fields: CharacterFields,
  existing?: typeof schema.assetIdentities.$inferSelect | null,
) {
  const previous = parseJsonText(existing?.metadataJson)
  const next = {
    ...previous,
    role: compact(fields.role ?? previous.role, 500),
    appearance: compact(fields.appearance ?? previous.appearance, 2000),
    personality: compact(fields.personality ?? previous.personality, 1000),
    image_prompt: compact(fields.imagePrompt ?? previous.image_prompt, 4000),
    voice_style: compact(fields.voiceStyle ?? previous.voice_style, 1000),
    voice_provider: compact(fields.voiceProvider ?? previous.voice_provider, 120),
    voice_sample_url: compact(fields.voiceSampleUrl ?? previous.voice_sample_url, 1000),
    source: compact(fields.source ?? previous.source ?? 'manual', 120),
  }
  if (fields.voiceStyle === null) next.voice_style = ''
  if (fields.voiceProvider === null) next.voice_provider = ''
  if (fields.voiceSampleUrl === null) next.voice_sample_url = ''
  return next
}

function sceneMetadata(
  fields: SceneFields,
  existing?: typeof schema.assetIdentities.$inferSelect | null,
) {
  const previous = parseJsonText(existing?.metadataJson)
  const location = fields.location !== undefined
    ? getSceneStorageLocation({ location: fields.location, time: fields.time ?? compact(previous.time, 120) })
    : compact(previous.location, 120)
  return {
    ...previous,
    location,
    time: compact(fields.time ?? previous.time, 120),
    source: compact(fields.source ?? previous.source ?? 'manual', 120),
  }
}

function customReferenceMetadata(
  fields: CustomReferenceFields,
  existing?: typeof schema.assetIdentities.$inferSelect | null,
) {
  const previous = parseJsonText(existing?.metadataJson)
  return {
    ...previous,
    type: compact(fields.type ?? previous.type ?? 'image', 500) || 'image',
    category: 'custom_reference',
    source: compact(fields.source ?? previous.source ?? 'manual', 120),
  }
}

function metadataAliases(metadataJson: unknown) {
  const metadata = parseJsonText(metadataJson)
  const aliases = Array.isArray(metadata.aliases) ? metadata.aliases : []
  return [...new Set(aliases
    .map(item => compact(item, 120))
    .filter(alias => alias && !isSystemGeneratedAssetReferenceName(alias)))]
}

function metadataWithAlias(metadata: Record<string, unknown>, aliasName: string) {
  const alias = compact(aliasName, 120)
  if (!alias || isSystemGeneratedAssetReferenceName(alias)) return metadata
  const ts = now()
  const aliases = [...new Set([
    ...metadataAliases(jsonText(metadata)),
    alias,
  ])]
  const candidates = Array.isArray(metadata.alias_candidates)
    ? metadata.alias_candidates as Array<Record<string, unknown>>
    : []
  const existing = candidates.find(item => compact(item.alias_name, 120) === alias)
  const nextRecord = {
    ...(existing || {}),
    alias_name: alias,
    status: 'accepted',
    source: compact(existing?.source ?? 'manual_rename', 80) || 'manual_rename',
    episode_id: Number(existing?.episode_id || 0) || null,
    confidence: Number.isFinite(Number(existing?.confidence)) ? Number(existing?.confidence) : null,
    created_at: existing?.created_at || ts,
    updated_at: ts,
    resolved_at: ts,
  }
  return {
    ...metadata,
    aliases,
    alias_candidates: [
      ...candidates.filter(item => compact(item.alias_name, 120) !== alias),
      nextRecord,
    ],
    alias_candidate_updated_at: ts,
  }
}

function manualScopeFromMetadata(metadataJson: unknown): 'global' | 'episode' | null {
  const metadata = parseJsonText(metadataJson)
  if (metadata.manual_scope === 'global') return 'global'
  if (metadata.manual_scope === 'episode') return 'episode'
  return null
}

function withManualScopeMetadata(
  metadata: Record<string, unknown>,
  scope: 'global' | 'episode',
  timestamp: string,
) {
  return {
    ...metadata,
    manual_scope: scope,
    manual_scope_updated_at: timestamp,
  }
}

function hasPendingAliasCandidates(metadataJson: unknown) {
  const metadata = parseJsonText(metadataJson)
  const candidates = Array.isArray(metadata.alias_candidates) ? metadata.alias_candidates : []
  return candidates.some((item) => {
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : {}
    const alias = compact(record.alias_name || record.aliasName, 120)
    const status = compact(record.status, 20) || 'pending'
    return !!alias && status === 'pending'
  })
}

function distinctEpisodeIdsForIdentity(executor: TxExecutor, identityId: number) {
  return [
    ...new Set(
      executor.select().from(schema.assetOccurrences)
        .where(and(
          eq(schema.assetOccurrences.assetIdentityId, identityId),
          isNull(schema.assetOccurrences.deletedAt),
          isNull(schema.assetOccurrences.storyboardId),
        ))
        .all()
        .map((item: typeof schema.assetOccurrences.$inferSelect) => Number(item.episodeId || 0))
        .filter(Boolean),
    ),
  ]
}

function sceneIdentityHasTimeConflict(executor: TxExecutor, identityId: number) {
  const sceneIds = linksForIdentityKind(executor, identityId, 'scene')
    .map(link => Number(link.legacyId || 0))
    .filter(Boolean)
  if (!sceneIds.length) return false
  const scenes = executor.select().from(schema.scenes)
    .where(inArray(schema.scenes.id, sceneIds))
    .all() as Array<typeof schema.scenes.$inferSelect>
  const times = [
    ...new Set(
      scenes
        .filter(scene => !scene.deletedAt)
        .map(scene => compact(scene.time, 120).toLowerCase())
        .filter(Boolean),
    ),
  ]
  return times.length > 1
}

function maybeAutoPromoteIdentityScope(executor: TxExecutor, identityId: number) {
  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identityId)).all()
  if (!identity || identity.deletedAt || identity.status === 'archived') return false
  if (!['character', 'scene', 'prop'].includes(identity.kind)) return false
  if (identity.scope === 'global') return false
  const manualScope = manualScopeFromMetadata(identity.metadataJson)
  if (manualScope === 'episode') return false
  if (hasPendingAliasCandidates(identity.metadataJson)) return false
  if (identity.kind === 'scene' && manualScope !== 'global' && sceneIdentityHasTimeConflict(executor, identity.id)) return false

  const version = currentVersionForIdentity(executor, identity.id)
  if (!version || (!version.imageGenerationId && !compact(version.imageUrl, 1000) && !compact(version.localPath, 1000))) {
    return false
  }

  const episodeIds = distinctEpisodeIdsForIdentity(executor, identity.id)
  if (episodeIds.length < 2) return false

  const ts = now()
  const metadata = parseJsonText(identity.metadataJson)
  executor.update(schema.assetIdentities)
    .set({
      scope: 'global',
      metadataJson: jsonText({
        ...metadata,
        auto_scope_promoted_at: ts,
        auto_scope_episode_count: episodeIds.length,
      }),
      updatedAt: ts,
    })
    .where(eq(schema.assetIdentities.id, identity.id))
    .run()

  const [updatedIdentity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identity.id)).all()
  if (!updatedIdentity) return false

  if (identity.kind === 'character') {
    const primaryId = primaryCharacterLink(executor, identity.id)?.legacyId
    if (primaryId) {
      const character = loadCharacter(executor, primaryId)
      projectCharacterLegacy(executor, {
        identity: updatedIdentity,
        characterId: primaryId,
        fields: {
          imagePrompt: character.imagePrompt || undefined,
          isCustom: !!character.isCustom,
        },
        timestamp: ts,
      })
    }
  } else if (identity.kind === 'scene') {
    const primaryId = primarySceneLink(executor, identity.id)?.legacyId
    if (primaryId) {
      const scene = loadScene(executor, primaryId)
      projectSceneLegacy(executor, {
        identity: updatedIdentity,
        sceneId: primaryId,
        fields: {
          prompt: scene.prompt || undefined,
          episodeId: scene.episodeId || null,
          isCustom: !!scene.isCustom,
        },
        timestamp: ts,
      })
    }
  } else if (identity.kind === 'prop') {
    const primaryId = primaryPropLink(executor, identity.id)?.legacyId
    if (primaryId) {
      const prop = loadProp(executor, primaryId)
      projectPropLegacy(executor, {
        identity: updatedIdentity,
        propId: primaryId,
        fields: {
          prompt: prop.prompt || undefined,
          isCustom: !!prop.isCustom,
        },
        timestamp: ts,
      })
    }
  }

  return true
}

function propDescription(fields: PropFields, existing?: typeof schema.props.$inferSelect | null) {
  return compact(
    fields.description !== undefined
      ? fields.description
      : existing?.description || existing?.prompt || '',
    2000,
  )
}

function characterDescription(fields: CharacterFields, existing?: typeof schema.characters.$inferSelect | null) {
  return compact(
    fields.description !== undefined
      ? fields.description
      : existing?.description || existing?.appearance || '',
    2000,
  )
}

function characterImagePrompt(fields: CharacterFields, existing?: typeof schema.characters.$inferSelect | null) {
  const fallbackName = fields.name !== undefined ? fields.name : existing?.name
  return compact(
    fields.imagePrompt !== undefined
      ? fields.imagePrompt
      : existing?.imagePrompt || existing?.appearance || existing?.description || fallbackName,
    4000,
  ) || compact(fallbackName, 120)
}

function scenePrompt(fields: SceneFields, existing?: typeof schema.scenes.$inferSelect | null) {
  const fallbackName = fields.location !== undefined ? fields.location : existing?.location
  return compact(
    firstUserFacingAssetPrompt(
      fields.prompt !== undefined ? fields.prompt : undefined,
      existing?.prompt,
      fields.description,
      fallbackName,
    ),
    4000,
  ) || compact(fallbackName, 120)
}

function sceneDescription(fields: SceneFields, existing?: typeof schema.scenes.$inferSelect | null) {
  const fallbackName = fields.location !== undefined ? fields.location : existing?.location
  return compact(
    firstUserFacingAssetPrompt(
      fields.description !== undefined ? fields.description : undefined,
      fields.prompt,
      existing?.prompt,
      fallbackName,
    ),
    2000,
  )
}

function propPrompt(fields: PropFields, existing?: typeof schema.props.$inferSelect | null) {
  const fallbackName = fields.name !== undefined ? fields.name : existing?.name
  return compact(
    fields.prompt !== undefined
      ? fields.prompt
      : existing?.prompt || existing?.description || fallbackName,
    4000,
  ) || compact(fallbackName, 120)
}

function activeOrArchivedNameConflictMessage(name: string, kind: AssetKind) {
  const labelMap: Record<AssetKind, string> = {
    character: '角色',
    scene: '场景',
    prop: '道具',
    custom_reference: '参考图',
  }
  return `引用名「${name}」已被${labelMap[kind]}占用，请换一个名字`
}

function referenceNameClaimsCandidate(refName: unknown, candidate: string) {
  const name = compact(refName, 120)
  if (!name) return false
  if (name === candidate) return true
  return buildReferenceAliases(name).some(alias => alias === candidate)
}

function assertCanonicalNameAvailable(options: {
  executor: TxExecutor
  dramaId: number
  name: string
  excludeIdentityId?: number | null
  excludeLegacy?: { kind: AssetKind; id: number } | null
}) {
  const name = compact(options.name, 120)
  if (!name) throw new Error('引用名不能为空')

  const identities = options.executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, options.dramaId))
    .all() as Array<typeof schema.assetIdentities.$inferSelect>
  const identityConflict = identities.find((identity) => {
    if (identity.id === Number(options.excludeIdentityId || 0)) return false
    if (referenceNameClaimsCandidate(identity.referenceName || identity.canonicalName, name)) return true
    return metadataAliases(identity.metadataJson).some(alias => referenceNameClaimsCandidate(alias, name))
  })
  if (identityConflict) {
    throw new Error(activeOrArchivedNameConflictMessage(name, identityConflict.kind as AssetKind))
  }

  const characters = options.executor.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, options.dramaId)).all() as Array<typeof schema.characters.$inferSelect>
  const characterConflict = characters.find((row) => {
    if (options.excludeLegacy?.kind === 'character' && row.id === options.excludeLegacy.id) return false
    return referenceNameClaimsCandidate(row.name, name)
  })
  if (characterConflict) throw new Error(activeOrArchivedNameConflictMessage(name, 'character'))

  const scenes = options.executor.select().from(schema.scenes)
    .where(eq(schema.scenes.dramaId, options.dramaId)).all() as Array<typeof schema.scenes.$inferSelect>
  const sceneConflict = scenes.find((row) => {
    if (options.excludeLegacy?.kind === 'scene' && row.id === options.excludeLegacy.id) return false
    return referenceNameClaimsCandidate(getSceneReferenceName(row), name)
  })
  if (sceneConflict) throw new Error(activeOrArchivedNameConflictMessage(name, 'scene'))

  const props = options.executor.select().from(schema.props)
    .where(eq(schema.props.dramaId, options.dramaId)).all() as Array<typeof schema.props.$inferSelect>
  const propConflict = props.find((row) => {
    if (options.excludeLegacy?.kind === 'prop' && row.id === options.excludeLegacy.id) return false
    return referenceNameClaimsCandidate(row.name, name)
  })
  if (propConflict) throw new Error(activeOrArchivedNameConflictMessage(name, 'prop'))

  const customReferences = options.executor.select().from(schema.assets)
    .where(and(
      eq(schema.assets.dramaId, options.dramaId),
      eq(schema.assets.category, 'custom_reference'),
    )).all() as Array<typeof schema.assets.$inferSelect>
  const referenceConflict = customReferences.find((row) => {
    if (options.excludeLegacy?.kind === 'custom_reference' && row.id === options.excludeLegacy.id) return false
    if (row.storyboardId || row.segmentId || row.storyboardNum) return false
    return referenceNameClaimsCandidate(row.name, name)
  })
  if (referenceConflict) throw new Error(activeOrArchivedNameConflictMessage(name, 'custom_reference'))
}

function currentVersionForIdentity(executor: TxExecutor, assetIdentityId: number) {
  const versions = executor.select().from(schema.assetVersions)
    .where(and(
      eq(schema.assetVersions.assetIdentityId, assetIdentityId),
      isNull(schema.assetVersions.deletedAt),
    )).all() as Array<typeof schema.assetVersions.$inferSelect>
  return versions.find(item => item.isCurrent)
    || versions.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || Number(b.id) - Number(a.id))[0]
    || null
}

function primaryPropLink(executor: TxExecutor, identityId: number) {
  const links = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.assetIdentityId, identityId),
      eq(schema.assetLegacyLinks.legacyKind, 'prop'),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  return links.find(item => item.isPrimary) || links[0] || null
}

function primarySceneLink(executor: TxExecutor, identityId: number) {
  const links = linksForIdentityKind(executor, identityId, 'scene')
  return links.find(item => item.isPrimary) || links[0] || null
}

function linksForIdentityKind(executor: TxExecutor, identityId: number, kind: AssetKind) {
  return executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.assetIdentityId, identityId),
      eq(schema.assetLegacyLinks.legacyKind, kind),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
}

function primaryCharacterLink(executor: TxExecutor, identityId: number) {
  const links = linksForIdentityKind(executor, identityId, 'character')
  return links.find(item => item.isPrimary) || links[0] || null
}

function primaryCustomReferenceLink(executor: TxExecutor, identityId: number) {
  const links = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.assetIdentityId, identityId),
      eq(schema.assetLegacyLinks.legacyKind, 'custom_reference'),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  return links.find(item => item.isPrimary) || links[0] || null
}

function identityForCharacterLegacyId(executor: TxExecutor, legacyId: number) {
  const [link] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      eq(schema.assetLegacyLinks.legacyId, legacyId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (!link) return null
  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, link.assetIdentityId))
    .all() as Array<typeof schema.assetIdentities.$inferSelect>
  return identity || null
}

function identityForPropLegacyId(executor: TxExecutor, legacyId: number) {
  const [link] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'prop'),
      eq(schema.assetLegacyLinks.legacyId, legacyId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (!link) return null
  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, link.assetIdentityId))
    .all() as Array<typeof schema.assetIdentities.$inferSelect>
  return identity || null
}

function identityForSceneLegacyId(executor: TxExecutor, legacyId: number) {
  const [link] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'scene'),
      eq(schema.assetLegacyLinks.legacyId, legacyId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (!link) return null
  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, link.assetIdentityId))
    .all() as Array<typeof schema.assetIdentities.$inferSelect>
  return identity || null
}

function identityForCustomReferenceLegacyId(executor: TxExecutor, legacyId: number) {
  const [link] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'custom_reference'),
      eq(schema.assetLegacyLinks.legacyId, legacyId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (!link) return null
  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, link.assetIdentityId))
    .all() as Array<typeof schema.assetIdentities.$inferSelect>
  return identity || null
}

function ensurePrimaryCharacterLegacyLink(executor: TxExecutor, identityId: number, characterId: number, ts: string) {
  const [existing] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      eq(schema.assetLegacyLinks.legacyId, characterId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (existing) {
    const primary = primaryCharacterLink(executor, identityId)
    executor.update(schema.assetLegacyLinks)
      .set({
        assetIdentityId: identityId,
        isPrimary: !!existing.isPrimary || !primary || primary.id === existing.id,
      })
      .where(eq(schema.assetLegacyLinks.id, existing.id))
      .run()
    return existing.id
  }
  const primary = primaryCharacterLink(executor, identityId)
  executor.insert(schema.assetLegacyLinks).values({
    assetIdentityId: identityId,
    legacyKind: 'character',
    legacyId: characterId,
    isPrimary: !primary,
    createdAt: ts,
  }).run()
  return Number(executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      eq(schema.assetLegacyLinks.legacyId, characterId),
    )).all()[0]?.id || 0)
}

function ensureSecondaryCharacterLegacyLink(executor: TxExecutor, identityId: number, characterId: number, ts: string) {
  const [existing] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      eq(schema.assetLegacyLinks.legacyId, characterId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (existing) {
    executor.update(schema.assetLegacyLinks)
      .set({ assetIdentityId: identityId, isPrimary: !!existing.isPrimary && primaryCharacterLink(executor, identityId)?.id === existing.id })
      .where(eq(schema.assetLegacyLinks.id, existing.id))
      .run()
    return existing.id
  }
  executor.insert(schema.assetLegacyLinks).values({
    assetIdentityId: identityId,
    legacyKind: 'character',
    legacyId: characterId,
    isPrimary: false,
    createdAt: ts,
  }).run()
  return Number(executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'character'),
      eq(schema.assetLegacyLinks.legacyId, characterId),
    )).all()[0]?.id || 0)
}

function ensurePrimaryPropLegacyLink(executor: TxExecutor, identityId: number, propId: number, ts: string) {
  const [existing] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'prop'),
      eq(schema.assetLegacyLinks.legacyId, propId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (existing) {
    executor.update(schema.assetLegacyLinks)
      .set({ assetIdentityId: identityId, isPrimary: true })
      .where(eq(schema.assetLegacyLinks.id, existing.id))
      .run()
    return existing.id
  }
  const primary = primaryPropLink(executor, identityId)
  executor.insert(schema.assetLegacyLinks).values({
    assetIdentityId: identityId,
    legacyKind: 'prop',
    legacyId: propId,
    isPrimary: !primary,
    createdAt: ts,
  }).run()
  return Number(executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'prop'),
      eq(schema.assetLegacyLinks.legacyId, propId),
    )).all()[0]?.id || 0)
}

function ensurePrimarySceneLegacyLink(executor: TxExecutor, identityId: number, sceneId: number, ts: string) {
  const [existing] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'scene'),
      eq(schema.assetLegacyLinks.legacyId, sceneId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (existing) {
    executor.update(schema.assetLegacyLinks)
      .set({ assetIdentityId: identityId, isPrimary: true })
      .where(eq(schema.assetLegacyLinks.id, existing.id))
      .run()
    return existing.id
  }
  const primary = primarySceneLink(executor, identityId)
  executor.insert(schema.assetLegacyLinks).values({
    assetIdentityId: identityId,
    legacyKind: 'scene',
    legacyId: sceneId,
    isPrimary: !primary,
    createdAt: ts,
  }).run()
  return Number(executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'scene'),
      eq(schema.assetLegacyLinks.legacyId, sceneId),
    )).all()[0]?.id || 0)
}

function ensurePrimaryCustomReferenceLegacyLink(executor: TxExecutor, identityId: number, assetId: number, ts: string) {
  const [existing] = executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'custom_reference'),
      eq(schema.assetLegacyLinks.legacyId, assetId),
    )).all() as Array<typeof schema.assetLegacyLinks.$inferSelect>
  if (existing) {
    executor.update(schema.assetLegacyLinks)
      .set({ assetIdentityId: identityId, isPrimary: true })
      .where(eq(schema.assetLegacyLinks.id, existing.id))
      .run()
    return existing.id
  }
  const primary = primaryCustomReferenceLink(executor, identityId)
  executor.insert(schema.assetLegacyLinks).values({
    assetIdentityId: identityId,
    legacyKind: 'custom_reference',
    legacyId: assetId,
    isPrimary: !primary,
    createdAt: ts,
  }).run()
  return Number(executor.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, 'custom_reference'),
      eq(schema.assetLegacyLinks.legacyId, assetId),
    )).all()[0]?.id || 0)
}

function upsertCurrentVersion(executor: TxExecutor, options: {
  identityId: number
  prompt?: string | null
  imageGenerationId?: number | null
  imageUrl?: string | null
  localPath?: string | null
  label?: string
  source?: string
  timestamp: string
}) {
  const imageGenerationId = Number(options.imageGenerationId || 0) || null
  const localPath = normalizePath(options.localPath || options.imageUrl)
  const imageUrl = normalizePath(options.imageUrl || localPath)
  if (!imageGenerationId && !imageUrl && !localPath) return currentVersionForIdentity(executor, options.identityId)

  executor.update(schema.assetVersions)
    .set({ isCurrent: false, updatedAt: options.timestamp })
    .where(eq(schema.assetVersions.assetIdentityId, options.identityId))
    .run()

  const existing = imageGenerationId
    ? (executor.select().from(schema.assetVersions)
      .where(and(
        eq(schema.assetVersions.assetIdentityId, options.identityId),
        eq(schema.assetVersions.imageGenerationId, imageGenerationId),
      )).all()[0] as typeof schema.assetVersions.$inferSelect | undefined)
    : null

  const values = {
    label: compact(options.label || '当前版本', 120),
    stateName: compact(options.label || '当前版本', 120),
    prompt: compact(options.prompt, 4000),
    imageGenerationId,
    imageUrl: imageUrl || null,
    localPath: localPath || null,
    isCurrent: true,
    metadataJson: jsonText({ source: compact(options.source || 'manual', 120) }),
    updatedAt: options.timestamp,
    deletedAt: null,
  }

  if (existing) {
    executor.update(schema.assetVersions)
      .set(values)
      .where(eq(schema.assetVersions.id, existing.id))
      .run()
    return executor.select().from(schema.assetVersions)
      .where(eq(schema.assetVersions.id, existing.id)).all()[0] || null
  }

  const res = executor.insert(schema.assetVersions).values({
    ...values,
    assetIdentityId: options.identityId,
    createdAt: options.timestamp,
  }).run()
  return executor.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.id, Number(res.lastInsertRowid))).all()[0] || null
}

function projectPropLegacy(executor: TxExecutor, options: {
  identity: typeof schema.assetIdentities.$inferSelect
  propId?: number | null
  fields: PropFields
  timestamp: string
}) {
  const metadata = parseJsonText(options.identity.metadataJson)
  const currentVersion = currentVersionForIdentity(executor, options.identity.id)
  const values = {
    dramaId: options.identity.dramaId,
    name: compact(options.identity.referenceName || options.identity.canonicalName, 120),
    type: compact(metadata.type ?? options.fields.type, 500),
    description: compact(options.identity.description, 2000),
    prompt: compact(options.fields.prompt ?? currentVersion?.prompt ?? options.identity.description ?? options.identity.referenceName, 4000),
    imageUrl: currentVersion?.imageUrl || currentVersion?.localPath || null,
    localPath: currentVersion?.localPath || null,
    selectedImageGenId: currentVersion?.imageGenerationId || null,
    isGlobal: options.identity.scope === 'global',
    isCustom: options.fields.isCustom !== undefined ? !!options.fields.isCustom : true,
    updatedAt: options.timestamp,
    deletedAt: options.identity.status === 'archived' ? options.identity.deletedAt || options.timestamp : null,
  }

  if (options.propId) {
    executor.update(schema.props)
      .set(values)
      .where(eq(schema.props.id, options.propId))
      .run()
    return options.propId
  }

  const res = executor.insert(schema.props).values({
    ...values,
    createdAt: options.timestamp,
  }).run()
  return Number(res.lastInsertRowid)
}

function projectCharacterLegacy(executor: TxExecutor, options: {
  identity: typeof schema.assetIdentities.$inferSelect
  characterId?: number | null
  fields: CharacterFields
  timestamp: string
}) {
  const metadata = parseJsonText(options.identity.metadataJson)
  const currentVersion = currentVersionForIdentity(executor, options.identity.id)
  const values = {
    dramaId: options.identity.dramaId,
    name: compact(options.identity.referenceName || options.identity.canonicalName, 120),
    role: compact(metadata.role ?? options.fields.role, 500),
    description: compact(options.identity.description, 2000),
    appearance: compact(metadata.appearance ?? options.fields.appearance ?? options.identity.description, 2000),
    personality: compact(metadata.personality ?? options.fields.personality, 1000),
    imagePrompt: compact(metadata.image_prompt ?? options.fields.imagePrompt ?? currentVersion?.prompt ?? options.identity.description, 4000),
    voiceStyle: compact(metadata.voice_style ?? options.fields.voiceStyle, 1000) || null,
    voiceProvider: compact(metadata.voice_provider ?? options.fields.voiceProvider, 120) || null,
    voiceSampleUrl: compact(metadata.voice_sample_url ?? options.fields.voiceSampleUrl, 1000) || null,
    imageUrl: currentVersion?.imageUrl || currentVersion?.localPath || null,
    localPath: currentVersion?.localPath || null,
    selectedImageGenId: currentVersion?.imageGenerationId || null,
    isGlobal: options.identity.scope === 'global',
    isCustom: options.fields.isCustom !== undefined ? !!options.fields.isCustom : true,
    updatedAt: options.timestamp,
    deletedAt: options.identity.status === 'archived' ? options.identity.deletedAt || options.timestamp : null,
  }

  if (options.characterId) {
    executor.update(schema.characters)
      .set(values)
      .where(eq(schema.characters.id, options.characterId))
      .run()
    return options.characterId
  }

  const res = executor.insert(schema.characters).values({
    ...values,
    createdAt: options.timestamp,
  }).run()
  return Number(res.lastInsertRowid)
}

function projectSceneLegacy(executor: TxExecutor, options: {
  identity: typeof schema.assetIdentities.$inferSelect
  sceneId?: number | null
  fields: SceneFields
  timestamp: string
}) {
  const metadata = parseJsonText(options.identity.metadataJson)
  const currentVersion = currentVersionForIdentity(executor, options.identity.id)
  const existingScene = options.sceneId
    ? executor.select().from(schema.scenes)
      .where(eq(schema.scenes.id, options.sceneId)).all()[0] as typeof schema.scenes.$inferSelect | undefined
    : null
  const values = {
    dramaId: options.identity.dramaId,
    episodeId: options.identity.scope === 'global'
      ? null
      : (Number(options.fields.episodeId ?? existingScene?.episodeId ?? 0) || null),
    location: compact(
      metadata.location
        ?? getSceneStorageLocation({
          location: options.fields.location ?? existingScene?.location ?? options.identity.referenceName ?? options.identity.canonicalName,
          time: compact(metadata.time ?? options.fields.time ?? existingScene?.time, 120),
        }),
      120,
    ),
    time: compact(metadata.time ?? options.fields.time, 120),
    prompt: compact(firstUserFacingAssetPrompt(options.fields.prompt, currentVersion?.prompt, options.identity.description, options.fields.location ?? options.identity.referenceName), 4000),
    imageUrl: currentVersion?.imageUrl || currentVersion?.localPath || null,
    localPath: currentVersion?.localPath || null,
    selectedImageGenId: currentVersion?.imageGenerationId || null,
    status: currentVersion?.imageUrl || currentVersion?.localPath || currentVersion?.imageGenerationId ? 'completed' : 'pending',
    isGlobal: options.identity.scope === 'global',
    isCustom: options.fields.isCustom !== undefined ? !!options.fields.isCustom : true,
    updatedAt: options.timestamp,
    deletedAt: options.identity.status === 'archived' ? options.identity.deletedAt || options.timestamp : null,
  }

  if (options.sceneId) {
    executor.update(schema.scenes)
      .set(values)
      .where(eq(schema.scenes.id, options.sceneId))
      .run()
    return options.sceneId
  }

  const res = executor.insert(schema.scenes).values({
    ...values,
    createdAt: options.timestamp,
  }).run()
  return Number(res.lastInsertRowid)
}

function projectCharacterVoiceLegacy(executor: TxExecutor, options: {
  identity: typeof schema.assetIdentities.$inferSelect
  characterIds: number[]
  fields: Pick<CharacterFields, 'voiceStyle' | 'voiceProvider' | 'voiceSampleUrl'>
  timestamp: string
}) {
  const ids = [...new Set(options.characterIds.map(Number).filter(Boolean))]
  if (!ids.length) return
  const metadata = parseJsonText(options.identity.metadataJson)
  executor.update(schema.characters)
    .set({
      voiceStyle: compact(metadata.voice_style ?? options.fields.voiceStyle, 1000) || null,
      voiceProvider: compact(metadata.voice_provider ?? options.fields.voiceProvider, 120) || null,
      voiceSampleUrl: compact(metadata.voice_sample_url ?? options.fields.voiceSampleUrl, 1000) || null,
      updatedAt: options.timestamp,
    })
    .where(inArray(schema.characters.id, ids))
    .run()
}

function projectCustomReferenceLegacy(executor: TxExecutor, options: {
  identity: typeof schema.assetIdentities.$inferSelect
  assetId?: number | null
  fields: CustomReferenceFields
  timestamp: string
}) {
  const metadata = parseJsonText(options.identity.metadataJson)
  const currentVersion = currentVersionForIdentity(executor, options.identity.id)
  const episodeId = options.identity.scope === 'global'
    ? null
    : Number(options.fields.episodeId || 0) || null
  const imagePath = currentVersion?.localPath || currentVersion?.imageUrl || null
  const values = {
    dramaId: options.identity.dramaId,
    episodeId,
    storyboardId: null,
    segmentId: null,
    name: compact(options.identity.referenceName || options.identity.canonicalName, 120) || '自定义参考',
    description: compact(options.identity.description, 2000),
    type: compact(metadata.type ?? options.fields.type ?? 'image', 80) || 'image',
    category: 'custom_reference',
    url: currentVersion?.imageUrl || imagePath,
    localPath: currentVersion?.localPath || imagePath,
    imageGenId: currentVersion?.imageGenerationId || null,
    updatedAt: options.timestamp,
    deletedAt: options.identity.status === 'archived' ? options.identity.deletedAt || options.timestamp : null,
  }

  if (options.assetId) {
    executor.update(schema.assets)
      .set(values)
      .where(eq(schema.assets.id, options.assetId))
      .run()
    return options.assetId
  }

  const res = executor.insert(schema.assets).values({
    ...values,
    createdAt: options.timestamp,
  }).run()
  return Number(res.lastInsertRowid)
}

function upsertEpisodePropProjection(executor: TxExecutor, options: {
  episodeId: number
  propId: number
  timestamp: string
}) {
  const existing = executor.select().from(schema.episodeProps)
    .where(and(
      eq(schema.episodeProps.episodeId, options.episodeId),
      eq(schema.episodeProps.propId, options.propId),
    )).all()[0]
  if (!existing) {
    executor.insert(schema.episodeProps).values({
      episodeId: options.episodeId,
      propId: options.propId,
      createdAt: options.timestamp,
    }).run()
    invalidateEpisodeProjectionReferenceCache(executor, options.episodeId)
  }
}

function upsertEpisodeCharacterProjection(executor: TxExecutor, options: {
  episodeId: number
  characterId: number
  timestamp: string
}) {
  const existing = executor.select().from(schema.episodeCharacters)
    .where(and(
      eq(schema.episodeCharacters.episodeId, options.episodeId),
      eq(schema.episodeCharacters.characterId, options.characterId),
    )).all()[0]
  if (!existing) {
    executor.insert(schema.episodeCharacters).values({
      episodeId: options.episodeId,
      characterId: options.characterId,
      createdAt: options.timestamp,
    }).run()
    invalidateEpisodeProjectionReferenceCache(executor, options.episodeId)
  }
}

function upsertEpisodeSceneProjection(executor: TxExecutor, options: {
  episodeId: number
  sceneId: number
  timestamp: string
}) {
  const existing = executor.select().from(schema.episodeScenes)
    .where(and(
      eq(schema.episodeScenes.episodeId, options.episodeId),
      eq(schema.episodeScenes.sceneId, options.sceneId),
    )).all()[0]
  if (!existing) {
    executor.insert(schema.episodeScenes).values({
      episodeId: options.episodeId,
      sceneId: options.sceneId,
      createdAt: options.timestamp,
    }).run()
    invalidateEpisodeProjectionReferenceCache(executor, options.episodeId)
  }
}

function upsertEpisodeOccurrence(executor: TxExecutor, options: {
  identityId: number
  versionId?: number | null
  episodeId: number
  source: string
  timestamp: string
}) {
  const existingRows = executor.select().from(schema.assetOccurrences)
    .where(and(
      eq(schema.assetOccurrences.assetIdentityId, options.identityId),
      eq(schema.assetOccurrences.episodeId, options.episodeId),
      isNull(schema.assetOccurrences.storyboardId),
    )).all() as Array<typeof schema.assetOccurrences.$inferSelect>
  const existing = existingRows[0]
  const values = {
    assetVersionId: options.versionId || null,
    roleInScene: '',
    notes: '',
    metadataJson: jsonText({ source: options.source }),
    updatedAt: options.timestamp,
    deletedAt: null,
  }
  if (existing) {
    executor.update(schema.assetOccurrences)
      .set(values)
      .where(eq(schema.assetOccurrences.id, existing.id))
      .run()
    const duplicateIds = existingRows.slice(1).map(item => item.id)
    if (duplicateIds.length) {
      executor.delete(schema.assetOccurrences)
        .where(inArray(schema.assetOccurrences.id, duplicateIds))
        .run()
    }
    return existing.id
  }
  const res = executor.insert(schema.assetOccurrences).values({
    ...values,
    assetIdentityId: options.identityId,
    episodeId: options.episodeId,
    storyboardId: null,
    createdAt: options.timestamp,
  }).run()
  return Number(res.lastInsertRowid)
}

function upsertStoryboardPropProjection(executor: TxExecutor, options: {
  storyboardId: number
  propId: number
}) {
  const existing = executor.select().from(schema.storyboardProps)
    .where(and(
      eq(schema.storyboardProps.storyboardId, options.storyboardId),
      eq(schema.storyboardProps.propId, options.propId),
    )).all()[0]
  if (!existing) {
    executor.insert(schema.storyboardProps).values({
      storyboardId: options.storyboardId,
      propId: options.propId,
    }).run()
    invalidateStoryboardProjectionReferenceCache(executor, options.storyboardId)
  }
}

function upsertStoryboardCharacterProjection(executor: TxExecutor, options: {
  storyboardId: number
  characterId: number
}) {
  const existing = executor.select().from(schema.storyboardCharacters)
    .where(and(
      eq(schema.storyboardCharacters.storyboardId, options.storyboardId),
      eq(schema.storyboardCharacters.characterId, options.characterId),
    )).all()[0]
  if (!existing) {
    executor.insert(schema.storyboardCharacters).values({
      storyboardId: options.storyboardId,
      characterId: options.characterId,
    }).run()
    invalidateStoryboardProjectionReferenceCache(executor, options.storyboardId)
  }
}

function insertStoryboardAssetOccurrence(executor: TxExecutor, options: {
  identityId: number
  versionId?: number | null
  episodeId: number
  storyboardId: number
  storyboardVersionId?: number | null
  roleInScene: 'scene' | 'character' | 'prop'
  legacyBindingTable: string
  source: string
  timestamp: string
}) {
  const res = executor.insert(schema.assetOccurrences).values({
    assetIdentityId: options.identityId,
    assetVersionId: options.versionId || null,
    episodeId: options.episodeId,
    storyboardId: options.storyboardId,
    roleInScene: options.roleInScene,
    notes: '',
    metadataJson: jsonText({
      source: options.source,
      storyboard_version_id: options.storyboardVersionId || null,
      legacy_binding_table: options.legacyBindingTable,
    }),
    createdAt: options.timestamp,
    updatedAt: options.timestamp,
    deletedAt: null,
  }).run()
  return Number(res.lastInsertRowid)
}

function assertAssetOccurrenceStoreAvailable(executor: TxExecutor, identityId: number) {
  executor.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identityId))
    .all()
}

function characterLegacyIdsForIdentity(executor: TxExecutor, identityId: number, fallbackId: number) {
  const ids = linksForIdentityKind(executor, identityId, 'character')
    .map(link => Number(link.legacyId || 0))
    .filter(Boolean)
  return [...new Set(ids.length ? ids : [fallbackId])]
}

function linkedLegacyIdsForIdentity(executor: TxExecutor, identityId: number, kind: AssetKind, fallbackId: number) {
  const ids = linksForIdentityKind(executor, identityId, kind)
    .map(link => Number(link.legacyId || 0))
    .filter(Boolean)
  return [...new Set(ids.length ? ids : [fallbackId])]
}

function uniqPositiveIds(ids: Array<number | null | undefined>) {
  return [...new Set(ids.map(id => Number(id)).filter(id => Number.isFinite(id) && id > 0))]
}

function invalidateEpisodeProjectionReferenceCache(executor: TxExecutor, episodeId: number) {
  const id = Number(episodeId || 0)
  if (!id) return
  const [episode] = executor.select().from(schema.episodes)
    .where(eq(schema.episodes.id, id)).all() as Array<typeof schema.episodes.$inferSelect>
  if (!episode || episode.deletedAt) return
  invalidateReferenceResolutionCache({ dramaId: episode.dramaId, episodeId: id })
}

function invalidateStoryboardProjectionReferenceCache(executor: TxExecutor, storyboardId: number) {
  const id = Number(storyboardId || 0)
  if (!id) return
  const [storyboard] = executor.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, id)).all() as Array<typeof schema.storyboards.$inferSelect>
  if (!storyboard || storyboard.deletedAt) return
  const [episode] = executor.select().from(schema.episodes)
    .where(eq(schema.episodes.id, storyboard.episodeId)).all() as Array<typeof schema.episodes.$inferSelect>
  if (!episode || episode.deletedAt) return
  invalidateReferenceResolutionCache({ dramaId: episode.dramaId, episodeId: episode.id, storyboardId: id })
}

function invalidateCharacterReferenceChange(executor: TxExecutor, options: {
  dramaId: number
  identity: typeof schema.assetIdentities.$inferSelect
  characterIds: number[]
}) {
  const ids = uniqPositiveIds(options.characterIds)
  if (!options.dramaId || !ids.length) return
  const characters = executor.select().from(schema.characters)
    .where(inArray(schema.characters.id, ids)).all() as Array<typeof schema.characters.$inferSelect>
  if (options.identity.scope === 'global' || characters.some(character => character.isGlobal)) {
    invalidateReferenceResolutionCache({ dramaId: options.dramaId })
    return
  }
  const episodeLinks = executor.select().from(schema.episodeCharacters)
    .where(inArray(schema.episodeCharacters.characterId, ids)).all() as Array<typeof schema.episodeCharacters.$inferSelect>
  const storyboardLinks = executor.select().from(schema.storyboardCharacters)
    .where(inArray(schema.storyboardCharacters.characterId, ids)).all() as Array<typeof schema.storyboardCharacters.$inferSelect>
  const storyboardIds = uniqPositiveIds(storyboardLinks.map(link => link.storyboardId))
  const storyboards = storyboardIds.length
    ? executor.select().from(schema.storyboards)
      .where(inArray(schema.storyboards.id, storyboardIds)).all() as Array<typeof schema.storyboards.$inferSelect>
    : []
  invalidateReferenceResolutionCache({
    dramaId: options.dramaId,
    episodeIds: episodeLinks.map(link => link.episodeId),
    episodeContextIds: storyboards.map(storyboard => storyboard.episodeId),
    storyboardIds,
  })
}

function invalidateSceneReferenceChange(executor: TxExecutor, options: {
  dramaId: number
  identity: typeof schema.assetIdentities.$inferSelect
  sceneIds: number[]
}) {
  const ids = uniqPositiveIds(options.sceneIds)
  if (!options.dramaId || !ids.length) return
  const scenes = executor.select().from(schema.scenes)
    .where(inArray(schema.scenes.id, ids)).all() as Array<typeof schema.scenes.$inferSelect>
  if (options.identity.scope === 'global' || scenes.some(scene => scene.isGlobal)) {
    invalidateReferenceResolutionCache({ dramaId: options.dramaId })
    return
  }
  const episodeLinks = executor.select().from(schema.episodeScenes)
    .where(inArray(schema.episodeScenes.sceneId, ids)).all() as Array<typeof schema.episodeScenes.$inferSelect>
  const storyboards = executor.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.sceneId, ids)).all() as Array<typeof schema.storyboards.$inferSelect>
  invalidateReferenceResolutionCache({
    dramaId: options.dramaId,
    episodeIds: [...scenes.map(scene => scene.episodeId), ...episodeLinks.map(link => link.episodeId)],
    episodeContextIds: storyboards.map(storyboard => storyboard.episodeId),
    storyboardIds: storyboards.map(storyboard => storyboard.id),
  })
}

function invalidatePropReferenceChange(executor: TxExecutor, options: {
  dramaId: number
  identity: typeof schema.assetIdentities.$inferSelect
  propIds: number[]
}) {
  const ids = uniqPositiveIds(options.propIds)
  if (!options.dramaId || !ids.length) return
  const props = executor.select().from(schema.props)
    .where(inArray(schema.props.id, ids)).all() as Array<typeof schema.props.$inferSelect>
  if (options.identity.scope === 'global' || props.some(prop => prop.isGlobal)) {
    invalidateReferenceResolutionCache({ dramaId: options.dramaId })
    return
  }
  const episodeLinks = executor.select().from(schema.episodeProps)
    .where(inArray(schema.episodeProps.propId, ids)).all() as Array<typeof schema.episodeProps.$inferSelect>
  const storyboardLinks = executor.select().from(schema.storyboardProps)
    .where(inArray(schema.storyboardProps.propId, ids)).all() as Array<typeof schema.storyboardProps.$inferSelect>
  const storyboardIds = uniqPositiveIds(storyboardLinks.map(link => link.storyboardId))
  const storyboards = storyboardIds.length
    ? executor.select().from(schema.storyboards)
      .where(inArray(schema.storyboards.id, storyboardIds)).all() as Array<typeof schema.storyboards.$inferSelect>
    : []
  invalidateReferenceResolutionCache({
    dramaId: options.dramaId,
    episodeIds: episodeLinks.map(link => link.episodeId),
    episodeContextIds: storyboards.map(storyboard => storyboard.episodeId),
    storyboardIds,
  })
}

function loadCharacter(executor: TxExecutor, characterId: number) {
  const [character] = executor.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all() as Array<typeof schema.characters.$inferSelect>
  if (!character || character.deletedAt) throw new Error('Character not found')
  requireActiveDrama(character.dramaId, 'Character not found')
  return character
}

function loadProp(executor: TxExecutor, propId: number) {
  const [prop] = executor.select().from(schema.props)
    .where(eq(schema.props.id, propId)).all() as Array<typeof schema.props.$inferSelect>
  if (!prop || prop.deletedAt) throw new Error('Prop not found')
  requireActiveDrama(prop.dramaId, 'Prop not found')
  return prop
}

function loadScene(executor: TxExecutor, sceneId: number) {
  const [scene] = executor.select().from(schema.scenes)
    .where(eq(schema.scenes.id, sceneId)).all() as Array<typeof schema.scenes.$inferSelect>
  if (!scene || scene.deletedAt) throw new Error('Scene not found')
  requireActiveDrama(scene.dramaId, 'Scene not found')
  return scene
}

function loadCustomReference(executor: TxExecutor, assetId: number) {
  const [asset] = executor.select().from(schema.assets)
    .where(eq(schema.assets.id, assetId)).all() as Array<typeof schema.assets.$inferSelect>
  if (!asset || asset.deletedAt || asset.category !== 'custom_reference') throw new Error('Custom reference not found')
  if (asset.storyboardId || asset.segmentId || asset.storyboardNum) throw new Error('Prompt reference is temporary and must be saved as an asset explicitly')
  requireActiveDrama(asset.dramaId || 0, 'Custom reference not found')
  if (asset.episodeId) requireActiveEpisodeForDrama(asset.episodeId, asset.dramaId || 0, 'Custom reference episode does not belong to this drama')
  return asset
}

function loadActiveEpisode(executor: TxExecutor, episodeId: number) {
  const [episode] = executor.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId)).all() as Array<typeof schema.episodes.$inferSelect>
  if (!episode || episode.deletedAt) throw new Error('Episode not found')
  requireActiveDrama(episode.dramaId, 'Episode not found')
  return episode
}

function ensureCharacterIdentityForLegacy(executor: TxExecutor, characterId: number, source = 'legacy_projection') {
  const character = loadCharacter(executor, characterId)
  const existing = identityForCharacterLegacyId(executor, characterId)
  if (existing) return { identity: existing, character }

  const ts = now()
  assertCanonicalNameAvailable({
    executor,
    dramaId: character.dramaId,
    name: character.name,
    excludeLegacy: { kind: 'character', id: character.id },
  })
  const fields: CharacterFields = {
    name: character.name,
    role: character.role || '',
    description: character.description || '',
    appearance: character.appearance || '',
    personality: character.personality || '',
    imagePrompt: character.imagePrompt || '',
    voiceStyle: character.voiceStyle || '',
    voiceProvider: character.voiceProvider || '',
    voiceSampleUrl: character.voiceSampleUrl || '',
    isGlobal: !!character.isGlobal,
    isCustom: !!character.isCustom,
    source,
  }
  const identityRes = executor.insert(schema.assetIdentities).values({
    dramaId: character.dramaId,
    kind: 'character',
    canonicalName: compact(character.name, 120),
    referenceName: compact(character.name, 120),
    scope: character.isGlobal ? 'global' : 'episode',
    description: characterDescription(fields, character),
    status: 'active',
    metadataJson: jsonText(characterMetadata(fields)),
    createdAt: character.createdAt || ts,
    updatedAt: character.updatedAt || ts,
    deletedAt: null,
  }).run()
  const identityId = Number(identityRes.lastInsertRowid)
  const version = upsertCurrentVersion(executor, {
    identityId,
    prompt: character.imagePrompt || character.description || character.name,
    imageGenerationId: character.selectedImageGenId,
    imageUrl: character.imageUrl,
    localPath: character.localPath,
    source: 'legacy_current_pointer',
    timestamp: ts,
  })
  ensurePrimaryCharacterLegacyLink(executor, identityId, character.id, ts)

  const episodeLinks = executor.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.characterId, character.id)).all() as Array<typeof schema.episodeCharacters.$inferSelect>
  for (const link of episodeLinks) {
    upsertEpisodeOccurrence(executor, {
      identityId,
      versionId: version?.id || null,
      episodeId: link.episodeId,
      source: 'episode_characters',
      timestamp: ts,
    })
  }

  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identityId)).all() as Array<typeof schema.assetIdentities.$inferSelect>
  return { identity, character }
}

function ensurePropIdentityForLegacy(executor: TxExecutor, propId: number, source = 'legacy_projection') {
  const prop = loadProp(executor, propId)
  const existing = identityForPropLegacyId(executor, propId)
  if (existing) return { identity: existing, prop }

  const ts = now()
  assertCanonicalNameAvailable({
    executor,
    dramaId: prop.dramaId,
    name: prop.name,
    excludeLegacy: { kind: 'prop', id: prop.id },
  })
  const identityRes = executor.insert(schema.assetIdentities).values({
    dramaId: prop.dramaId,
    kind: 'prop',
    canonicalName: compact(prop.name, 120),
    referenceName: compact(prop.name, 120),
    scope: prop.isGlobal ? 'global' : 'episode',
    description: compact(prop.description || prop.prompt, 2000),
    status: 'active',
    metadataJson: jsonText({ type: prop.type || '', source }),
    createdAt: prop.createdAt || ts,
    updatedAt: prop.updatedAt || ts,
    deletedAt: null,
  }).run()
  const identityId = Number(identityRes.lastInsertRowid)
  const version = upsertCurrentVersion(executor, {
    identityId,
    prompt: prop.prompt,
    imageGenerationId: prop.selectedImageGenId,
    imageUrl: prop.imageUrl,
    localPath: prop.localPath,
    source: 'legacy_current_pointer',
    timestamp: ts,
  })
  ensurePrimaryPropLegacyLink(executor, identityId, prop.id, ts)

  const episodeLinks = executor.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.propId, prop.id)).all() as Array<typeof schema.episodeProps.$inferSelect>
  for (const link of episodeLinks) {
    upsertEpisodeOccurrence(executor, {
      identityId,
      versionId: version?.id || null,
      episodeId: link.episodeId,
      source: 'episode_props',
      timestamp: ts,
    })
  }

  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identityId)).all() as Array<typeof schema.assetIdentities.$inferSelect>
  return { identity, prop }
}

function ensureSceneIdentityForLegacy(executor: TxExecutor, sceneId: number, source = 'legacy_projection') {
  const scene = loadScene(executor, sceneId)
  const existing = identityForSceneLegacyId(executor, sceneId)
  if (existing) return { identity: existing, scene }

  const ts = now()
  const location = getSceneStorageLocation(scene)
  const name = getSceneReferenceName({ location, time: scene.time || '' })
  assertCanonicalNameAvailable({
    executor,
    dramaId: scene.dramaId,
    name,
    excludeLegacy: { kind: 'scene', id: scene.id },
  })
  const fields: SceneFields = {
    location,
    time: scene.time || '',
    prompt: scene.prompt || '',
    imageUrl: scene.imageUrl,
    localPath: scene.localPath,
    imageGenerationId: scene.selectedImageGenId,
    episodeId: scene.episodeId || null,
    isGlobal: !!scene.isGlobal,
    isCustom: !!scene.isCustom,
    source,
  }
  const identityRes = executor.insert(schema.assetIdentities).values({
    dramaId: scene.dramaId,
    kind: 'scene',
    canonicalName: compact(name, 120),
    referenceName: compact(name, 120),
    scope: scene.isGlobal ? 'global' : 'episode',
    description: sceneDescription(fields, scene),
    status: 'active',
    metadataJson: jsonText(sceneMetadata(fields)),
    createdAt: scene.createdAt || ts,
    updatedAt: scene.updatedAt || ts,
    deletedAt: null,
  }).run()
  const identityId = Number(identityRes.lastInsertRowid)
  const version = upsertCurrentVersion(executor, {
    identityId,
    prompt: scene.prompt || scene.location,
    imageGenerationId: scene.selectedImageGenId,
    imageUrl: scene.imageUrl,
    localPath: scene.localPath,
    source: 'legacy_current_pointer',
    timestamp: ts,
  })
  ensurePrimarySceneLegacyLink(executor, identityId, scene.id, ts)

  const episodeLinks = executor.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.sceneId, scene.id)).all() as Array<typeof schema.episodeScenes.$inferSelect>
  const episodeIds = [
    ...new Set([
      ...episodeLinks.map(link => link.episodeId),
      Number(scene.episodeId || 0),
    ].filter(Boolean)),
  ]
  for (const episodeId of episodeIds) {
    upsertEpisodeOccurrence(executor, {
      identityId,
      versionId: version?.id || null,
      episodeId,
      source: episodeId === Number(scene.episodeId || 0) ? 'scenes.episode_id' : 'episode_scenes',
      timestamp: ts,
    })
  }

  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identityId)).all() as Array<typeof schema.assetIdentities.$inferSelect>
  return { identity, scene }
}

function ensureCustomReferenceIdentityForLegacy(executor: TxExecutor, assetId: number, source = 'legacy_projection') {
  const asset = loadCustomReference(executor, assetId)
  const existing = identityForCustomReferenceLegacyId(executor, assetId)
  if (existing) return { identity: existing, asset }

  const ts = now()
  const name = compact(asset.name, 120) || '自定义参考'
  assertCanonicalNameAvailable({
    executor,
    dramaId: asset.dramaId || 0,
    name,
    excludeLegacy: { kind: 'custom_reference', id: asset.id },
  })
  const identityRes = executor.insert(schema.assetIdentities).values({
    dramaId: asset.dramaId || 0,
    kind: 'custom_reference',
    canonicalName: name,
    referenceName: name,
    scope: asset.episodeId ? 'episode' : 'global',
    description: compact(asset.description, 2000),
    status: 'active',
    metadataJson: jsonText({ type: asset.type || 'image', category: 'custom_reference', source }),
    createdAt: asset.createdAt || ts,
    updatedAt: asset.updatedAt || ts,
    deletedAt: null,
  }).run()
  const identityId = Number(identityRes.lastInsertRowid)
  const version = upsertCurrentVersion(executor, {
    identityId,
    prompt: asset.description || asset.name || undefined,
    imageGenerationId: asset.imageGenId,
    imageUrl: asset.url,
    localPath: asset.localPath || asset.url,
    source: 'legacy_current_pointer',
    timestamp: ts,
  })
  ensurePrimaryCustomReferenceLegacyLink(executor, identityId, asset.id, ts)
  if (asset.episodeId) {
    upsertEpisodeOccurrence(executor, {
      identityId,
      versionId: version?.id || null,
      episodeId: asset.episodeId,
      source: 'legacy_custom_reference',
      timestamp: ts,
    })
  }

  const [identity] = executor.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.id, identityId)).all() as Array<typeof schema.assetIdentities.$inferSelect>
  return { identity, asset }
}

function canonicalPropIdFor(executor: TxExecutor, dramaId: number, propId: number) {
  const canonicalId = canonicalizeLegacyAssetId({ dramaId, kind: 'prop', assetId: propId })
  const prop = loadProp(executor, canonicalId)
  return prop.id
}

function canonicalCharacterIdFor(executor: TxExecutor, dramaId: number, characterId: number) {
  const canonicalId = canonicalizeLegacyAssetId({ dramaId, kind: 'character', assetId: characterId })
  const character = loadCharacter(executor, canonicalId)
  return character.id
}

function canonicalSceneIdFor(executor: TxExecutor, dramaId: number, sceneId: number) {
  const canonicalId = canonicalizeLegacyAssetId({ dramaId, kind: 'scene', assetId: sceneId })
  const scene = loadScene(executor, canonicalId)
  return scene.id
}

function canonicalCustomReferenceIdFor(executor: TxExecutor, dramaId: number, assetId: number) {
  const canonicalId = canonicalizeLegacyCustomReferenceId({ dramaId, assetId })
  const asset = loadCustomReference(executor, canonicalId)
  return asset.id
}

export function createCanonicalCharacterAsset(input: {
  executor?: TxExecutor
  dramaId: number
  episodeId?: number | null
  name: string
  role?: string
  description?: string
  appearance?: string
  personality?: string
  imagePrompt?: string
  voiceStyle?: string | null
  voiceProvider?: string | null
  voiceSampleUrl?: string | null
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  isGlobal?: boolean
  isCustom?: boolean
  source?: string
}) {
  const dramaId = Number(input.dramaId || 0)
  const episodeId = Number(input.episodeId || 0) || 0
  const name = compact(input.name, 120)
  if (!dramaId) throw new Error('drama_id is required')
  if (!name) throw new Error('name is required')
  requireActiveDrama(dramaId)
  if (episodeId) requireActiveEpisodeForDrama(episodeId, dramaId, 'Character episode does not belong to this drama')

  return runCharacterWrite(input.executor, (tx) => {
    const ts = now()
    assertCanonicalNameAvailable({ executor: tx, dramaId, name })
    const fields: CharacterFields = {
      ...input,
      name,
      imageUrl: normalizePath(input.imageUrl || input.localPath) || null,
      localPath: normalizePath(input.localPath || input.imageUrl) || null,
      source: input.source || 'manual',
    }
    const identityRes = tx.insert(schema.assetIdentities).values({
      dramaId,
      kind: 'character',
      canonicalName: name,
      referenceName: name,
      scope: input.isGlobal ? 'global' : 'episode',
      description: characterDescription(fields),
      status: 'active',
      metadataJson: jsonText(characterMetadata(fields)),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    }).run()
    const identityId = Number(identityRes.lastInsertRowid)
    const [identity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identityId)).all()
    const version = upsertCurrentVersion(tx, {
      identityId,
      prompt: characterImagePrompt(fields),
      imageGenerationId: input.imageGenerationId,
      imageUrl: fields.imageUrl,
      localPath: fields.localPath,
      source: fields.source,
      timestamp: ts,
    })
    const characterId = projectCharacterLegacy(tx, { identity, fields, timestamp: ts })
    ensurePrimaryCharacterLegacyLink(tx, identityId, characterId, ts)
    if (episodeId && !input.isGlobal) {
      upsertEpisodeCharacterProjection(tx, { episodeId, characterId, timestamp: ts })
      upsertEpisodeOccurrence(tx, {
        identityId,
        versionId: version?.id || null,
        episodeId,
        source: 'manual_episode_binding',
        timestamp: ts,
      })
    }
    invalidateReferenceResolutionCache({ dramaId, episodeId })
    return tx.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()[0]
  })
}

export function createCanonicalPropAsset(input: {
  executor?: TxExecutor
  dramaId: number
  episodeId?: number | null
  name: string
  type?: string
  description?: string
  prompt?: string
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  isGlobal?: boolean
  isCustom?: boolean
  source?: string
}) {
  const dramaId = Number(input.dramaId || 0)
  const episodeId = Number(input.episodeId || 0) || 0
  const name = compact(input.name, 120)
  if (!dramaId) throw new Error('drama_id is required')
  if (!name) throw new Error('name is required')
  requireActiveDrama(dramaId)
  if (episodeId) requireActiveEpisodeForDrama(episodeId, dramaId, 'Prop episode does not belong to this drama')

  return runCharacterWrite(input.executor, (tx) => {
    const ts = now()
    assertCanonicalNameAvailable({ executor: tx, dramaId, name })
    const fields: PropFields = {
      ...input,
      name,
      imageUrl: normalizePath(input.imageUrl || input.localPath) || null,
      localPath: normalizePath(input.localPath || input.imageUrl) || null,
      source: input.source || 'manual',
    }
    const identityRes = tx.insert(schema.assetIdentities).values({
      dramaId,
      kind: 'prop',
      canonicalName: name,
      referenceName: name,
      scope: input.isGlobal ? 'global' : 'episode',
      description: propDescription(fields),
      status: 'active',
      metadataJson: jsonText(propMetadata(fields)),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    }).run()
    const identityId = Number(identityRes.lastInsertRowid)
    const [identity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identityId)).all()
    const version = upsertCurrentVersion(tx, {
      identityId,
      prompt: propPrompt(fields),
      imageGenerationId: input.imageGenerationId,
      imageUrl: fields.imageUrl,
      localPath: fields.localPath,
      source: fields.source,
      timestamp: ts,
    })
    const propId = projectPropLegacy(tx, { identity, fields, timestamp: ts })
    ensurePrimaryPropLegacyLink(tx, identityId, propId, ts)
    if (episodeId) {
      upsertEpisodePropProjection(tx, { episodeId, propId, timestamp: ts })
      upsertEpisodeOccurrence(tx, {
        identityId,
        versionId: version?.id || null,
        episodeId,
        source: 'manual_episode_binding',
        timestamp: ts,
      })
    }
    invalidateReferenceResolutionCache({ dramaId, episodeId })
    return tx.select().from(schema.props).where(eq(schema.props.id, propId)).all()[0]
  })
}

export function createCanonicalSceneAsset(input: {
  executor?: TxExecutor
  dramaId: number
  episodeId?: number | null
  location: string
  time?: string
  description?: string
  prompt?: string
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  isGlobal?: boolean
  isCustom?: boolean
  source?: string
}) {
  const dramaId = Number(input.dramaId || 0)
  const episodeId = Number(input.episodeId || 0) || 0
  const location = compact(input.location, 120)
  if (!dramaId) throw new Error('drama_id is required')
  if (!location) throw new Error('location is required')
  requireActiveDrama(dramaId)
  if (episodeId) requireActiveEpisodeForDrama(episodeId, dramaId, 'Scene episode does not belong to this drama')

  return runCharacterWrite(input.executor, (tx) => {
    const ts = now()
    const time = compact(input.time, 120)
    const storageLocation = getSceneStorageLocation({ location, time })
    const fields: SceneFields = {
      ...input,
      location: storageLocation,
      time,
      prompt: compact(userFacingAssetPrompt(input.prompt) || storageLocation, 4000) || storageLocation,
      imageUrl: normalizePath(input.imageUrl || input.localPath) || null,
      localPath: normalizePath(input.localPath || input.imageUrl) || null,
      imageGenerationId: Number(input.imageGenerationId || 0) || null,
      episodeId: input.isGlobal ? null : episodeId || null,
      source: input.source || 'manual',
    }
    const name = getSceneReferenceName(fields)
    assertCanonicalNameAvailable({ executor: tx, dramaId, name })
    const identityRes = tx.insert(schema.assetIdentities).values({
      dramaId,
      kind: 'scene',
      canonicalName: name,
      referenceName: name,
      scope: input.isGlobal ? 'global' : 'episode',
      description: sceneDescription(fields),
      status: 'active',
      metadataJson: jsonText(sceneMetadata(fields)),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    }).run()
    const identityId = Number(identityRes.lastInsertRowid)
    const [identity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identityId)).all()
    const version = upsertCurrentVersion(tx, {
      identityId,
      prompt: scenePrompt(fields),
      imageGenerationId: fields.imageGenerationId,
      imageUrl: fields.imageUrl,
      localPath: fields.localPath,
      source: fields.source,
      timestamp: ts,
    })
    const sceneId = projectSceneLegacy(tx, { identity, fields, timestamp: ts })
    ensurePrimarySceneLegacyLink(tx, identityId, sceneId, ts)
    if (episodeId && !input.isGlobal) {
      upsertEpisodeSceneProjection(tx, { episodeId, sceneId, timestamp: ts })
      upsertEpisodeOccurrence(tx, {
        identityId,
        versionId: version?.id || null,
        episodeId,
        source: 'manual_episode_binding',
        timestamp: ts,
      })
    }
    invalidateReferenceResolutionCache({ dramaId, episodeId })
    return tx.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).all()[0]
  })
}

export function createCanonicalCustomReferenceAsset(input: {
  dramaId: number
  episodeId?: number | null
  name: string
  description?: string
  type?: string
  imageUrl?: string | null
  localPath?: string | null
  imageGenerationId?: number | null
  isGlobal?: boolean
  source?: string
}) {
  const dramaId = Number(input.dramaId || 0)
  const episodeId = Number(input.episodeId || 0) || 0
  const name = compact(input.name, 120)
  if (!dramaId) throw new Error('drama_id is required')
  if (!name) throw new Error('name is required')
  requireActiveDrama(dramaId)
  if (episodeId) requireActiveEpisodeForDrama(episodeId, dramaId, 'Custom reference episode does not belong to this drama')

  return db.transaction((tx) => {
    const ts = now()
    assertCanonicalNameAvailable({ executor: tx, dramaId, name })
    const fields: CustomReferenceFields = {
      ...input,
      name,
      episodeId,
      imageUrl: normalizePath(input.imageUrl || input.localPath) || null,
      localPath: normalizePath(input.localPath || input.imageUrl) || null,
      type: compact(input.type, 80) || 'image',
      source: input.source || 'manual',
    }
    const identityRes = tx.insert(schema.assetIdentities).values({
      dramaId,
      kind: 'custom_reference',
      canonicalName: name,
      referenceName: name,
      scope: input.isGlobal ? 'global' : 'episode',
      description: compact(input.description, 2000),
      status: 'active',
      metadataJson: jsonText(customReferenceMetadata(fields)),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    }).run()
    const identityId = Number(identityRes.lastInsertRowid)
    const [identity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identityId)).all()
    const version = upsertCurrentVersion(tx, {
      identityId,
      prompt: compact(input.description || name, 4000),
      imageGenerationId: input.imageGenerationId,
      imageUrl: fields.imageUrl,
      localPath: fields.localPath,
      source: fields.source,
      timestamp: ts,
    })
    const assetId = projectCustomReferenceLegacy(tx, { identity, fields, timestamp: ts })
    ensurePrimaryCustomReferenceLegacyLink(tx, identityId, assetId, ts)
    if (episodeId) {
      upsertEpisodeOccurrence(tx, {
        identityId,
        versionId: version?.id || null,
        episodeId,
        source: 'manual_episode_binding',
        timestamp: ts,
      })
    }
    invalidateReferenceResolutionCache({ dramaId, episodeId })
    return tx.select().from(schema.assets).where(eq(schema.assets.id, assetId)).all()[0]
  })
}

export function updateCanonicalPropAsset(input: {
  propId: number
  fields: PropFields
}) {
  const requestedPropId = Number(input.propId || 0)
  if (!requestedPropId) throw new Error('Prop not found')

  return db.transaction((tx) => {
    const requested = loadProp(tx, requestedPropId)
    const propId = canonicalPropIdFor(tx, requested.dramaId, requestedPropId)
    const { identity, prop } = ensurePropIdentityForLegacy(tx, propId, 'legacy_projection')
    const ts = now()
    const name = input.fields.name !== undefined ? compact(input.fields.name, 120) : prop.name
    if (!name) throw new Error('name is required')
    if (name !== prop.name || name !== compact(identity.referenceName || identity.canonicalName, 120)) {
      assertCanonicalNameAvailable({
        executor: tx,
        dramaId: prop.dramaId,
        name,
        excludeIdentityId: identity.id,
        excludeLegacy: { kind: 'prop', id: prop.id },
      })
    }

    const previousName = compact(identity.referenceName || identity.canonicalName || prop.name, 120)
    const nextScope: 'global' | 'episode' = input.fields.isGlobal !== undefined
      ? input.fields.isGlobal ? 'global' : 'episode'
      : identity.scope === 'global' ? 'global' : 'episode'
    const nextDescription = propDescription(input.fields, prop)
    const nextMetadataBase = previousName && previousName !== name
      ? metadataWithAlias(propMetadata(input.fields, identity), previousName)
      : propMetadata(input.fields, identity)
    const nextMetadata = input.fields.isGlobal !== undefined
      ? withManualScopeMetadata(nextMetadataBase, nextScope, ts)
      : nextMetadataBase
    tx.update(schema.assetIdentities)
      .set({
        canonicalName: name,
        referenceName: name,
        scope: nextScope,
        description: nextDescription,
        metadataJson: jsonText(nextMetadata),
        updatedAt: ts,
        deletedAt: null,
        status: 'active',
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()

    if (
      input.fields.imageUrl !== undefined
      || input.fields.localPath !== undefined
      || input.fields.imageGenerationId !== undefined
    ) {
      upsertCurrentVersion(tx, {
        identityId: identity.id,
        prompt: propPrompt(input.fields, prop),
        imageGenerationId: input.fields.imageGenerationId,
        imageUrl: input.fields.imageUrl,
        localPath: input.fields.localPath,
        source: input.fields.source || 'manual_update',
        timestamp: ts,
      })
    }

    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    const projectedPropId = projectPropLegacy(tx, {
      identity: updatedIdentity,
      propId: prop.id,
      fields: {
        ...input.fields,
        prompt: propPrompt(input.fields, prop),
        isCustom: input.fields.isCustom !== undefined ? input.fields.isCustom : !!prop.isCustom,
      },
      timestamp: ts,
    })
    ensurePrimaryPropLegacyLink(tx, identity.id, projectedPropId, ts)
    invalidateReferenceResolutionCache({ dramaId: prop.dramaId })
    return tx.select().from(schema.props).where(eq(schema.props.id, projectedPropId)).all()[0]
  })
}

export function updateCanonicalSceneAsset(input: {
  executor?: TxExecutor
  sceneId: number
  fields: SceneFields
}) {
  const requestedSceneId = Number(input.sceneId || 0)
  if (!requestedSceneId) throw new Error('Scene not found')

  return runCharacterWrite(input.executor, (tx) => {
    const requested = loadScene(tx, requestedSceneId)
    const sceneId = canonicalSceneIdFor(tx, requested.dramaId, requestedSceneId)
    const { identity, scene } = ensureSceneIdentityForLegacy(tx, sceneId, 'legacy_projection')
    const ts = now()
    const rawLocation = input.fields.location !== undefined ? compact(input.fields.location, 120) : scene.location
    const time = input.fields.time !== undefined ? compact(input.fields.time, 120) : compact(scene.time, 120)
    const location = getSceneStorageLocation({ location: rawLocation, time })
    if (!location) throw new Error('location is required')
    const name = getSceneReferenceName({ location, time })
    if (name !== getSceneReferenceName(scene) || name !== compact(identity.referenceName || identity.canonicalName, 120)) {
      assertCanonicalNameAvailable({
        executor: tx,
        dramaId: scene.dramaId,
        name,
        excludeIdentityId: identity.id,
        excludeLegacy: { kind: 'scene', id: scene.id },
      })
    }

    const previousName = compact(identity.referenceName || identity.canonicalName || getSceneReferenceName(scene), 120)
    const nextFields = {
      ...input.fields,
      location,
      time,
    }
    const nextScope: 'global' | 'episode' = input.fields.isGlobal !== undefined
      ? input.fields.isGlobal ? 'global' : 'episode'
      : identity.scope === 'global' ? 'global' : 'episode'
    const nextPrompt = scenePrompt(nextFields, scene)
    const nextDescription = sceneDescription(nextFields, scene)
    const nextMetadataBase = previousName && previousName !== name
      ? metadataWithAlias(sceneMetadata(nextFields, identity), previousName)
      : sceneMetadata(nextFields, identity)
    const nextMetadata = input.fields.isGlobal !== undefined
      ? withManualScopeMetadata(nextMetadataBase, nextScope, ts)
      : nextMetadataBase
    tx.update(schema.assetIdentities)
      .set({
        canonicalName: name,
        referenceName: name,
        scope: nextScope,
        description: nextDescription,
        metadataJson: jsonText(nextMetadata),
        updatedAt: ts,
        deletedAt: null,
        status: 'active',
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()

    if (
      input.fields.imageUrl !== undefined
      || input.fields.localPath !== undefined
      || input.fields.imageGenerationId !== undefined
    ) {
      upsertCurrentVersion(tx, {
        identityId: identity.id,
        prompt: nextPrompt,
        imageGenerationId: input.fields.imageGenerationId,
        imageUrl: input.fields.imageUrl,
        localPath: input.fields.localPath,
        source: input.fields.source || 'manual_update',
        timestamp: ts,
      })
    }

    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    assertAssetOccurrenceStoreAvailable(tx, identity.id)
    const primaryId = primarySceneLink(tx, identity.id)?.legacyId || scene.id
    projectSceneLegacy(tx, {
      identity: updatedIdentity,
      sceneId: primaryId,
      fields: {
        ...nextFields,
        prompt: nextPrompt,
        isCustom: input.fields.isCustom !== undefined ? input.fields.isCustom : !!scene.isCustom,
      },
      timestamp: ts,
    })
    ensurePrimarySceneLegacyLink(tx, identity.id, primaryId, ts)
    invalidateReferenceResolutionCache({ dramaId: scene.dramaId })
    return tx.select().from(schema.scenes).where(eq(schema.scenes.id, primaryId)).all()[0]
  })
}

export function updateCanonicalCharacterAsset(input: {
  executor?: TxExecutor
  characterId: number
  fields: CharacterFields
}) {
  const requestedCharacterId = Number(input.characterId || 0)
  if (!requestedCharacterId) throw new Error('Character not found')

  return runCharacterWrite(input.executor, (tx) => {
    const requested = loadCharacter(tx, requestedCharacterId)
    const characterId = canonicalCharacterIdFor(tx, requested.dramaId, requestedCharacterId)
    const { identity, character } = ensureCharacterIdentityForLegacy(tx, characterId, 'legacy_projection')
    const ts = now()
    const name = input.fields.name !== undefined ? compact(input.fields.name, 120) : character.name
    if (!name) throw new Error('name is required')
    if (name !== character.name || name !== compact(identity.referenceName || identity.canonicalName, 120)) {
      assertCanonicalNameAvailable({
        executor: tx,
        dramaId: character.dramaId,
        name,
        excludeIdentityId: identity.id,
        excludeLegacy: { kind: 'character', id: character.id },
      })
    }

    const previousName = compact(identity.referenceName || identity.canonicalName || character.name, 120)
    const nextScope: 'global' | 'episode' = input.fields.isGlobal !== undefined
      ? input.fields.isGlobal ? 'global' : 'episode'
      : identity.scope === 'global' ? 'global' : 'episode'
    const nextDescription = characterDescription(input.fields, character)
    const nextMetadataBase = previousName && previousName !== name
      ? metadataWithAlias(characterMetadata(input.fields, identity), previousName)
      : characterMetadata(input.fields, identity)
    const nextMetadata = input.fields.isGlobal !== undefined
      ? withManualScopeMetadata(nextMetadataBase, nextScope, ts)
      : nextMetadataBase
    tx.update(schema.assetIdentities)
      .set({
        canonicalName: name,
        referenceName: name,
        scope: nextScope,
        description: nextDescription,
        metadataJson: jsonText(nextMetadata),
        updatedAt: ts,
        deletedAt: null,
        status: 'active',
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()

    if (
      input.fields.imageUrl !== undefined
      || input.fields.localPath !== undefined
      || input.fields.imageGenerationId !== undefined
    ) {
      upsertCurrentVersion(tx, {
        identityId: identity.id,
        prompt: characterImagePrompt(input.fields, character),
        imageGenerationId: input.fields.imageGenerationId,
        imageUrl: input.fields.imageUrl,
        localPath: input.fields.localPath,
        source: input.fields.source || 'manual_update',
        timestamp: ts,
      })
    }

    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    assertAssetOccurrenceStoreAvailable(tx, identity.id)
    const primaryId = primaryCharacterLink(tx, identity.id)?.legacyId || character.id
    const definedFieldKeys = Object.entries(input.fields)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key)
    const voiceOnly = (
      definedFieldKeys.every(key => ['voiceStyle', 'voiceProvider', 'voiceSampleUrl', 'source'].includes(key))
      && (
        input.fields.voiceStyle !== undefined
        || input.fields.voiceProvider !== undefined
        || input.fields.voiceSampleUrl !== undefined
      )
    )
    if (voiceOnly) {
      projectCharacterVoiceLegacy(tx, {
        identity: updatedIdentity,
        characterIds: characterLegacyIdsForIdentity(tx, identity.id, primaryId),
        fields: input.fields,
        timestamp: ts,
      })
    } else {
      const voiceKeys = ['voiceStyle', 'voiceProvider', 'voiceSampleUrl']
      const hasVoiceFields = voiceKeys.some(key => input.fields[key as keyof CharacterFields] !== undefined)
      if (hasVoiceFields) {
        projectCharacterVoiceLegacy(tx, {
          identity: updatedIdentity,
          characterIds: characterLegacyIdsForIdentity(tx, identity.id, primaryId),
          fields: input.fields,
          timestamp: ts,
        })
      }
      projectCharacterLegacy(tx, {
        identity: updatedIdentity,
        characterId: primaryId,
        fields: {
          ...input.fields,
          imagePrompt: characterImagePrompt(input.fields, character),
          isCustom: input.fields.isCustom !== undefined ? input.fields.isCustom : !!character.isCustom,
        },
        timestamp: ts,
      })
    }
    if (primaryId === character.id) {
      ensurePrimaryCharacterLegacyLink(tx, identity.id, primaryId, ts)
    } else {
      ensurePrimaryCharacterLegacyLink(tx, identity.id, primaryId, ts)
      ensureSecondaryCharacterLegacyLink(tx, identity.id, character.id, ts)
    }
    invalidateReferenceResolutionCache({ dramaId: character.dramaId })
    return tx.select().from(schema.characters).where(eq(schema.characters.id, primaryId)).all()[0]
  })
}

export function archiveCanonicalCharacterAsset(input: number | { executor?: TxExecutor; characterId: number }) {
  const requestedCharacterId = Number(typeof input === 'number' ? input : input.characterId || 0)
  if (!requestedCharacterId) throw new Error('Character not found')
  return runCharacterWrite(typeof input === 'number' ? undefined : input.executor, (tx) => {
    const requested = loadCharacter(tx, requestedCharacterId)
    const canonicalCharacterId = canonicalCharacterIdFor(tx, requested.dramaId, requestedCharacterId)
    const { identity, character } = ensureCharacterIdentityForLegacy(tx, canonicalCharacterId, 'legacy_projection')
    const ts = now()
    tx.update(schema.assetIdentities)
      .set({
        status: 'archived',
        deletedAt: ts,
        updatedAt: ts,
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()
    const [archivedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    const projectedId = primaryCharacterLink(tx, identity.id)?.legacyId || character.id
    projectCharacterLegacy(tx, {
      identity: archivedIdentity,
      characterId: projectedId,
      fields: { isCustom: !!character.isCustom },
      timestamp: ts,
    })
    ensurePrimaryCharacterLegacyLink(tx, identity.id, projectedId, ts)
    invalidateReferenceResolutionCache({ dramaId: character.dramaId })
    return tx.select().from(schema.characters).where(eq(schema.characters.id, projectedId)).all()[0]
  })
}

export function archiveCanonicalSceneAsset(input: number | { executor?: TxExecutor; sceneId: number }) {
  const requestedSceneId = Number(typeof input === 'number' ? input : input.sceneId || 0)
  if (!requestedSceneId) throw new Error('Scene not found')
  return runCharacterWrite(typeof input === 'number' ? undefined : input.executor, (tx) => {
    const requested = loadScene(tx, requestedSceneId)
    const canonicalSceneId = canonicalSceneIdFor(tx, requested.dramaId, requestedSceneId)
    const { identity, scene } = ensureSceneIdentityForLegacy(tx, canonicalSceneId, 'legacy_projection')
    const ts = now()
    tx.update(schema.assetIdentities)
      .set({
        status: 'archived',
        deletedAt: ts,
        updatedAt: ts,
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()
    const [archivedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    const projectedId = primarySceneLink(tx, identity.id)?.legacyId || scene.id
    projectSceneLegacy(tx, {
      identity: archivedIdentity,
      sceneId: projectedId,
      fields: { isCustom: !!scene.isCustom, episodeId: scene.episodeId || null },
      timestamp: ts,
    })
    ensurePrimarySceneLegacyLink(tx, identity.id, projectedId, ts)
    invalidateReferenceResolutionCache({ dramaId: scene.dramaId, episodeId: scene.episodeId || undefined })
    return tx.select().from(schema.scenes).where(eq(schema.scenes.id, projectedId)).all()[0]
  })
}

export function linkCanonicalCharacterToEpisode(input: {
  executor?: TxExecutor
  characterId: number
  episodeId: number
  source?: string
}) {
  const requestedCharacterId = Number(input.characterId || 0)
  const episodeId = Number(input.episodeId || 0)
  if (!requestedCharacterId || !episodeId) throw new Error('Character not found')
  return runCharacterWrite(input.executor, (tx) => {
    const requested = loadCharacter(tx, requestedCharacterId)
    requireActiveEpisodeForDrama(episodeId, requested.dramaId, 'Character episode does not belong to this drama')
    const canonicalCharacterId = canonicalCharacterIdFor(tx, requested.dramaId, requestedCharacterId)
    const { identity } = ensureCharacterIdentityForLegacy(tx, canonicalCharacterId, 'legacy_projection')
    const ts = now()
    const primaryId = primaryCharacterLink(tx, identity.id)?.legacyId || canonicalCharacterId
    const version = currentVersionForIdentity(tx, identity.id)
    upsertEpisodeCharacterProjection(tx, { episodeId, characterId: primaryId, timestamp: ts })
    upsertEpisodeOccurrence(tx, {
      identityId: identity.id,
      versionId: version?.id || null,
      episodeId,
      source: input.source || 'episode_characters',
      timestamp: ts,
    })
    maybeAutoPromoteIdentityScope(tx, identity.id)
    invalidateReferenceResolutionCache({ dramaId: requested.dramaId, episodeId })
    return { characterId: primaryId }
  })
}

export function linkCanonicalSceneToEpisode(input: {
  executor?: TxExecutor
  sceneId: number
  episodeId: number
  source?: string
}) {
  const requestedSceneId = Number(input.sceneId || 0)
  const episodeId = Number(input.episodeId || 0)
  if (!requestedSceneId || !episodeId) throw new Error('Scene not found')
  return runCharacterWrite(input.executor, (tx) => {
    const requested = loadScene(tx, requestedSceneId)
    requireActiveEpisodeForDrama(episodeId, requested.dramaId, 'Scene episode does not belong to this drama')
    const canonicalSceneId = canonicalSceneIdFor(tx, requested.dramaId, requestedSceneId)
    const { identity } = ensureSceneIdentityForLegacy(tx, canonicalSceneId, 'legacy_projection')
    const ts = now()
    const primaryId = primarySceneLink(tx, identity.id)?.legacyId || canonicalSceneId
    const version = currentVersionForIdentity(tx, identity.id)
    upsertEpisodeSceneProjection(tx, { episodeId, sceneId: primaryId, timestamp: ts })
    upsertEpisodeOccurrence(tx, {
      identityId: identity.id,
      versionId: version?.id || null,
      episodeId,
      source: input.source || 'episode_scenes',
      timestamp: ts,
    })
    maybeAutoPromoteIdentityScope(tx, identity.id)
    invalidateReferenceResolutionCache({ dramaId: requested.dramaId, episodeId })
    return { sceneId: primaryId }
  })
}

export function linkCanonicalPropToEpisode(input: {
  executor?: TxExecutor
  propId: number
  episodeId: number
  source?: string
}) {
  const requestedPropId = Number(input.propId || 0)
  const episodeId = Number(input.episodeId || 0)
  if (!requestedPropId || !episodeId) throw new Error('Prop not found')
  return runCharacterWrite(input.executor, (tx) => {
    const requested = loadProp(tx, requestedPropId)
    requireActiveEpisodeForDrama(episodeId, requested.dramaId, 'Prop episode does not belong to this drama')
    const canonicalPropId = canonicalPropIdFor(tx, requested.dramaId, requestedPropId)
    const { identity } = ensurePropIdentityForLegacy(tx, canonicalPropId, 'legacy_projection')
    const ts = now()
    const primaryId = primaryPropLink(tx, identity.id)?.legacyId || canonicalPropId
    const version = currentVersionForIdentity(tx, identity.id)
    upsertEpisodePropProjection(tx, { episodeId, propId: primaryId, timestamp: ts })
    upsertEpisodeOccurrence(tx, {
      identityId: identity.id,
      versionId: version?.id || null,
      episodeId,
      source: input.source || 'episode_props',
      timestamp: ts,
    })
    maybeAutoPromoteIdentityScope(tx, identity.id)
    invalidateReferenceResolutionCache({ dramaId: requested.dramaId, episodeId })
    return { propId: primaryId }
  })
}

export function unlinkCanonicalCharacterFromEpisode(input: {
  executor?: TxExecutor
  characterId: number
  episodeId: number
}) {
  const requestedCharacterId = Number(input.characterId || 0)
  const episodeId = Number(input.episodeId || 0)
  if (!requestedCharacterId || !episodeId) throw new Error('Character not found')
  return runCharacterWrite(input.executor, (tx) => {
    const requested = loadCharacter(tx, requestedCharacterId)
    requireActiveEpisodeForDrama(episodeId, requested.dramaId, 'Character episode does not belong to this drama')
    const canonicalCharacterId = canonicalCharacterIdFor(tx, requested.dramaId, requestedCharacterId)
    const { identity } = ensureCharacterIdentityForLegacy(tx, canonicalCharacterId, 'legacy_projection')
    const linkedLegacyCharacterIds = [
      ...new Set([
        canonicalCharacterId,
        ...tx.select().from(schema.assetLegacyLinks)
          .where(and(
            eq(schema.assetLegacyLinks.assetIdentityId, identity.id),
            eq(schema.assetLegacyLinks.legacyKind, 'character'),
          ))
          .all()
          .map((link: typeof schema.assetLegacyLinks.$inferSelect) => link.legacyId),
      ]),
    ]
    const linkedIds = tx.select().from(schema.episodeCharacters)
      .where(and(
        eq(schema.episodeCharacters.episodeId, episodeId),
        inArray(schema.episodeCharacters.characterId, linkedLegacyCharacterIds),
      )).all()
    tx.delete(schema.episodeCharacters)
      .where(and(
        eq(schema.episodeCharacters.episodeId, episodeId),
        inArray(schema.episodeCharacters.characterId, linkedLegacyCharacterIds),
      ))
      .run()
    tx.delete(schema.assetOccurrences)
      .where(and(
        eq(schema.assetOccurrences.assetIdentityId, identity.id),
        eq(schema.assetOccurrences.episodeId, episodeId),
        isNull(schema.assetOccurrences.storyboardId),
      ))
      .run()
    invalidateReferenceResolutionCache({ dramaId: requested.dramaId, episodeId })
    return { unlinked: linkedIds.length }
  })
}

export function unlinkCanonicalSceneFromEpisode(input: {
  executor?: TxExecutor
  sceneId: number
  episodeId: number
}) {
  const requestedSceneId = Number(input.sceneId || 0)
  const episodeId = Number(input.episodeId || 0)
  if (!requestedSceneId || !episodeId) throw new Error('Scene not found')
  return runCharacterWrite(input.executor, (tx) => {
    const requested = loadScene(tx, requestedSceneId)
    requireActiveEpisodeForDrama(episodeId, requested.dramaId, 'Scene episode does not belong to this drama')
    const canonicalSceneId = canonicalSceneIdFor(tx, requested.dramaId, requestedSceneId)
    const { identity } = ensureSceneIdentityForLegacy(tx, canonicalSceneId, 'legacy_projection')
    const linkedLegacySceneIds = [
      ...new Set([
        canonicalSceneId,
        ...tx.select().from(schema.assetLegacyLinks)
          .where(and(
            eq(schema.assetLegacyLinks.assetIdentityId, identity.id),
            eq(schema.assetLegacyLinks.legacyKind, 'scene'),
          ))
          .all()
          .map((link: typeof schema.assetLegacyLinks.$inferSelect) => link.legacyId),
      ]),
    ]
    const linkedIds = tx.select().from(schema.episodeScenes)
      .where(and(
        eq(schema.episodeScenes.episodeId, episodeId),
        inArray(schema.episodeScenes.sceneId, linkedLegacySceneIds),
      )).all()
    tx.delete(schema.episodeScenes)
      .where(and(
        eq(schema.episodeScenes.episodeId, episodeId),
        inArray(schema.episodeScenes.sceneId, linkedLegacySceneIds),
      ))
      .run()
    tx.update(schema.scenes)
      .set({ episodeId: null, updatedAt: now() })
      .where(and(
        eq(schema.scenes.episodeId, episodeId),
        inArray(schema.scenes.id, linkedLegacySceneIds),
      ))
      .run()
    tx.delete(schema.assetOccurrences)
      .where(and(
        eq(schema.assetOccurrences.assetIdentityId, identity.id),
        eq(schema.assetOccurrences.episodeId, episodeId),
        isNull(schema.assetOccurrences.storyboardId),
      ))
      .run()
    invalidateReferenceResolutionCache({ dramaId: requested.dramaId, episodeId })
    return { unlinked: linkedIds.length }
  })
}

export function setCurrentCharacterVersionFromGeneration(input: {
  characterId: number
  generationId: number
  imagePath: string
  prompt?: string | null
}) {
  const characterId = Number(input.characterId || 0)
  const generationId = Number(input.generationId || 0)
  if (!characterId || !generationId) throw new Error('Character not found')
  return db.transaction((tx) => {
    const character = loadCharacter(tx, characterId)
    const canonicalCharacterId = canonicalCharacterIdFor(tx, character.dramaId, characterId)
    const { identity } = ensureCharacterIdentityForLegacy(tx, canonicalCharacterId, 'legacy_projection')
    const ts = now()
    const version = upsertCurrentVersion(tx, {
      identityId: identity.id,
      prompt: input.prompt || character.imagePrompt || character.description || character.name || undefined,
      imageGenerationId: generationId,
      imageUrl: input.imagePath,
      localPath: input.imagePath,
      source: 'history_select',
      timestamp: ts,
    })
    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    assertAssetOccurrenceStoreAvailable(tx, identity.id)
    const projectedCharacterId = primaryCharacterLink(tx, identity.id)?.legacyId || canonicalCharacterId
    projectCharacterLegacy(tx, {
      identity: updatedIdentity,
      characterId: projectedCharacterId,
      fields: {
        imagePrompt: character.imagePrompt || undefined,
        isCustom: !!character.isCustom,
      },
      timestamp: ts,
    })
    ensurePrimaryCharacterLegacyLink(tx, identity.id, projectedCharacterId, ts)
    maybeAutoPromoteIdentityScope(tx, identity.id)
    invalidateCharacterReferenceChange(tx, {
      dramaId: character.dramaId,
      identity,
      characterIds: characterLegacyIdsForIdentity(tx, identity.id, projectedCharacterId),
    })
    return {
      characterId: projectedCharacterId,
      versionId: version?.id || null,
    }
  })
}

export function setCurrentSceneVersionFromGeneration(input: {
  sceneId: number
  generationId: number
  imagePath: string
  prompt?: string | null
}) {
  const sceneId = Number(input.sceneId || 0)
  const generationId = Number(input.generationId || 0)
  if (!sceneId || !generationId) throw new Error('Scene not found')
  return db.transaction((tx) => {
    const scene = loadScene(tx, sceneId)
    const canonicalSceneId = canonicalSceneIdFor(tx, scene.dramaId, sceneId)
    const { identity } = ensureSceneIdentityForLegacy(tx, canonicalSceneId, 'legacy_projection')
    const ts = now()
    const version = upsertCurrentVersion(tx, {
      identityId: identity.id,
      prompt: firstUserFacingAssetPrompt(input.prompt, scene.prompt, scene.location),
      imageGenerationId: generationId,
      imageUrl: input.imagePath,
      localPath: input.imagePath,
      source: 'history_select',
      timestamp: ts,
    })
    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    assertAssetOccurrenceStoreAvailable(tx, identity.id)
    const projectedSceneId = primarySceneLink(tx, identity.id)?.legacyId || canonicalSceneId
    projectSceneLegacy(tx, {
      identity: updatedIdentity,
      sceneId: projectedSceneId,
      fields: {
        prompt: scene.prompt || undefined,
        isCustom: !!scene.isCustom,
        episodeId: scene.episodeId || null,
      },
      timestamp: ts,
    })
    ensurePrimarySceneLegacyLink(tx, identity.id, projectedSceneId, ts)
    maybeAutoPromoteIdentityScope(tx, identity.id)
    invalidateSceneReferenceChange(tx, {
      dramaId: scene.dramaId,
      identity,
      sceneIds: linkedLegacyIdsForIdentity(tx, identity.id, 'scene', projectedSceneId),
    })
    return {
      sceneId: projectedSceneId,
      versionId: version?.id || null,
    }
  })
}

export function setCanonicalCharacterVoice(input: {
  executor?: TxExecutor
  characterId: number
  voiceStyle?: string | null
  voiceProvider?: string | null
  voiceSampleUrl?: string | null
}) {
  return updateCanonicalCharacterAsset({
    executor: input.executor,
    characterId: input.characterId,
    fields: {
      voiceStyle: input.voiceStyle,
      voiceProvider: input.voiceProvider,
      voiceSampleUrl: input.voiceSampleUrl,
      source: 'voice_assignment',
    },
  })
}

export function setCanonicalCharacterVoiceSample(input: {
  executor?: TxExecutor
  characterId: number
  voiceSampleUrl: string | null
}) {
  return updateCanonicalCharacterAsset({
    executor: input.executor,
    characterId: input.characterId,
    fields: {
      voiceSampleUrl: input.voiceSampleUrl,
      source: 'voice_sample',
    },
  })
}

export function clearCanonicalCharacterVoice(input: {
  executor?: TxExecutor
  characterId: number
  source?: string
}) {
  return updateCanonicalCharacterAsset({
    executor: input.executor,
    characterId: input.characterId,
    fields: {
      voiceStyle: null,
      voiceProvider: null,
      voiceSampleUrl: null,
      source: input.source || 'voice_clear',
    },
  })
}

export function updateCanonicalCustomReferenceAsset(input: {
  assetId: number
  fields: CustomReferenceFields
}) {
  const requestedAssetId = Number(input.assetId || 0)
  if (!requestedAssetId) throw new Error('Custom reference not found')

  return db.transaction((tx) => {
    const requested = loadCustomReference(tx, requestedAssetId)
    const assetId = canonicalCustomReferenceIdFor(tx, requested.dramaId || 0, requestedAssetId)
    const { identity, asset } = ensureCustomReferenceIdentityForLegacy(tx, assetId, 'legacy_projection')
    const ts = now()
    const name = input.fields.name !== undefined
      ? compact(input.fields.name, 120)
      : compact(asset.name, 120) || '自定义参考'
    if (!name) throw new Error('name is required')
    if (name !== asset.name || name !== compact(identity.referenceName || identity.canonicalName, 120)) {
      assertCanonicalNameAvailable({
        executor: tx,
        dramaId: asset.dramaId || 0,
        name,
        excludeIdentityId: identity.id,
        excludeLegacy: { kind: 'custom_reference', id: asset.id },
      })
    }

    const previousName = compact(identity.referenceName || identity.canonicalName || asset.name, 120)
    const nextEpisodeId = input.fields.episodeId !== undefined
      ? Number(input.fields.episodeId || 0) || null
      : asset.episodeId || null
    if (nextEpisodeId) {
      requireActiveEpisodeForDrama(nextEpisodeId, asset.dramaId || 0, 'Custom reference episode does not belong to this drama')
    }
    const nextScope = input.fields.isGlobal !== undefined
      ? input.fields.isGlobal ? 'global' : 'episode'
      : (nextEpisodeId ? 'episode' : identity.scope)
    const previousEpisodeId = Number(asset.episodeId || 0) || null
    const previousWasGlobal = identity.scope === 'global' || !previousEpisodeId
    const nextIsGlobal = nextScope === 'global'
    const nextDescription = input.fields.description !== undefined
      ? compact(input.fields.description, 2000)
      : compact(identity.description || asset.description, 2000)
    const nextMetadata = previousName && previousName !== name
      ? metadataWithAlias(customReferenceMetadata(input.fields, identity), previousName)
      : customReferenceMetadata(input.fields, identity)
    tx.update(schema.assetIdentities)
      .set({
        canonicalName: name,
        referenceName: name,
        scope: nextScope,
        description: nextDescription,
        metadataJson: jsonText(nextMetadata),
        updatedAt: ts,
        deletedAt: null,
        status: 'active',
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()

    if (
      input.fields.imageUrl !== undefined
      || input.fields.localPath !== undefined
      || input.fields.imageGenerationId !== undefined
    ) {
      upsertCurrentVersion(tx, {
        identityId: identity.id,
        prompt: nextDescription || name,
        imageGenerationId: input.fields.imageGenerationId,
        imageUrl: input.fields.imageUrl,
        localPath: input.fields.localPath,
        source: input.fields.source || 'manual_update',
        timestamp: ts,
      })
    }

    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    const projectedAssetId = projectCustomReferenceLegacy(tx, {
      identity: updatedIdentity,
      assetId: asset.id,
      fields: {
        ...input.fields,
        episodeId: nextScope === 'global' ? null : nextEpisodeId,
        type: input.fields.type !== undefined ? input.fields.type : asset.type || 'image',
      },
      timestamp: ts,
    })
    ensurePrimaryCustomReferenceLegacyLink(tx, identity.id, projectedAssetId, ts)
    if (nextEpisodeId) {
      const version = currentVersionForIdentity(tx, identity.id)
      upsertEpisodeOccurrence(tx, {
        identityId: identity.id,
        versionId: version?.id || null,
        episodeId: nextEpisodeId,
        source: 'manual_episode_binding',
        timestamp: ts,
      })
    }
    if (previousWasGlobal || nextIsGlobal) {
      invalidateReferenceResolutionCache({ dramaId: asset.dramaId || 0 })
    } else {
      invalidateReferenceResolutionCache({
        dramaId: asset.dramaId || 0,
        episodeIds: uniqPositiveIds([previousEpisodeId, nextEpisodeId]),
      })
    }
    return tx.select().from(schema.assets).where(eq(schema.assets.id, projectedAssetId)).all()[0]
  })
}

export function archiveCanonicalPropAsset(propId: number) {
  const requestedPropId = Number(propId || 0)
  if (!requestedPropId) throw new Error('Prop not found')
  return db.transaction((tx) => {
    const requested = loadProp(tx, requestedPropId)
    const canonicalPropId = canonicalPropIdFor(tx, requested.dramaId, requestedPropId)
    const { identity, prop } = ensurePropIdentityForLegacy(tx, canonicalPropId, 'legacy_projection')
    const ts = now()
    tx.update(schema.assetIdentities)
      .set({
        status: 'archived',
        deletedAt: ts,
        updatedAt: ts,
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()
    const [archivedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    projectPropLegacy(tx, {
      identity: archivedIdentity,
      propId: prop.id,
      fields: { isCustom: !!prop.isCustom },
      timestamp: ts,
    })
    ensurePrimaryPropLegacyLink(tx, identity.id, prop.id, ts)
    invalidateReferenceResolutionCache({ dramaId: prop.dramaId })
    return tx.select().from(schema.props).where(eq(schema.props.id, prop.id)).all()[0]
  })
}

export function archiveCanonicalCustomReferenceAsset(assetId: number) {
  const requestedAssetId = Number(assetId || 0)
  if (!requestedAssetId) throw new Error('Custom reference not found')
  return db.transaction((tx) => {
    const requested = loadCustomReference(tx, requestedAssetId)
    const canonicalAssetId = canonicalCustomReferenceIdFor(tx, requested.dramaId || 0, requestedAssetId)
    const { identity, asset } = ensureCustomReferenceIdentityForLegacy(tx, canonicalAssetId, 'legacy_projection')
    const ts = now()
    tx.update(schema.assetIdentities)
      .set({
        status: 'archived',
        deletedAt: ts,
        updatedAt: ts,
      })
      .where(eq(schema.assetIdentities.id, identity.id))
      .run()
    const [archivedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    projectCustomReferenceLegacy(tx, {
      identity: archivedIdentity,
      assetId: asset.id,
      fields: { episodeId: asset.episodeId, type: asset.type || 'image' },
      timestamp: ts,
    })
    ensurePrimaryCustomReferenceLegacyLink(tx, identity.id, asset.id, ts)
    invalidateReferenceResolutionCache({ dramaId: asset.dramaId || 0, episodeId: asset.episodeId || undefined })
    return tx.select().from(schema.assets).where(eq(schema.assets.id, asset.id)).all()[0]
  })
}

export function unlinkCanonicalPropFromEpisode(input: {
  propId: number
  episodeId: number
}) {
  const requestedPropId = Number(input.propId || 0)
  const episodeId = Number(input.episodeId || 0)
  if (!requestedPropId || !episodeId) throw new Error('Prop not found')
  return db.transaction((tx) => {
    const requested = loadProp(tx, requestedPropId)
    requireActiveEpisodeForDrama(episodeId, requested.dramaId, 'Prop episode does not belong to this drama')
    const canonicalPropId = canonicalPropIdFor(tx, requested.dramaId, requestedPropId)
    const { identity } = ensurePropIdentityForLegacy(tx, canonicalPropId, 'legacy_projection')
    const linkedLegacyPropIds = [
      ...new Set([
        canonicalPropId,
        ...tx.select().from(schema.assetLegacyLinks)
          .where(and(
            eq(schema.assetLegacyLinks.assetIdentityId, identity.id),
            eq(schema.assetLegacyLinks.legacyKind, 'prop'),
          ))
          .all()
          .map((link: typeof schema.assetLegacyLinks.$inferSelect) => link.legacyId),
      ]),
    ]
    const linkedIds = tx.select().from(schema.episodeProps)
      .where(and(
        eq(schema.episodeProps.episodeId, episodeId),
        inArray(schema.episodeProps.propId, linkedLegacyPropIds),
      )).all()
    tx.delete(schema.episodeProps)
      .where(and(
        eq(schema.episodeProps.episodeId, episodeId),
        inArray(schema.episodeProps.propId, linkedLegacyPropIds),
      ))
      .run()
    tx.delete(schema.assetOccurrences)
      .where(and(
        eq(schema.assetOccurrences.assetIdentityId, identity.id),
        eq(schema.assetOccurrences.episodeId, episodeId),
        isNull(schema.assetOccurrences.storyboardId),
      ))
      .run()
    invalidateReferenceResolutionCache({ dramaId: requested.dramaId, episodeId })
    return { unlinked: linkedIds.length }
  })
}

export function setCanonicalEpisodeProps(input: {
  episodeId: number
  propIds: number[]
}) {
  const episodeId = Number(input.episodeId || 0)
  const propIds = [...new Set((input.propIds || []).map(Number).filter(Boolean))]
  if (!episodeId) throw new Error('episode_id is required')
  return db.transaction((tx) => {
    const episodeRow = loadActiveEpisode(tx, episodeId)
    const ts = now()
    const canonicalPropIds = [...new Set(propIds.map(propId => canonicalPropIdFor(tx, episodeRow.dramaId, propId)))]

    for (const propId of canonicalPropIds) {
      const prop = loadProp(tx, propId)
      if (prop.dramaId !== episodeRow.dramaId) throw new Error(`invalid prop_ids: ${propId}`)
      ensurePropIdentityForLegacy(tx, propId, 'legacy_projection')
    }

    const propIdentities = tx.select().from(schema.assetIdentities)
      .where(and(
        eq(schema.assetIdentities.dramaId, episodeRow.dramaId),
        eq(schema.assetIdentities.kind, 'prop'),
      )).all() as Array<typeof schema.assetIdentities.$inferSelect>
    const propIdentityIds = propIdentities.map(item => item.id)

    tx.delete(schema.episodeProps)
      .where(eq(schema.episodeProps.episodeId, episodeId))
      .run()
    if (propIdentityIds.length) {
      tx.delete(schema.assetOccurrences)
        .where(and(
          inArray(schema.assetOccurrences.assetIdentityId, propIdentityIds),
          eq(schema.assetOccurrences.episodeId, episodeId),
          isNull(schema.assetOccurrences.storyboardId),
        ))
        .run()
    }

    for (const propId of canonicalPropIds) {
      const { identity } = ensurePropIdentityForLegacy(tx, propId, 'legacy_projection')
      const version = currentVersionForIdentity(tx, identity.id)
      upsertEpisodePropProjection(tx, { episodeId, propId, timestamp: ts })
      upsertEpisodeOccurrence(tx, {
        identityId: identity.id,
        versionId: version?.id || null,
        episodeId,
        source: 'episode_props',
        timestamp: ts,
      })
    }
    invalidateReferenceResolutionCache({ dramaId: episodeRow.dramaId, episodeId })
  })
}

function clearStoryboardOccurrencesForKinds(executor: TxExecutor, options: {
  dramaId: number
  storyboardId: number
  kinds: Array<'character' | 'scene' | 'prop'>
}) {
  if (!options.kinds.length) return
  const identities = executor.select().from(schema.assetIdentities)
    .where(and(
      eq(schema.assetIdentities.dramaId, options.dramaId),
      inArray(schema.assetIdentities.kind, options.kinds),
    )).all() as Array<typeof schema.assetIdentities.$inferSelect>
  const identityIds = identities.map(item => item.id)
  if (!identityIds.length) return
  executor.delete(schema.assetOccurrences)
    .where(and(
      inArray(schema.assetOccurrences.assetIdentityId, identityIds),
      eq(schema.assetOccurrences.storyboardId, options.storyboardId),
    ))
    .run()
}

export function setCanonicalStoryboardAssets(input: {
  executor?: TxExecutor
  storyboardId: number
  sceneId?: number | null
  characterIds?: number[]
  propIds?: number[]
  syncScene?: boolean
  syncCharacters?: boolean
  syncProps?: boolean
  source?: string
}) {
  const storyboardId = Number(input.storyboardId || 0)
  if (!storyboardId) throw new Error('storyboard_id is required')

  return runCharacterWrite(input.executor, (tx) => {
    const [storyboard] = tx.select().from(schema.storyboards)
      .where(eq(schema.storyboards.id, storyboardId)).all() as Array<typeof schema.storyboards.$inferSelect>
    if (!storyboard || storyboard.deletedAt) throw new Error('Storyboard not found')
    const episode = loadActiveEpisode(tx, storyboard.episodeId)
    const ts = now()
    const syncScene = input.syncScene !== false && input.sceneId !== undefined
    const syncCharacters = input.syncCharacters !== false && input.characterIds !== undefined
    const syncProps = input.syncProps !== false && input.propIds !== undefined
    const kindsToClear: Array<'character' | 'scene' | 'prop'> = []
    if (syncScene) kindsToClear.push('scene')
    if (syncCharacters) kindsToClear.push('character')
    if (syncProps) kindsToClear.push('prop')
    clearStoryboardOccurrencesForKinds(tx, {
      dramaId: episode.dramaId,
      storyboardId,
      kinds: kindsToClear,
    })

    let insertedSceneId: number | null = null
    const insertedCharacterIds: number[] = []
    const insertedPropIds: number[] = []

    if (syncScene) {
      const requestedSceneId = Number(input.sceneId || 0)
      if (requestedSceneId) {
        const sceneId = canonicalSceneIdFor(tx, episode.dramaId, requestedSceneId)
        const scene = loadScene(tx, sceneId)
        if (scene.dramaId !== episode.dramaId) throw new Error(`invalid scene_id: ${requestedSceneId}`)
        const { identity } = ensureSceneIdentityForLegacy(tx, sceneId, 'legacy_projection')
        const primaryId = primarySceneLink(tx, identity.id)?.legacyId || sceneId
        const version = currentVersionForIdentity(tx, identity.id)
        upsertEpisodeSceneProjection(tx, { episodeId: episode.id, sceneId: primaryId, timestamp: ts })
        upsertEpisodeOccurrence(tx, {
          identityId: identity.id,
          versionId: version?.id || null,
          episodeId: episode.id,
          source: 'storyboard_assets',
          timestamp: ts,
        })
        tx.update(schema.storyboards)
          .set({ sceneId: primaryId, updatedAt: ts })
          .where(eq(schema.storyboards.id, storyboardId))
          .run()
        insertStoryboardAssetOccurrence(tx, {
          identityId: identity.id,
          versionId: version?.id || null,
          episodeId: episode.id,
          storyboardId,
          storyboardVersionId: storyboard.storyboardVersionId || null,
          roleInScene: 'scene',
          legacyBindingTable: 'storyboards.scene_id',
          source: input.source || 'storyboard_assets',
          timestamp: ts,
        })
        insertedSceneId = primaryId
      } else {
        tx.update(schema.storyboards)
          .set({ sceneId: null, updatedAt: ts })
          .where(eq(schema.storyboards.id, storyboardId))
          .run()
      }
    }

    if (syncCharacters) {
      tx.delete(schema.storyboardCharacters)
        .where(eq(schema.storyboardCharacters.storyboardId, storyboardId))
        .run()
      const canonicalCharacterIds = [
        ...new Set((input.characterIds || []).map(Number).filter(Boolean)
          .map(characterId => canonicalCharacterIdFor(tx, episode.dramaId, characterId))),
      ]
      for (const characterId of canonicalCharacterIds) {
        const character = loadCharacter(tx, characterId)
        if (character.dramaId !== episode.dramaId) throw new Error(`invalid character_ids: ${characterId}`)
        const { identity } = ensureCharacterIdentityForLegacy(tx, characterId, 'legacy_projection')
        const primaryId = primaryCharacterLink(tx, identity.id)?.legacyId || characterId
        const version = currentVersionForIdentity(tx, identity.id)
        upsertEpisodeCharacterProjection(tx, { episodeId: episode.id, characterId: primaryId, timestamp: ts })
        upsertEpisodeOccurrence(tx, {
          identityId: identity.id,
          versionId: version?.id || null,
          episodeId: episode.id,
          source: 'storyboard_assets',
          timestamp: ts,
        })
        upsertStoryboardCharacterProjection(tx, { storyboardId, characterId: primaryId })
        insertStoryboardAssetOccurrence(tx, {
          identityId: identity.id,
          versionId: version?.id || null,
          episodeId: episode.id,
          storyboardId,
          storyboardVersionId: storyboard.storyboardVersionId || null,
          roleInScene: 'character',
          legacyBindingTable: 'storyboard_characters',
          source: input.source || 'storyboard_assets',
          timestamp: ts,
        })
        insertedCharacterIds.push(primaryId)
      }
    }

    if (syncProps) {
      tx.delete(schema.storyboardProps)
        .where(eq(schema.storyboardProps.storyboardId, storyboardId))
        .run()
      const canonicalPropIds = [
        ...new Set((input.propIds || []).map(Number).filter(Boolean)
          .map(propId => canonicalPropIdFor(tx, episode.dramaId, propId))),
      ]
      for (const propId of canonicalPropIds) {
        const prop = loadProp(tx, propId)
        if (prop.dramaId !== episode.dramaId) throw new Error(`invalid prop_ids: ${propId}`)
        const { identity } = ensurePropIdentityForLegacy(tx, propId, 'legacy_projection')
        const primaryId = primaryPropLink(tx, identity.id)?.legacyId || propId
        const version = currentVersionForIdentity(tx, identity.id)
        upsertEpisodePropProjection(tx, { episodeId: episode.id, propId: primaryId, timestamp: ts })
        upsertEpisodeOccurrence(tx, {
          identityId: identity.id,
          versionId: version?.id || null,
          episodeId: episode.id,
          source: 'storyboard_assets',
          timestamp: ts,
        })
        upsertStoryboardPropProjection(tx, { storyboardId, propId: primaryId })
        insertStoryboardAssetOccurrence(tx, {
          identityId: identity.id,
          versionId: version?.id || null,
          episodeId: episode.id,
          storyboardId,
          storyboardVersionId: storyboard.storyboardVersionId || null,
          roleInScene: 'prop',
          legacyBindingTable: 'storyboard_props',
          source: input.source || 'storyboard_assets',
          timestamp: ts,
        })
        insertedPropIds.push(primaryId)
      }
    }

    invalidateReferenceResolutionCache({ dramaId: episode.dramaId, episodeId: episode.id, storyboardId })
    return {
      sceneId: insertedSceneId,
      characterIds: insertedCharacterIds,
      propIds: insertedPropIds,
    }
  })
}

export function setCanonicalStoryboardProps(input: {
  executor?: TxExecutor
  storyboardId: number
  propIds: number[]
  source?: string
}) {
  return setCanonicalStoryboardAssets({
    executor: input.executor,
    storyboardId: input.storyboardId,
    propIds: input.propIds,
    syncScene: false,
    syncCharacters: false,
    syncProps: true,
    source: input.source,
  })
}

export function setCurrentPropVersionFromGeneration(input: {
  propId: number
  generationId: number
  imagePath: string
  prompt?: string | null
}) {
  const propId = Number(input.propId || 0)
  const generationId = Number(input.generationId || 0)
  if (!propId || !generationId) throw new Error('Prop not found')
  return db.transaction((tx) => {
    const prop = loadProp(tx, propId)
    const canonicalPropId = canonicalPropIdFor(tx, prop.dramaId, propId)
    const { identity } = ensurePropIdentityForLegacy(tx, canonicalPropId, 'legacy_projection')
    const ts = now()
    const version = upsertCurrentVersion(tx, {
      identityId: identity.id,
      prompt: input.prompt || prop.prompt || undefined,
      imageGenerationId: generationId,
      imageUrl: input.imagePath,
      localPath: input.imagePath,
      source: 'history_select',
      timestamp: ts,
    })
    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    assertAssetOccurrenceStoreAvailable(tx, identity.id)
    const projectedPropId = primaryPropLink(tx, identity.id)?.legacyId || canonicalPropId
    projectPropLegacy(tx, {
      identity: updatedIdentity,
      propId: projectedPropId,
      fields: { prompt: prop.prompt || undefined, isCustom: !!prop.isCustom },
      timestamp: ts,
    })
    ensurePrimaryPropLegacyLink(tx, identity.id, projectedPropId, ts)
    maybeAutoPromoteIdentityScope(tx, identity.id)
    invalidatePropReferenceChange(tx, {
      dramaId: prop.dramaId,
      identity,
      propIds: linkedLegacyIdsForIdentity(tx, identity.id, 'prop', projectedPropId),
    })
    return {
      propId: projectedPropId,
      versionId: version?.id || null,
    }
  })
}

export function setCurrentCustomReferenceVersionFromGeneration(input: {
  assetId: number
  generationId: number
  imagePath: string
  prompt?: string | null
}) {
  const assetId = Number(input.assetId || 0)
  const generationId = Number(input.generationId || 0)
  if (!assetId || !generationId) throw new Error('Custom reference not found')
  return db.transaction((tx) => {
    const asset = loadCustomReference(tx, assetId)
    const canonicalAssetId = canonicalCustomReferenceIdFor(tx, asset.dramaId || 0, assetId)
    const { identity } = ensureCustomReferenceIdentityForLegacy(tx, canonicalAssetId, 'legacy_projection')
    const ts = now()
    const version = upsertCurrentVersion(tx, {
      identityId: identity.id,
      prompt: input.prompt || asset.description || asset.name || undefined,
      imageGenerationId: generationId,
      imageUrl: input.imagePath,
      localPath: input.imagePath,
      source: 'history_select',
      timestamp: ts,
    })
    const [updatedIdentity] = tx.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, identity.id)).all()
    assertAssetOccurrenceStoreAvailable(tx, identity.id)
    const projectedAssetId = primaryCustomReferenceLink(tx, identity.id)?.legacyId || canonicalAssetId
    projectCustomReferenceLegacy(tx, {
      identity: updatedIdentity,
      assetId: projectedAssetId,
      fields: { episodeId: asset.episodeId, type: asset.type || 'image' },
      timestamp: ts,
    })
    ensurePrimaryCustomReferenceLegacyLink(tx, identity.id, projectedAssetId, ts)
    invalidateReferenceResolutionCache({ dramaId: asset.dramaId || 0, episodeId: asset.episodeId || undefined })
    return {
      assetId: projectedAssetId,
      versionId: version?.id || null,
    }
  })
}
