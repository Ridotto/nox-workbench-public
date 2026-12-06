export type AssetLibraryWriteBridgeMode = 'off' | 'shadow' | 'dual_write_required'
export type AssetLibraryBridgeKind = 'character' | 'scene' | 'prop' | 'custom_reference'
export type AssetLibraryBridgeScope = 'episode' | 'global'

export const ASSET_LIBRARY_WRITE_BRIDGE_MODE_ENV = 'HUOBAO_ASSET_LIBRARY_WRITE_BRIDGE_MODE'

const VALID_MODES: AssetLibraryWriteBridgeMode[] = ['off', 'shadow', 'dual_write_required']

export interface AssetLibraryWriteBridgeConfig {
  mode: AssetLibraryWriteBridgeMode
  enabled: boolean
  transactional: boolean
  source: 'default' | 'explicit' | 'environment'
  reason: string
  warnings: string[]
}

export interface AssetLibraryBridgeLegacyAsset {
  kind: AssetLibraryBridgeKind
  legacyId: number
  dramaId: number
  canonicalName: string
  referenceName?: string | null
  scope?: AssetLibraryBridgeScope | null
  isGlobal?: boolean | null
  description?: string | null
  prompt?: string | null
  imageGenerationId?: number | null
  imageUrl?: string | null
  localPath?: string | null
  metadata?: Record<string, unknown> | null
  createdAt?: string | null
  updatedAt?: string | null
  deletedAt?: string | null
}

export interface AssetLibraryBridgeVersionInput {
  label?: string | null
  stateName?: string | null
  prompt?: string | null
  imageGenerationId?: number | null
  imageUrl?: string | null
  localPath?: string | null
  isCurrent?: boolean | null
  metadata?: Record<string, unknown> | null
  createdAt?: string | null
  updatedAt?: string | null
  deletedAt?: string | null
}

export interface AssetLibraryBridgeOccurrenceInput {
  episodeId?: number | null
  storyboardId?: number | null
  roleInScene?: string | null
  notes?: string | null
  metadata?: Record<string, unknown> | null
  createdAt?: string | null
  updatedAt?: string | null
  deletedAt?: string | null
}

export interface BuildAssetLibraryWriteBridgeDraftInput {
  mode?: AssetLibraryWriteBridgeMode | string | null
  legacy: AssetLibraryBridgeLegacyAsset
  version?: AssetLibraryBridgeVersionInput | null
  occurrence?: AssetLibraryBridgeOccurrenceInput | null
}

export interface AssetLibraryWriteBridgeOperation {
  action: 'upsert' | 'insert'
  target_table: 'asset_identities' | 'asset_versions' | 'asset_occurrences' | 'asset_legacy_links'
  conflict_key?: string[]
  depends_on?: string[]
  values: Record<string, unknown>
}

export interface AssetLibraryWriteBridgeDraft {
  mode: AssetLibraryWriteBridgeMode
  enabled: boolean
  design_only: true
  writes_executed: false
  blocked_reason: string
  warnings: string[]
  operations: AssetLibraryWriteBridgeOperation[]
}

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function cleanNumber(value: unknown) {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : 0
}

function normalizeMode(value: unknown) {
  const raw = compact(value, 80).toLowerCase()
  if (!raw || raw === '0' || raw === 'false' || raw === 'disabled') return 'off'
  return raw
}

export function resolveAssetLibraryWriteBridgeConfig(input?: {
  mode?: AssetLibraryWriteBridgeMode | string | null
  env?: Record<string, string | undefined>
}): AssetLibraryWriteBridgeConfig {
  const env = input?.env || process.env
  const explicitMode = input && Object.prototype.hasOwnProperty.call(input, 'mode')
  const rawMode = explicitMode ? input.mode : env[ASSET_LIBRARY_WRITE_BRIDGE_MODE_ENV]
  const source = explicitMode ? 'explicit' : rawMode ? 'environment' : 'default'
  const normalized = normalizeMode(rawMode)
  const warnings: string[] = []

  let mode: AssetLibraryWriteBridgeMode = 'off'
  if (VALID_MODES.includes(normalized as AssetLibraryWriteBridgeMode)) {
    mode = normalized as AssetLibraryWriteBridgeMode
  } else {
    warnings.push(`Invalid asset library write bridge mode "${compact(rawMode, 80)}"; using off.`)
  }

  const enabled = mode !== 'off'
  return {
    mode,
    enabled,
    transactional: mode === 'dual_write_required',
    source,
    reason: enabled
      ? `Write bridge draft mode is ${mode}; this service still performs no database writes.`
      : 'Write bridge is off; asset library writes are blocked by default.',
    warnings,
  }
}

function identityRef(kind: AssetLibraryBridgeKind, legacyId: number) {
  return `legacy:${kind}:${legacyId}`
}

function normalizeScope(legacy: AssetLibraryBridgeLegacyAsset): AssetLibraryBridgeScope {
  if (legacy.scope === 'global' || legacy.scope === 'episode') return legacy.scope
  return legacy.isGlobal ? 'global' : 'episode'
}

function buildIdentityOperation(legacy: AssetLibraryBridgeLegacyAsset): AssetLibraryWriteBridgeOperation {
  return {
    action: 'upsert',
    target_table: 'asset_identities',
    conflict_key: ['drama_id', 'kind', 'canonical_name'],
    values: {
      identity_ref: identityRef(legacy.kind, legacy.legacyId),
      drama_id: legacy.dramaId,
      kind: legacy.kind,
      canonical_name: compact(legacy.canonicalName, 120),
      reference_name: compact(legacy.referenceName || legacy.canonicalName, 120),
      scope: normalizeScope(legacy),
      description: compact(legacy.description),
      status: legacy.deletedAt ? 'archived' : 'active',
      metadata_json: {
        ...(legacy.metadata || {}),
        bridge_source: 'legacy_write_shadow',
      },
      created_at: legacy.createdAt || null,
      updated_at: legacy.updatedAt || null,
      deleted_at: legacy.deletedAt || null,
    },
  }
}

