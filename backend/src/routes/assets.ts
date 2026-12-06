import { Hono, type Context } from 'hono'
import { and, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { badRequest, created, now, success } from '../utils/response.js'
import { generateImage } from '../services/image-generation.js'
import { toSnakeCase } from '../utils/transform.js'
import { listAssetScopeCandidates } from '../services/asset-scope-candidates.js'
import { assertUniqueReferenceName } from '../services/asset-reference-names.js'
import { projectAssetLibrary } from '../services/asset-library-projection.js'
import {
  mergeAssetLibraryIdentity,
  mergeAssetLibraryLegacyAssets,
  previewAssetLibraryMerge,
  recordAssetLibraryAliasCandidate,
  resolveAssetLibraryAliasCandidate,
  updateAssetLibraryIdentityScope,
} from '../services/asset-library-admin.js'
import { listCanonicalDramaCustomReferences } from '../services/asset-library-read-bridge.js'
import {
  markDramaAssetLibraryStale,
  readPersistedAssetLibrary,
  syncAssetLibraryAfterLegacyWrite,
  syncAssetLibraryFromLegacy,
  withCriticalAssetLibrarySync,
} from '../services/asset-library-sync.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from '../services/asset-visual-invalidation.js'
import { promoteCustomReferenceToProductionAsset, type ProductionAssetKind } from '../services/asset-production-objects.js'
import { getActiveDrama, requireActiveDrama, requireActiveEpisode, requireActiveEpisodeForDrama } from '../services/production-guards.js'
import {
  archiveCanonicalCustomReferenceAsset,
  createCanonicalCustomReferenceAsset,
  setCurrentCustomReferenceVersionFromGeneration,
  updateCanonicalCustomReferenceAsset,
} from '../services/canonical-asset-service.js'

const app = new Hono()
const CUSTOM_REFERENCE_CATEGORY = 'custom_reference'
const LEGACY_PROMPT_REFERENCE_ERROR = 'Legacy prompt-scoped custom references are read-only; create a new /prompt-references record instead'
const LEGACY_ASSETS_WRITE_ERROR = 'Legacy /assets writes are retired; use dedicated reference, production asset, or governance APIs instead'
const LEGACY_CUSTOM_REFERENCE_WRITE_ERROR = 'Legacy /assets custom reference writes are retired; use /custom-references instead'
const LEGACY_ASSETS_WRITE_HEADER = 'x-huobao-legacy-assets-write'

class LegacyAssetsWriteRetiredError extends Error {}
class LegacyCustomReferenceWriteRetiredError extends Error {}

type CustomReferenceScope = {
  episodeId: number | null
  storyboardId: number | null
  segmentId: number | null
  customRepairShotId: number | null
}

function compact(value: unknown, max = 400) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizeStoredPath(value: unknown) {
  const raw = compact(value, 1000)
  if (!raw) return ''
  return raw.startsWith('/') ? raw.slice(1) : raw
}

function isTruthyLegacyWriteFlag(value: unknown) {
  return ['1', 'true', 'yes'].includes(compact(value, 20).toLowerCase())
}

function isLegacyCustomReferenceWriteTestOnlyEnabled() {
  return process.env.NODE_ENV === 'test'
}

function isLegacyCustomReferenceWriteAllowed(c: Context, body?: Record<string, any>) {
  if (!isLegacyCustomReferenceWriteTestOnlyEnabled()) return false
  return isTruthyLegacyWriteFlag(c.req.header(LEGACY_ASSETS_WRITE_HEADER))
    || isTruthyLegacyWriteFlag(c.req.query('legacy_assets_write'))
    || isTruthyLegacyWriteFlag(body?.legacy_assets_write ?? body?.legacyAssetsWrite)
    || isTruthyLegacyWriteFlag(body?.allow_legacy_assets_write ?? body?.allowLegacyAssetsWrite)
}

function assertLegacyCustomReferenceWriteAllowed(c: Context, body?: Record<string, any>) {
  if (!isLegacyCustomReferenceWriteAllowed(c, body)) {
    throw new LegacyCustomReferenceWriteRetiredError(LEGACY_CUSTOM_REFERENCE_WRITE_ERROR)
  }
}

function assertLegacyAssetsWriteAllowed(c: Context, body?: Record<string, any>) {
  if (!isLegacyCustomReferenceWriteAllowed(c, body)) {
    throw new LegacyAssetsWriteRetiredError(LEGACY_ASSETS_WRITE_ERROR)
  }
}

function retiredLegacyCustomReferenceWrite(c: Context, err: any) {
  if (err instanceof LegacyAssetsWriteRetiredError) {
    return c.json({ code: 410, message: err.message }, 410)
  }
  if (err instanceof LegacyCustomReferenceWriteRetiredError) {
    return c.json({ code: 410, message: err.message }, 410)
  }
  return badRequest(c, err.message)
}

function customRepairShotIdFromAsset(row: { storyboardNum?: number | null; storyboard_num?: number | null; customRepairShotId?: number | null } | Record<string, any>) {
  return Number(row.customRepairShotId || row.storyboardNum || row.storyboard_num || 0) || 0
}

function isPromptScopedCustomReference(row: { storyboardId?: number | null; segmentId?: number | null; storyboardNum?: number | null }) {
  return !!(Number(row.storyboardId || 0) || Number(row.segmentId || 0) || customRepairShotIdFromAsset(row))
}

function isPromptScopedCustomReferenceScope(scope: { storyboardId?: number | null; segmentId?: number | null; customRepairShotId?: number | null }) {
  return !!(Number(scope.storyboardId || 0) || Number(scope.segmentId || 0) || Number(scope.customRepairShotId || 0))
}

function assertNotLegacyPromptScopedCustomReference(asset: typeof schema.assets.$inferSelect) {
  if (asset.category === CUSTOM_REFERENCE_CATEGORY && isPromptScopedCustomReference(asset)) {
    throw new Error(LEGACY_PROMPT_REFERENCE_ERROR)
  }
}

function isReusableDramaCustomReference(row: { episodeId?: number | null; storyboardId?: number | null; segmentId?: number | null; storyboardNum?: number | null }) {
  return !Number(row.episodeId || 0) && !isPromptScopedCustomReference(row)
}

function isCustomReferenceVisibleInEpisode(row: { episodeId?: number | null }, episodeId: number) {
  return !Number(row.episodeId || 0) || Number(row.episodeId || 0) === episodeId
}

function imagePathFromGeneration(generation: typeof schema.imageGenerations.$inferSelect | undefined) {
  if (!generation) return ''
  return normalizeStoredPath(generation.localPath || generation.imageUrl)
}

function serializeAsset(row: any) {
  const customRepairShotId = row?.category === CUSTOM_REFERENCE_CATEGORY ? customRepairShotIdFromAsset(row) : 0
  return toSnakeCase(customRepairShotId ? { ...row, customRepairShotId } : row)
}

function serializeAssets(rows: any[]) {
  return rows.map(serializeAsset)
}

function resolveAssetImageUpdateFromGeneration(
  generationId: number,
  requireReady: boolean,
  allowedDramaId?: number | null,
) {
  const [generation] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, generationId)).all()
  if (!generation) throw new Error('Image generation not found')
  if (allowedDramaId && generation.dramaId && generation.dramaId !== allowedDramaId) {
    throw new Error('Image generation does not belong to this drama')
  }

  const status = compact(generation.status)
  const imagePath = imagePathFromGeneration(generation)
  if (requireReady && (status !== 'completed' || !imagePath)) {
    throw new Error('Image generation is not ready')
  }

  return {
    imageGenId: generation.id,
    url: imagePath || null,
    localPath: imagePath || null,
  }
}

