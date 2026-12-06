import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { listAssetScopeCandidates } from '../services/asset-scope-candidates.js'
import { projectAssetLibrary } from '../services/asset-library-projection.js'
import {
  mergeAssetLibraryIdentity,
  mergeAssetLibraryLegacyAssets,
  previewAssetLibraryMerge,
  recordAssetLibraryAliasCandidate,
  resolveEpisodePendingAssetConflict,
  resolveAssetLibraryAliasCandidate,
  updateAssetLibraryIdentityScope,
} from '../services/asset-library-admin.js'
import {
  markDramaAssetLibraryStale,
  readPersistedAssetLibrary,
  syncAssetLibraryFromLegacy,
} from '../services/asset-library-sync.js'
import { requireActiveDrama } from '../services/production-guards.js'
import { badRequest, success } from '../utils/response.js'

const app = new Hono()

function compact(value: unknown, max = 80) {
  return String(value ?? '').trim().slice(0, max)
}

// GET /asset-governance/scope-candidates?drama_id=1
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

// POST /asset-governance/scope-candidates/merge
app.post('/scope-candidates/merge', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const kind = compact(body.kind)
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

// GET /asset-governance/library-projection?drama_id=1
app.get('/library-projection', async (c) => {
  try {
    const dramaId = Number(c.req.query('drama_id') || 0)
    const projection = projectAssetLibrary({ dramaId })
    return success(c, projection)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /asset-governance/library?drama_id=1
app.get('/library', async (c) => {
  try {
    const dramaId = Number(c.req.query('drama_id') || 0)
    const library = readPersistedAssetLibrary({ dramaId })
    return success(c, library)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /asset-governance/library-sync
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

// PATCH /asset-governance/library/identities/:id/scope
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

// POST /asset-governance/library/identities/:id/alias-candidates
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

// POST /asset-governance/library/identities/:id/alias-candidates/resolve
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

// POST /asset-governance/episodes/:episodeId/pending-conflicts/resolve
app.post('/episodes/:episodeId/pending-conflicts/resolve', async (c) => {
  try {
    const episodeId = Number(c.req.param('episodeId') || 0)
    const body = await c.req.json().catch(() => ({}))
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const kind = compact(body.kind)
    const legacyId = Number(body.legacy_id || body.legacyId || body.asset_id || body.assetId || 0)
    const candidateName = body.candidate_name || body.candidateName || body.name
    const action = body.action || body.status
    if (!['character', 'scene', 'prop'].includes(kind)) {
      throw new Error('Invalid asset kind')
    }
    requireActiveDrama(dramaId)
    const result = resolveEpisodePendingAssetConflict({
      dramaId,
      episodeId,
      kind: kind as 'character' | 'scene' | 'prop',
      legacyId,
      candidateName,
      action,
      name: body.split_name || body.splitName || body.name_override || body.nameOverride,
    })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /asset-governance/library/merge-preview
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

// POST /asset-governance/library/merge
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

export default app