function buildLegacyLinkOperation(legacy: AssetLibraryBridgeLegacyAsset): AssetLibraryWriteBridgeOperation {
  return {
    action: 'upsert',
    target_table: 'asset_legacy_links',
    conflict_key: ['legacy_kind', 'legacy_id'],
    depends_on: ['asset_identities'],
    values: {
      asset_identity_ref: identityRef(legacy.kind, legacy.legacyId),
      legacy_kind: legacy.kind,
      legacy_id: legacy.legacyId,
      is_primary: true,
      created_at: legacy.createdAt || null,
    },
  }
}

function buildVersionOperation(
  legacy: AssetLibraryBridgeLegacyAsset,
  version?: AssetLibraryBridgeVersionInput | null,
): AssetLibraryWriteBridgeOperation | null {
  const imageGenerationId = cleanNumber(version?.imageGenerationId ?? legacy.imageGenerationId) || null
  const imageUrl = compact(version?.imageUrl ?? legacy.imageUrl, 1000)
  const localPath = compact(version?.localPath ?? legacy.localPath, 1000)
  const prompt = compact(version?.prompt ?? legacy.prompt, 4000)
  if (!imageGenerationId && !imageUrl && !localPath && !prompt) return null

  const label = compact(version?.label, 120) || '当前版本'
  return {
    action: 'upsert',
    target_table: 'asset_versions',
    conflict_key: imageGenerationId
      ? ['asset_identity_id', 'image_generation_id']
      : ['asset_identity_id', 'label', 'local_path'],
    depends_on: ['asset_identities'],
    values: {
      asset_identity_ref: identityRef(legacy.kind, legacy.legacyId),
      label,
      state_name: compact(version?.stateName, 120) || label,
      prompt,
      image_generation_id: imageGenerationId,
      image_url: imageUrl,
      local_path: localPath,
      is_current: version?.isCurrent ?? true,
      metadata_json: {
        ...(version?.metadata || {}),
        bridge_source: 'legacy_write_shadow',
      },
      created_at: version?.createdAt || legacy.createdAt || null,
      updated_at: version?.updatedAt || legacy.updatedAt || null,
      deleted_at: version?.deletedAt || legacy.deletedAt || null,
    },
  }
}

function buildOccurrenceOperation(
  legacy: AssetLibraryBridgeLegacyAsset,
  occurrence?: AssetLibraryBridgeOccurrenceInput | null,
): AssetLibraryWriteBridgeOperation | null {
  if (!occurrence) return null
  const episodeId = cleanNumber(occurrence.episodeId) || null
  const storyboardId = cleanNumber(occurrence.storyboardId) || null
  if (!episodeId && !storyboardId) return null

  return {
    action: 'insert',
    target_table: 'asset_occurrences',
    depends_on: ['asset_identities', 'asset_versions'],
    values: {
      asset_identity_ref: identityRef(legacy.kind, legacy.legacyId),
      asset_version_ref: 'current',
      episode_id: episodeId,
      storyboard_id: storyboardId,
      role_in_scene: compact(occurrence.roleInScene || legacy.kind, 80),
      notes: compact(occurrence.notes),
      metadata_json: {
        ...(occurrence.metadata || {}),
        bridge_source: 'legacy_write_shadow',
      },
      created_at: occurrence.createdAt || legacy.createdAt || null,
      updated_at: occurrence.updatedAt || legacy.updatedAt || null,
      deleted_at: occurrence.deletedAt || legacy.deletedAt || null,
    },
  }
}

function validateLegacyAsset(legacy: AssetLibraryBridgeLegacyAsset) {
  if (!['character', 'scene', 'prop', 'custom_reference'].includes(legacy.kind)) {
    throw new Error('Unsupported legacy asset kind')
  }
  if (!cleanNumber(legacy.legacyId)) throw new Error('legacyId is required')
  if (!cleanNumber(legacy.dramaId)) throw new Error('dramaId is required')
  if (!compact(legacy.canonicalName, 120)) throw new Error('canonicalName is required')
}

export function buildAssetLibraryWriteBridgeDraft(
  input: BuildAssetLibraryWriteBridgeDraftInput,
): AssetLibraryWriteBridgeDraft {
  const config = resolveAssetLibraryWriteBridgeConfig({ mode: input.mode })
  const blockedReason = config.enabled
    ? 'Design-only dry run; no database writes are executed in Stage 2-B without explicit implementation approval.'
    : config.reason

  if (!config.enabled) {
    return {
      mode: config.mode,
      enabled: false,
      design_only: true,
      writes_executed: false,
      blocked_reason: blockedReason,
      warnings: config.warnings,
      operations: [],
    }
  }

  validateLegacyAsset(input.legacy)

  const operations = [
    buildIdentityOperation(input.legacy),
    buildLegacyLinkOperation(input.legacy),
    buildVersionOperation(input.legacy, input.version),
    buildOccurrenceOperation(input.legacy, input.occurrence),
  ].filter((operation): operation is AssetLibraryWriteBridgeOperation => Boolean(operation))

  return {
    mode: config.mode,
    enabled: true,
    design_only: true,
    writes_executed: false,
    blocked_reason: blockedReason,
    warnings: config.warnings,
    operations,
  }
}