function customReferenceNameExistsInPromptScope(
  dramaId: number,
  name: string,
  scope: { storyboardId: number | null; segmentId: number | null; customRepairShotId?: number | null },
) {
  if (scope.customRepairShotId) {
    return db.select().from(schema.assets).where(and(
      eq(schema.assets.dramaId, dramaId),
      eq(schema.assets.category, CUSTOM_REFERENCE_CATEGORY),
      eq(schema.assets.storyboardNum, scope.customRepairShotId),
      eq(schema.assets.name, name),
      isNull(schema.assets.deletedAt),
    )).all().length > 0
  }
  if (scope.segmentId) {
    return db.select().from(schema.assets).where(and(
      eq(schema.assets.dramaId, dramaId),
      eq(schema.assets.category, CUSTOM_REFERENCE_CATEGORY),
      eq(schema.assets.segmentId, scope.segmentId),
      eq(schema.assets.name, name),
      isNull(schema.assets.deletedAt),
    )).all().length > 0
  }
  if (scope.storyboardId) {
    return db.select().from(schema.assets).where(and(
      eq(schema.assets.dramaId, dramaId),
      eq(schema.assets.category, CUSTOM_REFERENCE_CATEGORY),
      eq(schema.assets.storyboardId, scope.storyboardId),
      eq(schema.assets.name, name),
      isNull(schema.assets.deletedAt),
    )).all().length > 0
  }
  return false
}

function resolveCustomReferenceName(
  dramaId: number,
  value: unknown,
  scope: { storyboardId: number | null; segmentId: number | null; customRepairShotId?: number | null },
) {
  const isPromptScoped = !!(scope.storyboardId || scope.segmentId || scope.customRepairShotId)
  const explicitName = compact(value, 120)
  if (explicitName) {
    if (isPromptScoped) {
      if (customReferenceNameExistsInPromptScope(dramaId, explicitName, scope)) {
        throw new Error('当前 prompt 已有同名参考图，请换一个名称')
      }
    } else {
      assertUniqueReferenceName({ dramaId, kind: CUSTOM_REFERENCE_CATEGORY, refName: explicitName })
    }
    return explicitName
  }

  const base = '自定义参考'
  for (let index = 1; index <= 999; index += 1) {
    const candidate = index === 1 ? base : `${base} ${index}`
    try {
      if (isPromptScoped) {
        if (customReferenceNameExistsInPromptScope(dramaId, candidate, scope)) continue
      } else {
        assertUniqueReferenceName({ dramaId, kind: CUSTOM_REFERENCE_CATEGORY, refName: candidate })
      }
      return candidate
    } catch {
      // Try the next default suffix.
    }
  }
  throw new Error('无法生成可用的自定义参考名称，请手动输入名称')
}

