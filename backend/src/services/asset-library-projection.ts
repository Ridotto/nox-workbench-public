import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getSceneReferenceName } from './asset-reference-names.js'
import { getActiveDrama } from './production-guards.js'

type AssetLibraryKind = 'character' | 'scene' | 'prop' | 'custom_reference'
type LegacyKind = AssetLibraryKind

interface LegacyAssetInput {
  kind: AssetLibraryKind
  legacyId: number
  dramaId: number | null
  canonicalName: string
  referenceName: string
  scope: 'episode' | 'global'
  description?: string | null
  prompt?: string | null
  imageGenerationId?: number | null
  imageUrl?: string | null
  localPath?: string | null
  metadata?: Record<string, unknown>
  createdAt?: string | null
  updatedAt?: string | null
  deletedAt?: string | null
}

interface EpisodeRef {
  id: number
  episode_number: number
  title: string | null
}

interface AssetProjectionIdentity {
  preview_id: string
  drama_id: number
  kind: AssetLibraryKind
  canonical_name: string
  reference_name: string
  scope: 'episode' | 'global'
  description: string
  status: 'active' | 'archived'
  metadata_json: Record<string, unknown>
  created_at: string | null
  updated_at: string | null
  deleted_at: string | null
}

interface AssetProjectionVersion {
  preview_id: string
  asset_identity_preview_id: string
  label: string
  state_name: string
  prompt: string
  image_generation_id: number | null
  image_url: string
  local_path: string
  is_current: boolean
  metadata_json: Record<string, unknown>
  created_at: string | null
  updated_at: string | null
  deleted_at: string | null
}

interface AssetProjectionOccurrence {
  preview_id: string
  asset_identity_preview_id: string
  asset_version_preview_id: string | null
  episode_id: number | null
  episode_number: number | null
  storyboard_id: number | null
  storyboard_number: number | null
  role_in_scene: string
  notes: string
  metadata_json: Record<string, unknown>
  created_at: string | null
  updated_at: string | null
  deleted_at: string | null
}

interface AssetProjectionLegacyLink {
  preview_id: string
  asset_identity_preview_id: string
  legacy_kind: LegacyKind
  legacy_id: number
  is_primary: boolean
  created_at: string | null
}

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizePath(value: unknown) {
  const raw = compact(value)
  return raw.startsWith('/') ? raw.slice(1) : raw
}

function previewIdentityId(kind: LegacyKind, legacyId: number) {
  return `preview:${kind}:${legacyId}`
}

function previewVersionId(identityId: string, suffix: string | number) {
  return `${identityId}:version:${suffix}`
}

function previewOccurrenceId(identityId: string, scope: string, id: number | string) {
  return `${identityId}:occurrence:${scope}:${id}`
}

function uniqueNumbers(values: Array<number | null | undefined>) {
  return [...new Set(values.map(Number).filter(value => Number.isFinite(value) && value > 0))]
}

function episodeMapForDrama(dramaId: number) {
  const rows = db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    )).all()
  return new Map(rows.map(item => [item.id, {
    id: item.id,
    episode_number: item.episodeNumber,
    title: item.title,
  } satisfies EpisodeRef]))
}

function currentImagePath(input: Pick<LegacyAssetInput, 'localPath' | 'imageUrl'>) {
  return normalizePath(input.localPath || input.imageUrl)
}

function imagePathFromGeneration(generation: typeof schema.imageGenerations.$inferSelect) {
  return normalizePath(generation.localPath || generation.imageUrl)
}

