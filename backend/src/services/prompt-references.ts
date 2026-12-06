import { and, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { invalidateReferenceResolutionCache } from './asset-reference-cache.js'
import { requireActiveDrama, requireActiveEpisode, requireActiveEpisodeForDrama } from './production-guards.js'

type PromptReferenceScope = {
  episodeId: number | null
  storyboardId: number | null
  segmentId: number | null
  customRepairShotId: number | null
}

export type PromptReferenceRow = typeof schema.promptReferences.$inferSelect

function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizeStoredPath(value: unknown) {
  const raw = compact(value, 1000)
  return raw.startsWith('/') ? raw.slice(1) : raw
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? id : 0
}

function promptReferenceImage(row: { localPath?: string | null; url?: string | null }) {
  return compact(row.localPath || row.url, 1000)
}

function requirePromptReferenceNameAvailable(
  dramaId: number,
  name: string,
  scope: PromptReferenceScope,
  excludeId?: number | null,
) {
  const conditions = [
    eq(schema.promptReferences.dramaId, dramaId),
    eq(schema.promptReferences.name, name),
    isNull(schema.promptReferences.deletedAt),
  ]
  if (scope.customRepairShotId) {
    conditions.push(eq(schema.promptReferences.customRepairShotId, scope.customRepairShotId))
  } else if (scope.segmentId) {
    conditions.push(eq(schema.promptReferences.segmentId, scope.segmentId))
  } else if (scope.storyboardId) {
    conditions.push(eq(schema.promptReferences.storyboardId, scope.storyboardId))
  } else if (scope.episodeId) {
    conditions.push(eq(schema.promptReferences.episodeId, scope.episodeId))
    conditions.push(isNull(schema.promptReferences.storyboardId))
    conditions.push(isNull(schema.promptReferences.segmentId))
    conditions.push(isNull(schema.promptReferences.customRepairShotId))
  } else {
    conditions.push(isNull(schema.promptReferences.episodeId))
    conditions.push(isNull(schema.promptReferences.storyboardId))
    conditions.push(isNull(schema.promptReferences.segmentId))
    conditions.push(isNull(schema.promptReferences.customRepairShotId))
  }

  const conflict = db.select().from(schema.promptReferences)
    .where(and(...conditions))
    .all()
    .find(row => row.id !== Number(excludeId || 0))
  if (conflict) throw new Error('当前 prompt 已有同名参考图，请换一个名称')
}

function resolvePromptReferenceName(
  dramaId: number,
  value: unknown,
  scope: PromptReferenceScope,
  excludeId?: number | null,
) {
  const explicitName = compact(value, 120)
  if (explicitName) {
    requirePromptReferenceNameAvailable(dramaId, explicitName, scope, excludeId)
    return explicitName
  }

  const base = '参考图'
  for (let index = 1; index <= 999; index += 1) {
    const candidate = index === 1 ? base : `${base} ${index}`
    try {
      requirePromptReferenceNameAvailable(dramaId, candidate, scope, excludeId)
      return candidate
    } catch {
      // Try the next default suffix.
    }
  }
  throw new Error('无法生成可用的参考图名称，请手动输入名称')
}

export function resolvePromptReferenceScope(
  dramaId: number,
  rawEpisodeId?: unknown,
  rawStoryboardId?: unknown,
  rawSegmentId?: unknown,
  rawCustomRepairShotId?: unknown,
): PromptReferenceScope {
  const episodeId = rawEpisodeId != null ? positiveId(rawEpisodeId) : 0
  const storyboardId = rawStoryboardId != null ? positiveId(rawStoryboardId) : 0
  const segmentId = rawSegmentId != null ? positiveId(rawSegmentId) : 0
  const customRepairShotId = rawCustomRepairShotId != null ? positiveId(rawCustomRepairShotId) : 0

  if (customRepairShotId) {
    if (storyboardId || segmentId) {
      throw new Error('Prompt reference cannot mix custom repair, storyboard, and segment scope')
    }
    const [repairShot] = db.select().from(schema.customRepairShots)
      .where(eq(schema.customRepairShots.id, customRepairShotId))
      .all()
    if (!repairShot || repairShot.deletedAt) throw new Error('Custom repair shot not found')
    const episode = requireActiveEpisode(repairShot.episodeId)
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
    const episode = requireActiveEpisode(segment.episodeId)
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
    const episode = requireActiveEpisode(storyboard.episodeId)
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

  if (episodeId) requireActiveEpisodeForDrama(episodeId, dramaId)
  return {
    episodeId: episodeId || null,
    storyboardId: null,
    segmentId: null,
    customRepairShotId: null,
  }
}

function invalidatePromptReferenceScope(row: {
  dramaId: number
  episodeId?: number | null
  storyboardId?: number | null
  segmentId?: number | null
}) {
  invalidateReferenceResolutionCache({
    dramaId: row.dramaId,
    episodeId: row.episodeId,
    storyboardId: row.storyboardId,
  })
}

export function serializePromptReference(row: PromptReferenceRow) {
  return {
    id: row.id,
    drama_id: row.dramaId,
    episode_id: row.episodeId,
    storyboard_id: row.storyboardId,
    segment_id: row.segmentId,
    custom_repair_shot_id: row.customRepairShotId,
    name: row.name,
    description: row.description,
    type: row.type,
    category: 'prompt_reference',
    kind: 'prompt_reference',
    source_type: 'prompt_reference',
    url: row.url,
    local_path: row.localPath,
    image_gen_id: row.imageGenId,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    deleted_at: row.deletedAt,
  }
}

export function findPromptReference(id: number) {
  const [row] = db.select().from(schema.promptReferences)
    .where(eq(schema.promptReferences.id, id))
    .all()
  return row && !row.deletedAt ? row : null
}

export function createPromptReference(input: {
  dramaId: number
  episodeId?: number | null
  storyboardId?: number | null
  segmentId?: number | null
  customRepairShotId?: number | null
  name?: string
  description?: string
  type?: string
  url?: string | null
  localPath?: string | null
  imageGenId?: number | null
}) {
  const dramaId = positiveId(input.dramaId)
  if (!dramaId) throw new Error('drama_id is required')
  requireActiveDrama(dramaId)
  const scope = resolvePromptReferenceScope(
    dramaId,
    input.episodeId,
    input.storyboardId,
    input.segmentId,
    input.customRepairShotId,
  )
  const name = resolvePromptReferenceName(dramaId, input.name, scope)
  const ts = now()
  const localPath = normalizeStoredPath(input.localPath || input.url)
  const url = normalizeStoredPath(input.url || localPath)
  const res = db.insert(schema.promptReferences).values({
    dramaId,
    episodeId: scope.episodeId,
    storyboardId: scope.storyboardId,
    segmentId: scope.segmentId,
    customRepairShotId: scope.customRepairShotId,
    name,
    description: compact(input.description, 1000),
    type: compact(input.type, 80) || 'image',
    url: url || null,
    localPath: localPath || url || null,
    imageGenId: Number(input.imageGenId || 0) || null,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const row = findPromptReference(Number(res.lastInsertRowid))
  if (!row) throw new Error('Prompt reference not found')
  invalidatePromptReferenceScope(row)
  return row
}

export function listPromptReferences(options: {
  dramaId?: number | null
  episodeId?: number | null
  storyboardId?: number | null
  segmentId?: number | null
  customRepairShotId?: number | null
}) {
  const dramaId = positiveId(options.dramaId)
  const episodeId = positiveId(options.episodeId)
  const storyboardId = positiveId(options.storyboardId)
  const segmentId = positiveId(options.segmentId)
  const customRepairShotId = positiveId(options.customRepairShotId)
  const hasExplicitChildScope = !!(storyboardId || segmentId || customRepairShotId)
  if (dramaId && !requireActiveDrama(dramaId)) return []
  if (episodeId) {
    const episode = requireActiveEpisode(episodeId)
    if (dramaId && episode.dramaId !== dramaId) throw new Error('Episode does not belong to this drama')
  }

  const conditions = [isNull(schema.promptReferences.deletedAt)]
  if (dramaId) conditions.push(eq(schema.promptReferences.dramaId, dramaId))
  if (episodeId) {
    conditions.push(or(
      isNull(schema.promptReferences.episodeId),
      eq(schema.promptReferences.episodeId, episodeId),
    )!)
    if (!hasExplicitChildScope) {
      conditions.push(isNull(schema.promptReferences.storyboardId))
      conditions.push(isNull(schema.promptReferences.segmentId))
      conditions.push(isNull(schema.promptReferences.customRepairShotId))
    }
  }
  if (storyboardId) conditions.push(eq(schema.promptReferences.storyboardId, storyboardId))
  if (segmentId) conditions.push(eq(schema.promptReferences.segmentId, segmentId))
  if (customRepairShotId) conditions.push(eq(schema.promptReferences.customRepairShotId, customRepairShotId))

  return db.select().from(schema.promptReferences)
    .where(and(...conditions))
    .all()
}

export function updatePromptReference(id: number, input: Record<string, unknown>) {
  const current = findPromptReference(id)
  if (!current) throw new Error('Prompt reference not found')
  requireActiveDrama(current.dramaId, 'Prompt reference not found')
  const updates: Record<string, unknown> = { updatedAt: now() }

  const scopeChanged = input.episode_id !== undefined || input.episodeId !== undefined
    || input.storyboard_id !== undefined || input.storyboardId !== undefined
    || input.segment_id !== undefined || input.segmentId !== undefined
    || input.custom_repair_shot_id !== undefined || input.customRepairShotId !== undefined
  const scope = scopeChanged
    ? resolvePromptReferenceScope(
      current.dramaId,
      input.episode_id ?? input.episodeId ?? current.episodeId,
      input.storyboard_id ?? input.storyboardId ?? current.storyboardId,
      input.segment_id ?? input.segmentId ?? current.segmentId,
      input.custom_repair_shot_id ?? input.customRepairShotId ?? current.customRepairShotId,
    )
    : {
      episodeId: current.episodeId,
      storyboardId: current.storyboardId,
      segmentId: current.segmentId,
      customRepairShotId: current.customRepairShotId,
    }

  if (scopeChanged) {
    updates.episodeId = scope.episodeId
    updates.storyboardId = scope.storyboardId
    updates.segmentId = scope.segmentId
    updates.customRepairShotId = scope.customRepairShotId
  }
  if (input.name !== undefined) {
    updates.name = resolvePromptReferenceName(current.dramaId, input.name, scope, current.id)
  }
  if (input.description !== undefined) updates.description = compact(input.description, 1000)
  if (input.type !== undefined) updates.type = compact(input.type, 80) || 'image'
  if (input.url !== undefined || input.local_path !== undefined || input.localPath !== undefined || input.path !== undefined) {
    const localPath = normalizeStoredPath(input.local_path || input.localPath || input.path || input.url)
    updates.localPath = localPath || null
    updates.url = normalizeStoredPath(input.url || localPath) || null
  }
  if (input.image_generation_id !== undefined || input.imageGenId !== undefined) {
    updates.imageGenId = positiveId(input.image_generation_id ?? input.imageGenId) || null
  }

  db.update(schema.promptReferences).set(updates)
    .where(eq(schema.promptReferences.id, id))
    .run()
  const row = findPromptReference(id)
  if (!row) throw new Error('Prompt reference not found')
  invalidatePromptReferenceScope(current)
  invalidatePromptReferenceScope(row)
  return row
}

export function softDeletePromptReference(id: number) {
  const row = findPromptReference(id)
  if (!row) throw new Error('Prompt reference not found')
  requireActiveDrama(row.dramaId, 'Prompt reference not found')
  db.update(schema.promptReferences)
    .set({ deletedAt: now(), updatedAt: now() })
    .where(eq(schema.promptReferences.id, id))
    .run()
  invalidatePromptReferenceScope(row)
}

export function applyGenerationToPromptReference(id: number, generationId: number, imagePath: string) {
  const row = findPromptReference(id)
  if (!row) throw new Error('Prompt reference not found')
  requireActiveDrama(row.dramaId, 'Prompt reference not found')
  db.update(schema.promptReferences)
    .set({
      url: imagePath,
      localPath: imagePath,
      imageGenId: generationId,
      type: row.type || 'image',
      updatedAt: now(),
    })
    .where(eq(schema.promptReferences.id, id))
    .run()
  const updated = findPromptReference(id)
  if (!updated) throw new Error('Prompt reference not found')
  invalidatePromptReferenceScope(updated)
  return updated
}

export function listStoryboardPromptReferenceEntries(storyboardId: number) {
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  if (!storyboard || storyboard.deletedAt) return []
  const episode = requireActiveEpisode(storyboard.episodeId)
  const rowsById = new Map<number, PromptReferenceRow>()
  for (const row of [
    ...listPromptReferences({ dramaId: episode.dramaId, episodeId: episode.id }),
    ...listPromptReferences({ dramaId: episode.dramaId, episodeId: episode.id, storyboardId }),
  ]) {
    rowsById.set(row.id, row)
  }
  return [...rowsById.values()]
    .filter((row) => {
      if (row.customRepairShotId || row.segmentId) return false
      if (row.storyboardId) return row.storyboardId === storyboardId
      return row.episodeId === episode.id
    })
    .filter(row => !!compact(row.name) && !!promptReferenceImage(row))
}

export function listGridPromptReferenceEntries(storyboardIds: number[], dramaId: number) {
  const ids = [...new Set(storyboardIds.map(positiveId).filter(Boolean))]
  if (!ids.length || !dramaId) return []
  const rows: PromptReferenceRow[] = []
  const seen = new Set<number>()
  for (const storyboardId of ids) {
    for (const row of listStoryboardPromptReferenceEntries(storyboardId)) {
      if (row.dramaId !== dramaId || seen.has(row.id)) continue
      seen.add(row.id)
      rows.push(row)
    }
  }
  return rows
}