function findAsset(id: number) {
  const [asset] = db.select().from(schema.assets).where(eq(schema.assets.id, id)).all()
  return asset && !asset.deletedAt ? asset : null
}

function resolveScopedAssetOwner(
  dramaId: number,
  rawEpisodeId?: unknown,
  rawStoryboardId?: unknown,
  rawSegmentId?: unknown,
  rawCustomRepairShotId?: unknown,
): CustomReferenceScope {
  const episodeId = rawEpisodeId != null ? Number(rawEpisodeId || 0) : null
  const storyboardId = rawStoryboardId != null ? Number(rawStoryboardId || 0) : null
  const segmentId = rawSegmentId != null ? Number(rawSegmentId || 0) : null
  const customRepairShotId = rawCustomRepairShotId != null ? Number(rawCustomRepairShotId || 0) : null

  if (customRepairShotId) {
    if (storyboardId || segmentId) {
      throw new Error('Custom repair prompt reference cannot also use storyboard or segment scope')
    }
    const [repairShot] = db.select().from(schema.customRepairShots)
      .where(eq(schema.customRepairShots.id, customRepairShotId))
      .all()
    if (!repairShot || repairShot.deletedAt) throw new Error('Custom repair shot not found')
    const [episode] = db.select().from(schema.episodes)
      .where(eq(schema.episodes.id, repairShot.episodeId))
      .all()
    if (!episode || episode.deletedAt) throw new Error('Episode not found')
    if (episode.dramaId !== dramaId) throw new Error('Custom repair shot does not belong to this drama')
    if (episodeId && episodeId !== repairShot.episodeId) {
      throw new Error('Custom repair shot does not belong to the selected episode')
    }
    return {
      episodeId: episodeId || repairShot.episodeId,
      storyboardId: null,
      segmentId: null,
      customRepairShotId,
    }
  }

  if (segmentId) {
    const [segment] = db.select().from(schema.segments)
      .where(eq(schema.segments.id, segmentId))
      .all()
    if (!segment || segment.deletedAt) throw new Error('Segment not found')
    const [episode] = db.select().from(schema.episodes)
      .where(eq(schema.episodes.id, segment.episodeId))
      .all()
    if (!episode || episode.deletedAt) throw new Error('Episode not found')
    if (episode.dramaId !== dramaId) throw new Error('Segment does not belong to this drama')
    if (episodeId && episodeId !== segment.episodeId) {
      throw new Error('Segment does not belong to the selected episode')
    }
    return {
      episodeId: episodeId || segment.episodeId,
      storyboardId: null,
      segmentId,
      customRepairShotId: null,
    }
  }

  if (storyboardId) {
    const [storyboard] = db.select().from(schema.storyboards)
      .where(eq(schema.storyboards.id, storyboardId))
      .all()
    if (!storyboard || storyboard.deletedAt) throw new Error('Storyboard not found')
    const [episode] = db.select().from(schema.episodes)
      .where(eq(schema.episodes.id, storyboard.episodeId))
      .all()
    if (!episode || episode.deletedAt) throw new Error('Episode not found')
    if (episode.dramaId !== dramaId) throw new Error('Storyboard does not belong to this drama')
    if (episodeId && episodeId !== storyboard.episodeId) {
      throw new Error('Storyboard does not belong to the selected episode')
    }
    return {
      episodeId: episodeId || storyboard.episodeId,
      storyboardId,
      segmentId: null,
      customRepairShotId: null,
    }
  }

  if (episodeId) {
    requireActiveEpisodeForDrama(episodeId, dramaId)
  }

  return {
    episodeId: episodeId || null,
    storyboardId: null,
    segmentId: null,
    customRepairShotId: null,
  }
}

function hasRequestedScope(body: Record<string, any>) {
  return body.episode_id !== undefined || body.episodeId !== undefined
    || body.storyboard_id !== undefined || body.storyboardId !== undefined
    || body.segment_id !== undefined || body.segmentId !== undefined
    || body.custom_repair_shot_id !== undefined || body.customRepairShotId !== undefined
}

function assertCustomReferenceRequestScope(
  asset: typeof schema.assets.$inferSelect,
  body: Record<string, any>,
) {
  if (asset.category !== CUSTOM_REFERENCE_CATEGORY || !hasRequestedScope(body)) return
  const requested = resolveScopedAssetOwner(
    asset.dramaId || Number(body.drama_id || body.dramaId || 0) || 0,
    body.episode_id ?? body.episodeId,
    body.storyboard_id ?? body.storyboardId,
    body.segment_id ?? body.segmentId,
    body.custom_repair_shot_id ?? body.customRepairShotId,
  )
  const assetCustomRepairShotId = customRepairShotIdFromAsset(asset)
  if (assetCustomRepairShotId && assetCustomRepairShotId !== requested.customRepairShotId) {
    throw new Error('Custom reference scope does not match the selected custom repair shot')
  }
  if (asset.segmentId && asset.segmentId !== requested.segmentId) {
    throw new Error('Custom reference scope does not match the selected segment')
  }
  if (asset.storyboardId && asset.storyboardId !== requested.storyboardId) {
    throw new Error('Custom reference scope does not match the selected storyboard')
  }
  if (asset.episodeId && asset.episodeId !== requested.episodeId) {
    throw new Error('Custom reference scope does not match the selected episode')
  }
}