function buildLegacyInputs(dramaId: number): LegacyAssetInput[] {
  const characters = db.select().from(schema.characters)
    .where(and(
      eq(schema.characters.dramaId, dramaId),
      isNull(schema.characters.deletedAt),
    )).all()
    .map(item => ({
      kind: 'character' as const,
      legacyId: item.id,
      dramaId: item.dramaId,
      canonicalName: compact(item.name, 120),
      referenceName: compact(item.name, 120),
      scope: item.isGlobal ? 'global' as const : 'episode' as const,
      description: compact([item.role, item.description, item.appearance, item.personality].filter(Boolean).join('；')),
      prompt: compact(item.imagePrompt || [item.appearance, item.description, item.personality].filter(Boolean).join('；')),
      imageGenerationId: item.selectedImageGenId,
      imageUrl: item.imageUrl,
      localPath: item.localPath,
      metadata: {
        role: item.role || '',
        voice_style: item.voiceStyle || '',
        voice_provider: item.voiceProvider || '',
        voice_sample_url: item.voiceSampleUrl || '',
      },
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      deletedAt: item.deletedAt,
    }))

  const scenes = db.select().from(schema.scenes)
    .where(and(
      eq(schema.scenes.dramaId, dramaId),
      isNull(schema.scenes.deletedAt),
    )).all()
    .map(item => {
      const referenceName = getSceneReferenceName(item)
      return {
        kind: 'scene' as const,
        legacyId: item.id,
        dramaId: item.dramaId,
        canonicalName: referenceName,
        referenceName,
        scope: item.isGlobal ? 'global' as const : 'episode' as const,
        description: compact(item.prompt),
        prompt: compact(item.prompt),
        imageGenerationId: item.selectedImageGenId,
        imageUrl: item.imageUrl,
        localPath: item.localPath,
        metadata: {
          location: item.location,
          time: item.time,
          episode_id: item.episodeId,
        },
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        deletedAt: item.deletedAt,
      }
    })

  const props = db.select().from(schema.props)
    .where(and(
      eq(schema.props.dramaId, dramaId),
      isNull(schema.props.deletedAt),
    )).all()
    .map(item => ({
      kind: 'prop' as const,
      legacyId: item.id,
      dramaId: item.dramaId,
      canonicalName: compact(item.name, 120),
      referenceName: compact(item.name, 120),
      scope: item.isGlobal ? 'global' as const : 'episode' as const,
      description: compact(item.description || item.prompt),
      prompt: compact(item.prompt || item.description),
      imageGenerationId: item.selectedImageGenId,
      imageUrl: item.imageUrl,
      localPath: item.localPath,
      metadata: {
        type: item.type || '',
      },
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      deletedAt: item.deletedAt,
    }))

  const customReferences = db.select().from(schema.assets)
    .where(and(
      eq(schema.assets.dramaId, dramaId),
      eq(schema.assets.category, 'custom_reference'),
      isNull(schema.assets.deletedAt),
    )).all()
    .filter(item => !item.storyboardId && !item.segmentId && !item.storyboardNum)
    .map(item => ({
      kind: 'custom_reference' as const,
      legacyId: item.id,
      dramaId: item.dramaId,
      canonicalName: compact(item.name, 120) || '自定义参考',
      referenceName: compact(item.name, 120) || '自定义参考',
      scope: item.episodeId ? 'episode' as const : 'global' as const,
      description: compact(item.description),
      prompt: compact(item.description),
      imageGenerationId: item.imageGenId,
      imageUrl: item.url,
      localPath: item.localPath,
      metadata: {
        episode_id: item.episodeId,
        storyboard_id: item.storyboardId,
        category: item.category,
        type: item.type,
      },
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      deletedAt: item.deletedAt,
    }))

  return [...characters, ...scenes, ...props, ...customReferences]
}

function generationMatchesLegacy(generation: typeof schema.imageGenerations.$inferSelect, input: LegacyAssetInput) {
  if (input.kind === 'character') return generation.characterId === input.legacyId
  if (input.kind === 'scene') return generation.sceneId === input.legacyId
  if (input.kind === 'prop') return generation.propId === input.legacyId
  if (input.kind === 'custom_reference') {
    return generation.id === input.imageGenerationId
      || compact(generation.frameType).includes(`custom_reference_asset:${input.legacyId}`)
  }
  return false
}

function buildVersions(
  input: LegacyAssetInput,
  imageGenerations: Array<typeof schema.imageGenerations.$inferSelect>,
) {
  const identityId = previewIdentityId(input.kind, input.legacyId)
  const versions: AssetProjectionVersion[] = []
  const matchingGenerations = imageGenerations
    .filter(generation => generationMatchesLegacy(generation, input))
    .sort((a, b) => Number(a.id) - Number(b.id))
  const selectedGenerationId = Number(input.imageGenerationId || 0)
  const currentPath = currentImagePath(input)
  const fallbackCurrentGenerationId = selectedGenerationId
    ? 0
    : [...matchingGenerations].reverse()
      .find(generation => {
        const path = imagePathFromGeneration(generation)
        return !!path && !!currentPath && path === currentPath
      })?.id || 0

  for (const generation of matchingGenerations) {
    const path = imagePathFromGeneration(generation)
    versions.push({
      preview_id: previewVersionId(identityId, generation.id),
      asset_identity_preview_id: identityId,
      label: compact(generation.label, 120) || '历史版本',
      state_name: compact(generation.label, 120) || '历史版本',
      prompt: compact(generation.prompt, 4000),
      image_generation_id: generation.id,
      image_url: normalizePath(generation.imageUrl),
      local_path: path,
      is_current: selectedGenerationId
        ? generation.id === selectedGenerationId
        : generation.id === fallbackCurrentGenerationId,
      metadata_json: {
        status: generation.status || '',
        image_type: generation.imageType || '',
        frame_type: generation.frameType || '',
        provider: generation.provider || '',
        model: generation.model || '',
      },
      created_at: generation.createdAt,
      updated_at: generation.updatedAt,
      deleted_at: null,
    })
  }

  const hasCurrentVersion = versions.some(item => item.is_current)
  const path = currentPath
  if (!hasCurrentVersion && (input.imageGenerationId || path)) {
    versions.push({
      preview_id: previewVersionId(identityId, input.imageGenerationId || 'legacy-current'),
      asset_identity_preview_id: identityId,
      label: '当前版本',
      state_name: '当前版本',
      prompt: compact(input.prompt, 4000),
      image_generation_id: input.imageGenerationId || null,
      image_url: normalizePath(input.imageUrl),
      local_path: path,
      is_current: true,
      metadata_json: {
        source: 'legacy_current_pointer',
      },
      created_at: input.createdAt || null,
      updated_at: input.updatedAt || null,
      deleted_at: input.deletedAt || null,
    })
  }

  return versions
}