// GET /assets?drama_id=1&episode_id=2&category=custom_reference
app.get('/', async (c) => {
  const dramaId = Number(c.req.query('drama_id') || 0)
  const episodeId = Number(c.req.query('episode_id') || 0)
  const segmentId = Number(c.req.query('segment_id') || 0)
  const storyboardId = Number(c.req.query('storyboard_id') || 0)
  const customRepairShotId = Number(c.req.query('custom_repair_shot_id') || c.req.query('customRepairShotId') || 0)
  const category = compact(c.req.query('category'), 80)
  if (dramaId && !getActiveDrama(dramaId)) return badRequest(c, 'Drama not found')
  if (episodeId) {
    try {
      const episode = requireActiveEpisode(episodeId)
      if (dramaId && episode.dramaId !== dramaId) throw new Error('Episode does not belong to this drama')
      requireActiveDrama(episode.dramaId, 'Episode not found')
    } catch (err: any) {
      return badRequest(c, err.message)
    }
  }

  const conditions = [isNull(schema.assets.deletedAt)]
  if (dramaId) conditions.push(eq(schema.assets.dramaId, dramaId))
  if (episodeId) {
    conditions.push(or(
      isNull(schema.assets.episodeId),
      eq(schema.assets.episodeId, episodeId),
    )!)
  }
  if (storyboardId) conditions.push(eq(schema.assets.storyboardId, storyboardId))
  if (segmentId) conditions.push(eq(schema.assets.segmentId, segmentId))
  if (customRepairShotId) conditions.push(eq(schema.assets.storyboardNum, customRepairShotId))
  if (category) conditions.push(eq(schema.assets.category, category))

  if (category === CUSTOM_REFERENCE_CATEGORY && dramaId) {
    if (storyboardId || segmentId || customRepairShotId) {
      return success(c, [])
    }
    const rows = listCanonicalDramaCustomReferences({ dramaId })
      .filter((row) => episodeId
        ? !isPromptScopedCustomReference(row) && isCustomReferenceVisibleInEpisode(row, episodeId)
        : isReusableDramaCustomReference(row))
    return success(c, serializeAssets(rows))
  }

  const rows = db.select().from(schema.assets).where(and(...conditions)).all()
  const visibleRows = storyboardId || segmentId || customRepairShotId
    ? rows.filter(row => row.category !== CUSTOM_REFERENCE_CATEGORY || !isPromptScopedCustomReference(row))
    : rows
  return success(c, serializeAssets(visibleRows))
})