function currentVersionId(identityId: string, versions: AssetProjectionVersion[]) {
  return versions.find(item => item.asset_identity_preview_id === identityId && item.is_current)?.preview_id || null
}

export function projectAssetLibrary(options: { dramaId: number }) {
  const dramaId = Number(options.dramaId || 0)
  if (!dramaId) throw new Error('drama_id is required')
  if (!getActiveDrama(dramaId)) throw new Error('Drama not found')

  const episodeMap = episodeMapForDrama(dramaId)
  const inputs = buildLegacyInputs(dramaId)
  const imageGenerations = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.dramaId, dramaId)).all()

  const identities: AssetProjectionIdentity[] = []
  const versions: AssetProjectionVersion[] = []
  const occurrences: AssetProjectionOccurrence[] = []
  const legacyLinks: AssetProjectionLegacyLink[] = []

  for (const input of inputs) {
    const identityId = previewIdentityId(input.kind, input.legacyId)
    identities.push({
      preview_id: identityId,
      drama_id: dramaId,
      kind: input.kind,
      canonical_name: input.canonicalName,
      reference_name: input.referenceName,
      scope: input.scope,
      description: compact(input.description),
      status: input.deletedAt ? 'archived' : 'active',
      metadata_json: input.metadata || {},
      created_at: input.createdAt || null,
      updated_at: input.updatedAt || null,
      deleted_at: input.deletedAt || null,
    })
    legacyLinks.push({
      preview_id: `${identityId}:legacy-link:${input.legacyId}`,
      asset_identity_preview_id: identityId,
      legacy_kind: input.kind,
      legacy_id: input.legacyId,
      is_primary: true,
      created_at: input.createdAt || null,
    })
    versions.push(...buildVersions(input, imageGenerations))
  }

  const versionByIdentity = new Map(identities.map(identity => [
    identity.preview_id,
    currentVersionId(identity.preview_id, versions),
  ]))

  const characterIds = inputs.filter(item => item.kind === 'character').map(item => item.legacyId)
  const sceneIds = inputs.filter(item => item.kind === 'scene').map(item => item.legacyId)
  const propIds = inputs.filter(item => item.kind === 'prop').map(item => item.legacyId)
  const episodeIds = Array.from(episodeMap.keys())

  const episodeCharacterLinks = characterIds.length
    ? db.select().from(schema.episodeCharacters)
      .where(inArray(schema.episodeCharacters.characterId, characterIds)).all()
    : []
  const episodeSceneLinks = sceneIds.length
    ? db.select().from(schema.episodeScenes)
      .where(inArray(schema.episodeScenes.sceneId, sceneIds)).all()
    : []
  const legacySceneEpisodeLinks = inputs
    .filter(input => input.kind === 'scene')
    .map(input => ({
      sceneId: input.legacyId,
      episodeId: Number(input.metadata?.episode_id || 0),
      createdAt: input.createdAt,
    }))
    .filter(link => link.episodeId > 0)
  const episodePropLinks = propIds.length
    ? db.select().from(schema.episodeProps)
      .where(inArray(schema.episodeProps.propId, propIds)).all()
    : []
  const storyboards = episodeIds.length
    ? db.select().from(schema.storyboards)
      .where(and(
        inArray(schema.storyboards.episodeId, episodeIds),
        isNull(schema.storyboards.deletedAt),
      )).all()
    : []
  const storyboardIds = storyboards.map(item => item.id)
  const storyboardCharacterLinks = storyboardIds.length && characterIds.length
    ? db.select().from(schema.storyboardCharacters)
      .where(and(
        inArray(schema.storyboardCharacters.storyboardId, storyboardIds),
        inArray(schema.storyboardCharacters.characterId, characterIds),
      )).all()
    : []
  const storyboardPropLinks = storyboardIds.length && propIds.length
    ? db.select().from(schema.storyboardProps)
      .where(and(
        inArray(schema.storyboardProps.storyboardId, storyboardIds),
        inArray(schema.storyboardProps.propId, propIds),
      )).all()
    : []
  const storyboardById = new Map(storyboards.map(item => [item.id, item]))

  function pushEpisodeOccurrence(kind: LegacyKind, legacyId: number, episodeId: number, createdAt?: string | null, source?: string) {
    const episode = episodeMap.get(episodeId)
    if (!episode) return
    const identityId = previewIdentityId(kind, legacyId)
    occurrences.push({
      preview_id: previewOccurrenceId(identityId, 'episode', episodeId),
      asset_identity_preview_id: identityId,
      asset_version_preview_id: versionByIdentity.get(identityId) || null,
      episode_id: episode.id,
      episode_number: episode.episode_number,
      storyboard_id: null,
      storyboard_number: null,
      role_in_scene: '',
      notes: '',
      metadata_json: { source: source || `episode_${kind}s` },
      created_at: createdAt || null,
      updated_at: null,
      deleted_at: null,
    })
  }

  function pushStoryboardOccurrence(kind: LegacyKind, legacyId: number, storyboardId: number, roleInScene: string) {
    const storyboard = storyboardById.get(storyboardId)
    const episode = storyboard ? episodeMap.get(storyboard.episodeId) : null
    if (!storyboard || !episode) return
    const identityId = previewIdentityId(kind, legacyId)
    occurrences.push({
      preview_id: previewOccurrenceId(identityId, 'storyboard', storyboardId),
      asset_identity_preview_id: identityId,
      asset_version_preview_id: versionByIdentity.get(identityId) || null,
      episode_id: episode.id,
      episode_number: episode.episode_number,
      storyboard_id: storyboard.id,
      storyboard_number: storyboard.storyboardNumber,
      role_in_scene: roleInScene,
      notes: '',
      metadata_json: {
        source: roleInScene === 'scene' ? 'storyboards.scene_id' : `storyboard_${kind}s`,
        storyboard_version_id: storyboard.storyboardVersionId || null,
      },
      created_at: storyboard.createdAt,
      updated_at: storyboard.updatedAt,
      deleted_at: storyboard.deletedAt,
    })
  }

  for (const link of episodeCharacterLinks) pushEpisodeOccurrence('character', link.characterId, link.episodeId, link.createdAt)
  for (const link of episodeSceneLinks) pushEpisodeOccurrence('scene', link.sceneId, link.episodeId, link.createdAt)
  for (const link of legacySceneEpisodeLinks) pushEpisodeOccurrence('scene', link.sceneId, link.episodeId, link.createdAt, 'scenes.episode_id')
  for (const link of episodePropLinks) pushEpisodeOccurrence('prop', link.propId, link.episodeId, link.createdAt)
  for (const link of storyboardCharacterLinks) pushStoryboardOccurrence('character', link.characterId, link.storyboardId, 'character')
  for (const link of storyboardPropLinks) pushStoryboardOccurrence('prop', link.propId, link.storyboardId, 'prop')
  for (const storyboard of storyboards) {
    if (storyboard.sceneId && sceneIds.includes(storyboard.sceneId)) {
      pushStoryboardOccurrence('scene', storyboard.sceneId, storyboard.id, 'scene')
    }
  }
  for (const input of inputs.filter(item => item.kind === 'custom_reference')) {
    const episodeId = Number(input.metadata?.episode_id || 0) || null
    const storyboardId = Number(input.metadata?.storyboard_id || 0) || null
    if (storyboardId) pushStoryboardOccurrence('custom_reference', input.legacyId, storyboardId, 'custom_reference')
    else if (episodeId) pushEpisodeOccurrence('custom_reference', input.legacyId, episodeId, input.createdAt)
  }

  const occurrenceSeen = new Set<string>()
  const dedupedOccurrences = occurrences.filter(item => {
    if (occurrenceSeen.has(item.preview_id)) return false
    occurrenceSeen.add(item.preview_id)
    return true
  })

  return {
    mode: 'read_only_projection',
    source_tables: [
      'characters',
      'scenes',
      'props',
      'assets',
      'image_generations',
      'episode_characters',
      'episode_scenes',
      'episode_props',
      'storyboard_characters',
      'storyboard_props',
      'storyboards',
    ],
    target_tables_preview: [
      'asset_identities',
      'asset_versions',
      'asset_occurrences',
      'asset_legacy_links',
    ],
    counts: {
      identities: identities.length,
      versions: versions.length,
      occurrences: dedupedOccurrences.length,
      legacy_links: legacyLinks.length,
    },
    identities,
    versions,
    occurrences: dedupedOccurrences,
    legacy_links: legacyLinks,
  }
}