// GET /assets/scope-candidates?drama_id=1 — non-mutating suggestions for promoting repeated assets.
app.get('/scope-candidates', async (c) => {
  try {
    const dramaId = Number(c.req.query('drama_id') || 0)
    const minEpisodeCount = Number(c.req.query('min_episode_count') || 2)
    const candidates = listAssetScopeCandidates({ dramaId, minEpisodeCount })
    return success(c, { candidates })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /assets/scope-candidates/merge — lightweight user-facing merge for duplicate scope suggestions.
app.post('/scope-candidates/merge', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const kind = compact(body.kind, 80)
    const targetLegacyId = Number(body.target_legacy_id || body.targetLegacyId || body.target_id || body.targetId || 0)
    const rawSourceLegacyIds = body.source_legacy_ids || body.sourceLegacyIds || body.source_ids || body.sourceIds || []
    const sourceLegacyIds = Array.isArray(rawSourceLegacyIds) ? rawSourceLegacyIds.map(Number) : []

    if (!['character', 'scene', 'prop'].includes(kind)) {
      throw new Error('Invalid asset kind')
    }
    requireActiveDrama(dramaId)

    const result = mergeAssetLibraryLegacyAssets({
      dramaId,
      kind: kind as 'character' | 'scene' | 'prop',
      targetLegacyId,
      sourceLegacyIds,
      promoteToGlobal: body.promote_to_global !== false && body.promoteToGlobal !== false,
      confirmedSameVisualAsset: body.confirm_same_visual_asset ?? body.confirmSameVisualAsset,
    })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /assets/library-projection?drama_id=1 — read-only Stage 2-B projection into the future asset library shape.
app.get('/library-projection', async (c) => {
  try {
    const dramaId = Number(c.req.query('drama_id') || 0)
    const projection = projectAssetLibrary({ dramaId })
    return success(c, projection)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /assets/library?drama_id=1 — persisted asset library rows after migration/sync.
app.get('/library', async (c) => {
  try {
    const dramaId = Number(c.req.query('drama_id') || 0)
    const library = readPersistedAssetLibrary({ dramaId })
    return success(c, library)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /assets/library-sync — materialize the current legacy projection into real asset library tables.
app.post('/library-sync', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const dramaId = Number(body.drama_id || body.dramaId || c.req.query('drama_id') || 0)
  try {
    requireActiveDrama(dramaId)
    const result = syncAssetLibraryFromLegacy({ dramaId })
    return success(c, result)
  } catch (err: any) {
    if (dramaId) {
      markDramaAssetLibraryStale({
        dramaId,
        reason: 'manual_library_sync_failed',
        lastError: err.message || 'Asset library sync failed',
      })
    }
    return badRequest(c, err.message)
  }
})

// PATCH /assets/library/identities/:id/scope — manually set global/episode scope on persisted asset identity.
app.patch('/library/identities/:id/scope', async (c) => {
  try {
    const assetIdentityId = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const [identity] = db.select().from(schema.assetIdentities)
      .where(eq(schema.assetIdentities.id, assetIdentityId))
      .all()
    if (!identity) throw new Error('Asset identity not found')
    requireActiveDrama(identity.dramaId, 'Asset identity not found')
    const scope = String(body.scope || body.next_scope || '').trim()
    const result = updateAssetLibraryIdentityScope({ assetIdentityId, scope: scope === 'global' ? 'global' : 'episode' })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /assets/library/identities/:id/alias-candidates — record an AI/user suggested alias without changing legacy rows.
app.post('/library/identities/:id/alias-candidates', async (c) => {
  try {
    const assetIdentityId = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const result = recordAssetLibraryAliasCandidate({
      assetIdentityId,
      aliasName: body.alias_name || body.aliasName || body.name,
      source: body.source,
      episodeId: body.episode_id ?? body.episodeId,
      confidence: body.confidence,
    })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /assets/library/identities/:id/alias-candidates/resolve — accept or reject a suggested alias.
app.post('/library/identities/:id/alias-candidates/resolve', async (c) => {
  try {
    const assetIdentityId = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const result = resolveAssetLibraryAliasCandidate({
      assetIdentityId,
      aliasName: body.alias_name || body.aliasName || body.name,
      status: body.status || body.action,
    })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /assets/library/merge-preview — preview an explicit merge between two persisted asset identities.
app.post('/library/merge-preview', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const sourceIdentityId = Number(body.source_identity_id || body.sourceIdentityId || 0)
    const targetIdentityId = Number(body.target_identity_id || body.targetIdentityId || 0)
    requireActiveDrama(dramaId)
    const result = previewAssetLibraryMerge({ dramaId, sourceIdentityId, targetIdentityId })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /assets/library/merge — execute an explicit merge by moving legacy links/occurrences into target identity.
app.post('/library/merge', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const sourceIdentityId = Number(body.source_identity_id || body.sourceIdentityId || 0)
    const targetIdentityId = Number(body.target_identity_id || body.targetIdentityId || 0)
    requireActiveDrama(dramaId)
    const result = mergeAssetLibraryIdentity({
      dramaId,
      sourceIdentityId,
      targetIdentityId,
      confirmedSameVisualAsset: body.confirm_same_visual_asset ?? body.confirmSameVisualAsset,
    })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /assets/:id/save-as-production-asset — explicitly promote a one-off prompt reference into a real production object.
app.post('/:id/save-as-production-asset', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const kind = compact(body.kind || body.target_kind || body.targetKind, 80) as ProductionAssetKind
    if (!['character', 'scene', 'prop'].includes(kind)) throw new Error('target_kind must be character, scene, or prop')
    const asset = findAsset(id)
    if (!asset) throw new Error('Asset not found')
    assertNotLegacyPromptScopedCustomReference(asset)
    if (asset.category === CUSTOM_REFERENCE_CATEGORY) {
      assertLegacyCustomReferenceWriteAllowed(c, body)
    } else {
      assertLegacyAssetsWriteAllowed(c, body)
    }
    const row = promoteCustomReferenceToProductionAsset({
      assetId: id,
      kind,
      name: body.name,
      episodeId: body.episode_id ?? body.episodeId,
      isGlobal: body.is_global ?? body.isGlobal,
    })
    return created(c, toSnakeCase(row))
  } catch (err: any) {
    return retiredLegacyCustomReferenceWrite(c, err)
  }
})

// POST /assets — create a lightweight image asset/custom reference.
app.post('/', async (c) => {
  const body = await c.req.json()
  const dramaId = Number(body.drama_id || body.dramaId || 0)
  if (!dramaId) return badRequest(c, 'drama_id is required')

  try {
    requireActiveDrama(dramaId)
    const scope = resolveScopedAssetOwner(
      dramaId,
      body.episode_id ?? body.episodeId,
      body.storyboard_id ?? body.storyboardId,
      body.segment_id ?? body.segmentId,
      body.custom_repair_shot_id ?? body.customRepairShotId,
    )

    const category = compact(body.category, 80) || CUSTOM_REFERENCE_CATEGORY
    if (category === CUSTOM_REFERENCE_CATEGORY && isPromptScopedCustomReferenceScope(scope)) {
      return badRequest(c, 'Prompt-scoped custom references must use /prompt-references')
    }

    const imageGenerationId = Number(body.image_generation_id || body.imageGenId || 0)
    let imageUpdate: Record<string, any> = {}
    if (imageGenerationId) {
      imageUpdate = resolveAssetImageUpdateFromGeneration(imageGenerationId, false, dramaId)
    }

    const ts = now()
    const name = resolveCustomReferenceName(dramaId, body.name, scope)
    const localPath = normalizeStoredPath(body.local_path || body.localPath || body.path)
    const url = normalizeStoredPath(body.url || localPath)
    if (category === CUSTOM_REFERENCE_CATEGORY && !isPromptScopedCustomReferenceScope(scope)) {
      assertLegacyCustomReferenceWriteAllowed(c, body)
      const row = createCanonicalCustomReferenceAsset({
        dramaId,
        episodeId: scope.episodeId,
        name,
        description: compact(body.description, 1000),
        type: compact(body.type, 80) || 'image',
        imageUrl: (imageUpdate.url ?? url) || null,
        localPath: (imageUpdate.localPath ?? (localPath || url)) || null,
        imageGenerationId: imageUpdate.imageGenId ?? null,
        isGlobal: !scope.episodeId,
        source: 'manual',
      })
      return created(c, serializeAsset(row))
    }
    assertLegacyAssetsWriteAllowed(c, body)
    const row = withCriticalAssetLibrarySync({
      dramaId,
      write: (tx) => {
        const result = tx.insert(schema.assets).values({
          dramaId,
          episodeId: scope.episodeId,
          storyboardId: scope.storyboardId,
          segmentId: scope.segmentId,
          storyboardNum: scope.customRepairShotId,
          name,
          description: compact(body.description, 1000),
          type: compact(body.type, 80) || 'image',
          category,
          url: (imageUpdate.url ?? url) || null,
          localPath: (imageUpdate.localPath ?? (localPath || url)) || null,
          imageGenId: imageUpdate.imageGenId ?? null,
          createdAt: ts,
          updatedAt: ts,
        }).run()
        return tx.select().from(schema.assets)
          .where(eq(schema.assets.id, Number(result.lastInsertRowid))).all()[0]
      },
    })
    return created(c, serializeAsset(row))
  } catch (err: any) {
    return retiredLegacyCustomReferenceWrite(c, err)
  }
})

// PATCH /assets/:id — update metadata or select a completed generation as current.
app.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const asset = findAsset(id)
  if (!asset) return badRequest(c, 'Asset not found')

  try {
    requireActiveDrama(asset.dramaId || 0, 'Asset not found')
    assertNotLegacyPromptScopedCustomReference(asset)
    if (asset.category === CUSTOM_REFERENCE_CATEGORY && !isPromptScopedCustomReference(asset)) {
      assertLegacyCustomReferenceWriteAllowed(c, body)
      syncAssetLibraryFromLegacy({ dramaId: asset.dramaId || 0 })
      const row = updateCanonicalCustomReferenceAsset({
        assetId: id,
        fields: {
          name: body.name !== undefined ? body.name : undefined,
          description: body.description !== undefined ? body.description : undefined,
          type: body.type !== undefined ? body.type : undefined,
          episodeId: body.episode_id !== undefined || body.episodeId !== undefined
            ? Number((body.episode_id ?? body.episodeId) || 0) || null
            : undefined,
          isGlobal: body.is_global !== undefined || body.isGlobal !== undefined
            ? !!(body.is_global ?? body.isGlobal)
            : undefined,
          ...(body.url !== undefined || body.local_path !== undefined || body.localPath !== undefined || body.path !== undefined
            ? (() => {
              const localPath = normalizeStoredPath(body.local_path || body.localPath || body.path || body.url)
              return {
                localPath: localPath || null,
                imageUrl: normalizeStoredPath(body.url || localPath) || null,
              }
            })()
            : {}),
          ...(body.image_generation_id !== undefined || body.imageGenId !== undefined
            ? (() => {
              const resolved = resolveAssetImageUpdateFromGeneration(Number(body.image_generation_id ?? body.imageGenId), true, asset.dramaId)
              return {
                imageGenerationId: resolved.imageGenId,
                imageUrl: resolved.url,
                localPath: resolved.localPath,
              }
            })()
            : {}),
          source: 'manual_update',
        },
      })
      const visualChanged = ['name', 'description', 'url', 'local_path', 'localPath', 'path', 'image_gen_id', 'image_generation_id', 'imageGenId']
        .some(key => body[key] !== undefined)
      if (asset.category === CUSTOM_REFERENCE_CATEGORY && visualChanged) {
        invalidateCurrentVisualOutputsForDramaAssets({
          dramaId: asset.dramaId || row.dramaId || 0,
          kind: 'custom_reference',
          assetIds: [row.id],
          refNames: [asset.name, row.name].map(name => String(name || '').trim()).filter(Boolean),
          reason: `Custom reference ${row.id} edited; downstream outputs invalidated`,
        })
      }
      return success(c, serializeAsset(row))
    }
    assertLegacyAssetsWriteAllowed(c, body)
    const updates: Record<string, any> = { updatedAt: now() }
    if (body.name !== undefined) {
      const nextName = compact(body.name, 120) || compact(asset.name, 120) || '自定义参考'
      if (nextName !== asset.name) {
        assertUniqueReferenceName({
          dramaId: asset.dramaId || 0,
          kind: CUSTOM_REFERENCE_CATEGORY,
          refName: nextName,
          excludeId: asset.id,
        })
      }
      updates.name = nextName
    }
    if (body.description !== undefined) updates.description = compact(body.description, 1000)
    if (hasRequestedScope(body)) {
      const scope = resolveScopedAssetOwner(
        asset.dramaId || 0,
        body.episode_id ?? body.episodeId ?? asset.episodeId,
        body.storyboard_id ?? body.storyboardId ?? asset.storyboardId,
        body.segment_id ?? body.segmentId ?? asset.segmentId,
        body.custom_repair_shot_id ?? body.customRepairShotId ?? customRepairShotIdFromAsset(asset),
      )
      updates.episodeId = scope.episodeId
      updates.storyboardId = scope.storyboardId
      updates.segmentId = scope.segmentId
      updates.storyboardNum = scope.customRepairShotId
    }
    if (body.url !== undefined || body.local_path !== undefined || body.localPath !== undefined || body.path !== undefined) {
      const localPath = normalizeStoredPath(body.local_path || body.localPath || body.path || body.url)
      updates.localPath = localPath || null
      updates.url = normalizeStoredPath(body.url || localPath) || null
    }
    if (body.image_generation_id !== undefined || body.imageGenId !== undefined) {
      Object.assign(
        updates,
        resolveAssetImageUpdateFromGeneration(Number(body.image_generation_id ?? body.imageGenId), true, asset.dramaId),
      )
    }
    const visualChanged = ['name', 'description', 'url', 'localPath', 'imageGenId', 'storyboardNum']
      .some(key => key in updates && updates[key] !== (asset as any)[key])
    const refNames = [asset.name, updates.name].map(name => String(name || '').trim()).filter(Boolean)

    const row = withCriticalAssetLibrarySync({
      dramaId: asset.dramaId || 0,
      write: (tx) => {
        tx.update(schema.assets).set(updates).where(eq(schema.assets.id, id)).run()
        return tx.select().from(schema.assets).where(eq(schema.assets.id, id)).all()[0]
      },
    })
    if (asset.category === CUSTOM_REFERENCE_CATEGORY && visualChanged) {
      invalidateCurrentVisualOutputsForDramaAssets({
        dramaId: asset.dramaId || row.dramaId || 0,
        kind: 'custom_reference',
        assetIds: [id],
        refNames,
        reason: `Custom reference ${id} edited; downstream outputs invalidated`,
      })
    }
    return success(c, serializeAsset(row))
  } catch (err: any) {
    return retiredLegacyCustomReferenceWrite(c, err)
  }
})

// DELETE /assets/:id — soft-delete a lightweight asset/custom reference without removing files.
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const asset = findAsset(id)
  if (!asset) return badRequest(c, 'Asset not found')
  if (!getActiveDrama(asset.dramaId || 0)) return badRequest(c, 'Asset not found')

  if (asset.category === CUSTOM_REFERENCE_CATEGORY) {
    if (isPromptScopedCustomReference(asset)) return badRequest(c, LEGACY_PROMPT_REFERENCE_ERROR)
    if (!isPromptScopedCustomReference(asset)) {
      try {
        assertLegacyCustomReferenceWriteAllowed(c)
      } catch (err: any) {
        return retiredLegacyCustomReferenceWrite(c, err)
      }
      const row = archiveCanonicalCustomReferenceAsset(id)
      invalidateCurrentVisualOutputsForDramaAssets({
        dramaId: asset.dramaId || 0,
        kind: 'custom_reference',
        assetIds: [row.id],
        refNames: [asset.name, row.name].map(name => String(name || '').trim()).filter(Boolean),
        reason: `Custom reference ${row.id} removed; downstream outputs invalidated`,
      })
      return success(c)
    }
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId: asset.dramaId || 0,
      kind: 'custom_reference',
      assetIds: [id],
      refNames: [asset.name].map(name => String(name || '').trim()).filter(Boolean),
      reason: `Custom reference ${id} removed; downstream outputs invalidated`,
    })
  }
  try {
    assertLegacyAssetsWriteAllowed(c)
  } catch (err: any) {
    return retiredLegacyCustomReferenceWrite(c, err)
  }
  db.update(schema.assets)
    .set({ deletedAt: now(), updatedAt: now() })
    .where(eq(schema.assets.id, id))
    .run()
  syncAssetLibraryAfterLegacyWrite({ dramaId: asset.dramaId || 0 })
  return success(c)
})

// POST /assets/:id/generate-image — generate a new current version for a custom reference.
app.post('/:id/generate-image', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const asset = findAsset(id)
  if (!asset) return badRequest(c, 'Asset not found')
  if (!getActiveDrama(asset.dramaId || Number(body.drama_id || body.dramaId || 0) || 0)) return badRequest(c, 'Asset not found')

  const prompt = compact(body.prompt || asset.description || asset.name, 3000)
  if (!prompt) return badRequest(c, 'prompt is required')

  try {
    assertNotLegacyPromptScopedCustomReference(asset)
    assertCustomReferenceRequestScope(asset, body)
    if (asset.category === CUSTOM_REFERENCE_CATEGORY) {
      assertLegacyCustomReferenceWriteAllowed(c, body)
    }
    if (asset.category !== CUSTOM_REFERENCE_CATEGORY) {
      assertLegacyAssetsWriteAllowed(c, body)
    }
    const imageGenerationId = await generateImage({
      dramaId: asset.dramaId || Number(body.drama_id || body.dramaId || 0) || undefined,
      episodeId: asset.episodeId || undefined,
      targetType: CUSTOM_REFERENCE_CATEGORY,
      imageType: CUSTOM_REFERENCE_CATEGORY,
      frameType: `${CUSTOM_REFERENCE_CATEGORY}_asset:${asset.id}`,
      label: compact(asset.name, 80),
      prompt,
      size: body.size,
      quality: body.quality,
      configId: body.config_id != null ? Number(body.config_id) : undefined,
      referenceImages: Array.isArray(body.reference_images)
        ? body.reference_images.map((item: unknown) => normalizeStoredPath(item)).filter(Boolean)
        : undefined,
    })

    const row = withCriticalAssetLibrarySync({
      dramaId: asset.dramaId || Number(body.drama_id || body.dramaId || 0) || 0,
      write: (tx) => {
        tx.update(schema.assets)
          .set({
            imageGenId: imageGenerationId,
            url: null,
            localPath: null,
            updatedAt: now(),
          })
          .where(eq(schema.assets.id, id))
          .run()
        return tx.select().from(schema.assets).where(eq(schema.assets.id, id)).all()[0]
      },
    })
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId: asset.dramaId || row.dramaId || Number(body.drama_id || body.dramaId || 0) || 0,
      kind: 'custom_reference',
      assetIds: [id],
      refNames: [asset.name || row.name || ''],
      reason: `Custom reference ${id} image generation started; downstream outputs invalidated`,
    })
    return success(c, { asset: serializeAsset(row), image_generation_id: imageGenerationId })
  } catch (err: any) {
    return retiredLegacyCustomReferenceWrite(c, err)
  }
})

// POST /assets/:id/apply-generation — select completed image history for this asset.
app.post('/:id/apply-generation', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const generationId = Number(body.image_generation_id || body.imageGenId || 0)
  if (!generationId) return badRequest(c, 'image_generation_id is required')
  const asset = findAsset(id)
  if (!asset) return badRequest(c, 'Asset not found')

  try {
    requireActiveDrama(asset.dramaId || 0, 'Asset not found')
    assertNotLegacyPromptScopedCustomReference(asset)
    assertCustomReferenceRequestScope(asset, body)
    if (asset.category === CUSTOM_REFERENCE_CATEGORY && !isPromptScopedCustomReference(asset)) {
      assertLegacyCustomReferenceWriteAllowed(c, body)
    }
    if (asset.category !== CUSTOM_REFERENCE_CATEGORY) {
      assertLegacyAssetsWriteAllowed(c, body)
    }
    const updates = resolveAssetImageUpdateFromGeneration(generationId, true, asset.dramaId)
    if (asset.category === CUSTOM_REFERENCE_CATEGORY && !isPromptScopedCustomReference(asset)) {
      const result = setCurrentCustomReferenceVersionFromGeneration({
        assetId: id,
        generationId,
        imagePath: updates.localPath || updates.url || '',
        prompt: asset.description,
      })
      const [row] = db.select().from(schema.assets).where(eq(schema.assets.id, result.assetId)).all()
      invalidateCurrentVisualOutputsForDramaAssets({
        dramaId: asset.dramaId || row?.dramaId || 0,
        kind: 'custom_reference',
        assetIds: [result.assetId],
        refNames: [asset.name || row?.name || ''],
        reason: `Custom reference ${result.assetId} image version changed; downstream outputs invalidated`,
      })
      return success(c, { asset: serializeAsset(row), image_url: updates.url })
    }
    const row = withCriticalAssetLibrarySync({
      dramaId: asset.dramaId || 0,
      write: (tx) => {
        tx.update(schema.assets)
          .set({ ...updates, updatedAt: now() })
          .where(eq(schema.assets.id, id))
          .run()
        return tx.select().from(schema.assets).where(eq(schema.assets.id, id)).all()[0]
      },
    })
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId: asset.dramaId || row.dramaId || 0,
      kind: 'custom_reference',
      assetIds: [id],
      refNames: [asset.name || row.name || ''],
      reason: `Custom reference ${id} image version changed; downstream outputs invalidated`,
    })
    return success(c, { asset: serializeAsset(row), image_url: updates.url })
  } catch (err: any) {
    return retiredLegacyCustomReferenceWrite(c, err)
  }
})

export default app
