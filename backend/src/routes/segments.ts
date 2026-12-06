import { Hono } from 'hono'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { badRequest, created, now, success } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { requireActiveEpisode } from '../services/production-guards.js'
import {
  requireLockedEpisodeStoryboardVersion,
  resolveEpisodeStoryboardVersion,
} from '../services/storyboard-versions.js'
import { ensureSegmentStoryContext } from '../services/segment-context-refresh.js'
import { normalizeReferencesForTarget } from '../services/prompt-reference-validation.js'
import {
  assertSegmentArrangementCurrent,
  markEpisodeStoryboardVersionSegmentsOutdated,
  markStaleSegmentsOutdatedForStoryboardVersion,
} from '../services/segment-arrangement-validity.js'

const app = new Hono()
const MIN_SEGMENT_SECONDS = 10
const MAX_SEGMENT_SECONDS = 15
const MAX_SHOT_SECONDS = 15
const ARRANGEMENT_PROCESSING_TTL_MS = 10 * 60 * 1000
const ARRANGEMENT_TIMEOUT_ERROR = '片段分组处理超时，请重新保存片段分组。'

type StoryboardRow = typeof schema.storyboards.$inferSelect
type SegmentRow = typeof schema.segments.$inferSelect
type StoryboardVersionRow = typeof schema.storyboardVersions.$inferSelect
type SegmentArrangementStatus = 'processing' | 'completed' | 'failed'

function normalizeDuration(value: unknown, fallback = 5) {
  const parsed = Math.round(Number(value))
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return parsed
}

function shotNumber(storyboard: StoryboardRow, index = 0) {
  return Number(storyboard.storyboardNumber || index + 1)
}

function storyboardLabel(storyboard: StoryboardRow, index = 0) {
  return `镜头 #${String(shotNumber(storyboard, index)).padStart(2, '0')}`
}

function buildSegmentTitle(items: StoryboardRow[], index: number) {
  const firstTitle = String(items[0]?.title || items[0]?.description || '').trim()
  return firstTitle ? `片段 #${String(index + 1).padStart(2, '0')} · ${firstTitle}` : `片段 #${String(index + 1).padStart(2, '0')}`
}

function buildSegmentDescription(items: StoryboardRow[]) {
  const first = items[0]
  const last = items[items.length - 1]
  const range = first && last
    ? `${storyboardLabel(first)}-${storyboardLabel(last)}`
    : ''
  const summary = items
    .map((item, index) => String(item.title || item.description || storyboardLabel(item, index)).trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(' / ')
  return [range, summary].filter(Boolean).join('：')
}

function chooseSegmentStoryboardLayout(items: StoryboardRow[], duration?: number) {
  const totalDuration = Number(duration ?? items.reduce((sum, item) => sum + normalizeDuration(item.duration, 5), 0))
  const sceneKeys = new Set(items
    .map(item => `${String(item.location || '').trim()}|${String(item.time || '').trim()}`)
    .filter(key => key !== '|'))
  const shotTypes = new Set(items.map(item => String(item.shotType || '').trim()).filter(Boolean))
  const turnScore = items.reduce((sum, item) => {
    const text = [
      item.title,
      item.description,
      item.action,
      item.dialogue,
      item.movement,
      item.atmosphere,
      item.result,
    ].map(value => String(value || '')).join(' ')
    const hasTurn = /(转|忽然|突然|发现|意识|震惊|紧张|冲突|靠近|离开|进入|抬头|回头|崩溃|犹豫|对峙|追|躲|拉|推|举|落|笑|哭|喊|dialogue|realize|turn|shock|tension|move)/i.test(text)
    return sum + (hasTurn ? 1 : 0)
  }, 0)
  if (
    items.length >= 4
    || totalDuration >= 13
    || sceneKeys.size > 1
    || shotTypes.size >= 3
    || turnScore >= 3
  ) {
    return '4x4'
  }
  return '3x3'
}

function listStoryboards(episodeId: number, storyboardVersionId: number) {
  return db.select().from(schema.storyboards)
    .where(and(
      eq(schema.storyboards.episodeId, episodeId),
      eq(schema.storyboards.storyboardVersionId, storyboardVersionId),
      isNull(schema.storyboards.deletedAt),
    ))
    .orderBy(schema.storyboards.storyboardNumber)
    .all()
}

function listSegmentStoryboards(segmentIds: number[]) {
  if (!segmentIds.length) return []
  return db.select().from(schema.segmentStoryboards)
    .where(inArray(schema.segmentStoryboards.segmentId, segmentIds))
    .orderBy(schema.segmentStoryboards.segmentId, schema.segmentStoryboards.position)
    .all()
}

function listCurrentSegments(episodeId: number, storyboardVersionId: number) {
  markStaleSegmentsOutdatedForStoryboardVersion({ episodeId, storyboardVersionId })
  return attachStoryboards(listActiveSegmentRows(episodeId, storyboardVersionId))
}

function listActiveSegmentRows(episodeId: number, storyboardVersionId: number) {
  return db.select().from(schema.segments)
    .where(and(
      eq(schema.segments.episodeId, episodeId),
      eq(schema.segments.storyboardVersionId, storyboardVersionId),
      isNull(schema.segments.deletedAt),
    ))
    .orderBy(schema.segments.segmentNumber)
    .all()
    .filter(item => item.status !== 'outdated')
}

function validArrangementStatus(value: unknown): SegmentArrangementStatus | null {
  return ['processing', 'completed', 'failed'].includes(String(value || ''))
    ? String(value) as SegmentArrangementStatus
    : null
}

function segmentHasStoryContext(segment: SegmentRow) {
  return !!String(segment.storyContext || '').trim()
}

function markArrangementProcessing(storyboardVersionId: number) {
  const ts = now()
  db.update(schema.storyboardVersions)
    .set({
      arrangementStatus: 'processing',
      arrangementError: null,
      arrangementStartedAt: ts,
      updatedAt: ts,
    })
    .where(eq(schema.storyboardVersions.id, storyboardVersionId))
    .run()
}

function markArrangementCompleted(storyboardVersionId: number) {
  const ts = now()
  db.update(schema.storyboardVersions)
    .set({
      arrangementStatus: 'completed',
      arrangementError: null,
      updatedAt: ts,
    })
    .where(eq(schema.storyboardVersions.id, storyboardVersionId))
    .run()
}

function markArrangementFailed(storyboardVersionId: number, message: unknown) {
  const ts = now()
  const error = String(message || '片段分组失败').trim().slice(0, 500) || '片段分组失败'
  db.update(schema.storyboardVersions)
    .set({
      arrangementStatus: 'failed',
      arrangementError: error,
      updatedAt: ts,
    })
    .where(eq(schema.storyboardVersions.id, storyboardVersionId))
    .run()
}

function buildArrangementStatusPayload(
  episodeId: number,
  version: StoryboardVersionRow,
  rows?: SegmentRow[],
) {
  markStaleSegmentsOutdatedForStoryboardVersion({ episodeId, storyboardVersionId: version.id })
  rows = rows || listActiveSegmentRows(episodeId, version.id)
  const segmentCount = rows.length
  const storyContextCount = rows.filter(segmentHasStoryContext).length
  let status = validArrangementStatus(version.arrangementStatus)
  let error = String(version.arrangementError || '').trim() || null
  let stale = false

  if (status === 'processing') {
    const startedAtMs = Date.parse(String(version.arrangementStartedAt || ''))
    if (!startedAtMs || Date.now() - startedAtMs > ARRANGEMENT_PROCESSING_TTL_MS) {
      stale = true
      status = 'failed'
      error = ARRANGEMENT_TIMEOUT_ERROR
      markArrangementFailed(version.id, ARRANGEMENT_TIMEOUT_ERROR)
    }
  }

  if (status !== 'processing' && segmentCount > 0) {
    status = 'completed'
    error = null
  }

  return {
    status,
    error,
    stale,
    started_at: version.arrangementStartedAt || null,
    segment_count: segmentCount,
    story_context_count: storyContextCount,
    missing_story_context_count: Math.max(0, segmentCount - storyContextCount),
  }
}

function attachStoryboards(rows: SegmentRow[]) {
  const ids = rows.map(item => item.id)
  const links = listSegmentStoryboards(ids)
  const storyboardIds = [...new Set(links.map(item => item.storyboardId))]
  const storyboards = storyboardIds.length
    ? db.select().from(schema.storyboards).where(inArray(schema.storyboards.id, storyboardIds)).all()
    : []
  const characterLinks = storyboardIds.length
    ? db.select().from(schema.storyboardCharacters)
      .where(inArray(schema.storyboardCharacters.storyboardId, storyboardIds)).all()
    : []
  const propLinks = storyboardIds.length
    ? db.select().from(schema.storyboardProps)
      .where(inArray(schema.storyboardProps.storyboardId, storyboardIds)).all()
    : []
  const storyboardById = new Map(storyboards.map(item => [item.id, item]))
  const characterIdsByStoryboard = new Map<number, number[]>()
  const propIdsByStoryboard = new Map<number, number[]>()
  for (const link of characterLinks) {
    const current = characterIdsByStoryboard.get(link.storyboardId) || []
    current.push(link.characterId)
    characterIdsByStoryboard.set(link.storyboardId, current)
  }
  for (const link of propLinks) {
    const current = propIdsByStoryboard.get(link.storyboardId) || []
    current.push(link.propId)
    propIdsByStoryboard.set(link.storyboardId, current)
  }
  const linksBySegment = new Map<number, typeof links>()
  for (const link of links) {
    const current = linksBySegment.get(link.segmentId) || []
    current.push(link)
    linksBySegment.set(link.segmentId, current)
  }
  return rows.map(row => ({
    ...toSnakeCase(row),
    storyboards: (linksBySegment.get(row.id) || [])
      .sort((a, b) => a.position - b.position)
      .map(link => storyboardById.get(link.storyboardId))
      .filter((item): item is StoryboardRow => !!item)
      .map(item => ({
        ...toSnakeCase(item),
        character_ids: characterIdsByStoryboard.get(item.id) || [],
        prop_ids: propIdsByStoryboard.get(item.id) || [],
      })),
  }))
}

function serializeStoryboards(items: StoryboardRow[]) {
  const ids = items.map(item => item.id)
  const characterLinks = ids.length
    ? db.select().from(schema.storyboardCharacters)
      .where(inArray(schema.storyboardCharacters.storyboardId, ids)).all()
    : []
  const propLinks = ids.length
    ? db.select().from(schema.storyboardProps)
      .where(inArray(schema.storyboardProps.storyboardId, ids)).all()
    : []
  const characterIdsByStoryboard = new Map<number, number[]>()
  const propIdsByStoryboard = new Map<number, number[]>()
  for (const link of characterLinks) {
    const current = characterIdsByStoryboard.get(link.storyboardId) || []
    current.push(link.characterId)
    characterIdsByStoryboard.set(link.storyboardId, current)
  }
  for (const link of propLinks) {
    const current = propIdsByStoryboard.get(link.storyboardId) || []
    current.push(link.propId)
    propIdsByStoryboard.set(link.storyboardId, current)
  }
  return items.map(item => ({
    ...toSnakeCase(item),
    character_ids: characterIdsByStoryboard.get(item.id) || [],
    prop_ids: propIdsByStoryboard.get(item.id) || [],
  }))
}

function buildDraftSegments(episodeId: number, storyboardVersionId: number) {
  const storyboards = listStoryboards(episodeId, storyboardVersionId)
  if (!storyboards.length) return []
  return createGroups(storyboards).map((items, index) => {
    const duration = items.reduce((sum, item) => sum + normalizeDuration(item.duration, 5), 0)
    return {
      id: -(index + 1),
      draft: true,
      episode_id: episodeId,
      storyboard_version_id: storyboardVersionId,
      segment_number: index + 1,
      title: buildSegmentTitle(items, index),
      description: buildSegmentDescription(items),
      story_context: '',
      duration,
      video_prompt: '',
      storyboard_layout: chooseSegmentStoryboardLayout(items, duration),
      status: 'preview',
      storyboards: serializeStoryboards(items),
    }
  })
}

function createGroups(storyboards: StoryboardRow[]) {
  const groups: StoryboardRow[][] = []
  let current: StoryboardRow[] = []
  let currentDuration = 0
  for (const storyboard of storyboards) {
    const duration = normalizeDuration(storyboard.duration, 5)
    if (duration > MAX_SHOT_SECONDS) {
      throw new Error(`${storyboardLabel(storyboard)} 时长 ${duration}s，超过 15s，必须先重拆镜头`)
    }
    if (current.length && currentDuration + duration > MAX_SEGMENT_SECONDS) {
      groups.push(current)
      current = []
      currentDuration = 0
    }
    current.push(storyboard)
    currentDuration += duration
  }
  if (current.length) groups.push(current)

  const tail = groups[groups.length - 1]
  const prev = groups[groups.length - 2]
  const tailDuration = (tail || []).reduce((sum, item) => sum + normalizeDuration(item.duration, 5), 0)
  if (prev && tail && tailDuration < MIN_SEGMENT_SECONDS) {
    const prevDuration = prev.reduce((sum, item) => sum + normalizeDuration(item.duration, 5), 0)
    if (prevDuration + tailDuration <= MAX_SEGMENT_SECONDS) {
      prev.push(...tail)
      groups.pop()
    } else if (prev.length > 1) {
      const moved = prev[prev.length - 1]
      const movedDuration = normalizeDuration(moved.duration, 5)
      if (prevDuration - movedDuration >= MIN_SEGMENT_SECONDS && tailDuration + movedDuration <= MAX_SEGMENT_SECONDS) {
        prev.pop()
        tail.unshift(moved)
      }
    }
  }
  return groups
}

function markExistingSegmentsOutdated(episodeId: number, storyboardVersionId: number) {
  markEpisodeStoryboardVersionSegmentsOutdated({ episodeId, storyboardVersionId })
}

function markSegmentsOutdated(segmentIds: number[]) {
  if (!segmentIds.length) return
  const ts = now()
  for (const segmentId of segmentIds) {
    db.update(schema.segments)
      .set({ status: 'outdated', deletedAt: ts, updatedAt: ts })
      .where(eq(schema.segments.id, segmentId))
      .run()
  }
}

function segmentDuration(items: StoryboardRow[]) {
  return items.reduce((sum, item) => sum + normalizeDuration(item.duration, 5), 0)
}

function durationWarnings(groups: StoryboardRow[][]) {
  const warnings: string[] = []
  groups.forEach((items, index) => {
    const duration = segmentDuration(items)
    if (duration > MAX_SEGMENT_SECONDS) {
      throw new Error(`片段 #${String(index + 1).padStart(2, '0')} 为 ${duration}s，超过 15s，不能保存`)
    }
    if (duration < MIN_SEGMENT_SECONDS) {
      warnings.push(`片段 #${String(index + 1).padStart(2, '0')} 只有 ${duration}s，低于建议的 10s，请确认这是你想要的短片段`)
    }
  })
  return warnings
}

function findSegmentWithItems(segmentId: number) {
  const [segment] = db.select().from(schema.segments)
    .where(eq(schema.segments.id, segmentId)).all()
  if (!segment || segment.deletedAt || segment.status === 'outdated') {
    throw new Error('Segment not found')
  }
  requireActiveEpisode(segment.episodeId)
  requireLockedEpisodeStoryboardVersion(segment.episodeId, segment.storyboardVersionId || 0)
  assertSegmentArrangementCurrent({
    episodeId: segment.episodeId,
    storyboardVersionId: segment.storyboardVersionId || 0,
    segmentId: segment.id,
  })
  const links = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, segment.id))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  const storyboardIds = links.map(item => item.storyboardId)
  const rows = storyboardIds.length
    ? db.select().from(schema.storyboards).where(inArray(schema.storyboards.id, storyboardIds)).all()
    : []
  const byId = new Map(rows.map(item => [item.id, item]))
  const storyboards = links
    .map(link => byId.get(link.storyboardId))
    .filter((item): item is StoryboardRow => !!item && !item.deletedAt)
  if (!storyboards.length) throw new Error('片段里没有可用镜头')
  return { segment, storyboards }
}

function insertSegmentFromItems(options: {
  episodeId: number
  storyboardVersionId: number
  segmentNumber: number
  items: StoryboardRow[]
  title?: string | null
  description?: string | null
}) {
  const ts = now()
  const duration = segmentDuration(options.items)
  const result = db.insert(schema.segments).values({
    episodeId: options.episodeId,
    storyboardVersionId: options.storyboardVersionId,
    segmentNumber: options.segmentNumber,
    title: String(options.title || '').trim() || buildSegmentTitle(options.items, options.segmentNumber - 1),
    description: String(options.description || '').trim() || buildSegmentDescription(options.items),
    storyContext: null,
    duration,
    videoPrompt: '',
    storyboardLayout: chooseSegmentStoryboardLayout(options.items, duration),
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const segmentId = Number(result.lastInsertRowid)
  options.items.forEach((storyboard, position) => {
    db.insert(schema.segmentStoryboards).values({
      segmentId,
      storyboardId: storyboard.id,
      position: position + 1,
      createdAt: ts,
    }).run()
  })
  return segmentId
}

function sameStoryboardIds(a: StoryboardRow[], b: StoryboardRow[]) {
  if (a.length !== b.length) return false
  return a.every((item, index) => Number(item.id) === Number(b[index]?.id))
}

function parseRearrangeGroups(rawGroups: unknown) {
  if (!Array.isArray(rawGroups) || !rawGroups.length) {
    throw new Error('请提交片段分组')
  }
  return rawGroups.map((group, index) => {
    const rawIds: unknown[] = Array.isArray(group)
      ? group
      : Array.isArray((group as any)?.storyboard_ids)
        ? (group as any).storyboard_ids
        : Array.isArray((group as any)?.storyboardIds)
          ? (group as any).storyboardIds
          : []
    const ids = rawIds.map((item: unknown) => Number(item)).filter((item: number) => Number.isInteger(item) && item > 0)
    if (!ids.length) {
      throw new Error(`片段 #${String(index + 1).padStart(2, '0')} 不能为空`)
    }
    return ids
  })
}

function validateRearrangeGroups(groups: number[][], storyboards: StoryboardRow[]) {
  const expectedIds = storyboards.map(item => Number(item.id))
  const flatIds = groups.flat()
  if (flatIds.length !== expectedIds.length) {
    throw new Error('片段分组必须覆盖当前分镜版本的全部镜头，不能遗漏或新增')
  }
  const seen = new Set<number>()
  for (const id of flatIds) {
    if (seen.has(id)) throw new Error(`镜头 #${id} 在片段分组中重复出现`)
    seen.add(id)
  }
  for (let index = 0; index < expectedIds.length; index += 1) {
    if (flatIds[index] !== expectedIds[index]) {
      throw new Error('片段分组不能改变分镜顺序，请回到分镜页调整镜头顺序')
    }
  }
  const byId = new Map(storyboards.map(item => [Number(item.id), item]))
  return groups.map(ids => ids.map(id => byId.get(id)).filter((item): item is StoryboardRow => !!item))
}

function renumberSegments(episodeId: number, storyboardVersionId: number) {
  const rows = listActiveSegmentRows(episodeId, storyboardVersionId)
    .map(row => {
      const [firstLink] = db.select().from(schema.segmentStoryboards)
        .where(eq(schema.segmentStoryboards.segmentId, row.id))
        .orderBy(schema.segmentStoryboards.position)
        .all()
      const [firstStoryboard] = firstLink
        ? db.select().from(schema.storyboards).where(eq(schema.storyboards.id, firstLink.storyboardId)).all()
        : []
      return {
        row,
        firstShotNumber: Number(firstStoryboard?.storyboardNumber || row.segmentNumber || 0),
      }
    })
    .sort((a, b) => a.firstShotNumber - b.firstShotNumber || a.row.id - b.row.id)
    .map(item => item.row)
  rows.forEach((row, index) => {
    const nextNumber = index + 1
    if (row.segmentNumber === nextNumber) return
    db.update(schema.segments)
      .set({ segmentNumber: nextNumber, updatedAt: now() })
      .where(eq(schema.segments.id, row.id))
      .run()
  })
}

function insertGroups(episodeId: number, storyboardVersionId: number, groups: StoryboardRow[][]) {
  const ts = now()
  const createdRows: SegmentRow[] = []
  for (const [index, items] of groups.entries()) {
    const duration = items.reduce((sum, item) => sum + normalizeDuration(item.duration, 5), 0)
    const result = db.insert(schema.segments).values({
      episodeId,
      storyboardVersionId,
      segmentNumber: index + 1,
      title: buildSegmentTitle(items, index),
      description: buildSegmentDescription(items),
      storyContext: null,
      duration,
      videoPrompt: '',
      storyboardLayout: chooseSegmentStoryboardLayout(items, duration),
      status: 'pending',
      createdAt: ts,
      updatedAt: ts,
    }).run()
    const segmentId = Number(result.lastInsertRowid)
    items.forEach((storyboard, position) => {
      db.insert(schema.segmentStoryboards).values({
        segmentId,
        storyboardId: storyboard.id,
        position: position + 1,
        createdAt: ts,
      }).run()
    })
    const [row] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
    createdRows.push(row)
  }
  return attachStoryboards(createdRows)
}

function resolveVersionForRead(episodeId: number, rawStoryboardVersionId?: unknown) {
  const versionId = rawStoryboardVersionId != null && rawStoryboardVersionId !== ''
    ? Number(rawStoryboardVersionId)
    : undefined
  const version = resolveEpisodeStoryboardVersion(episodeId, versionId)
  if (!version) throw new Error('请先完成当前分镜版本')
  return version
}

function resolveLockedVersionForWrite(episodeId: number, rawStoryboardVersionId?: unknown) {
  const versionId = rawStoryboardVersionId != null && rawStoryboardVersionId !== ''
    ? Number(rawStoryboardVersionId)
    : undefined
  return requireLockedEpisodeStoryboardVersion(episodeId, versionId)
}

app.get('/', async (c) => {
  try {
    const episodeId = Number(c.req.query('episode_id') || 0)
    if (!episodeId) return badRequest(c, 'episode_id is required')
    requireActiveEpisode(episodeId)
    const version = resolveVersionForRead(episodeId, c.req.query('storyboard_version_id'))
    return success(c, listCurrentSegments(episodeId, version.id))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.get('/preview', async (c) => {
  try {
    const episodeId = Number(c.req.query('episode_id') || 0)
    if (!episodeId) return badRequest(c, 'episode_id is required')
    requireActiveEpisode(episodeId)
    const version = resolveVersionForRead(episodeId, c.req.query('storyboard_version_id'))
    return success(c, buildDraftSegments(episodeId, version.id))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.get('/arrangement-status', async (c) => {
  try {
    const episodeId = Number(c.req.query('episode_id') || 0)
    if (!episodeId) return badRequest(c, 'episode_id is required')
    requireActiveEpisode(episodeId)
    const version = resolveVersionForRead(episodeId, c.req.query('storyboard_version_id'))
    return success(c, buildArrangementStatusPayload(episodeId, version))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.post('/auto-arrange', async (c) => {
  let arrangementVersionId = 0
  let arrangementStarted = false
  try {
    const body = await c.req.json().catch(() => ({}))
    const episodeId = Number(body.episode_id || body.episodeId || 0)
    if (!episodeId) return badRequest(c, 'episode_id is required')
    requireActiveEpisode(episodeId)
    const version = resolveLockedVersionForWrite(episodeId, body.storyboard_version_id ?? body.storyboardVersionId)
    arrangementVersionId = version.id
    const existing = listCurrentSegments(episodeId, version.id) as any[]
    if (existing.length && body.force !== true) {
      markArrangementCompleted(version.id)
      return success(c, existing)
    }
    const storyboards = listStoryboards(episodeId, version.id)
    if (!storyboards.length) return badRequest(c, '请先完成镜头拆解')
    arrangementStarted = true
    markArrangementProcessing(version.id)
    markExistingSegmentsOutdated(episodeId, version.id)
    insertGroups(episodeId, version.id, createGroups(storyboards))
    const rows = listCurrentSegments(episodeId, version.id)
    markArrangementCompleted(version.id)
    return created(c, rows)
  } catch (err: any) {
    if (arrangementStarted && arrangementVersionId) {
      markArrangementFailed(arrangementVersionId, err.message)
    }
    return badRequest(c, err.message)
  }
})

app.patch('/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const [current] = db.select().from(schema.segments).where(eq(schema.segments.id, id)).all()
    if (!current || current.deletedAt) return badRequest(c, 'Segment not found')
    requireActiveEpisode(current.episodeId)
    requireLockedEpisodeStoryboardVersion(current.episodeId, current.storyboardVersionId)
	    const updates: Record<string, any> = { updatedAt: now() }
	    if (body.title !== undefined) updates.title = String(body.title || '').trim()
	    if (body.description !== undefined) updates.description = String(body.description || '').trim()
	    if (body.story_context !== undefined || body.storyContext !== undefined) updates.storyContext = String(body.story_context ?? body.storyContext ?? '').trim()
	    if (body.duration !== undefined) {
	      const nextDuration = normalizeDuration(body.duration, current.duration || MIN_SEGMENT_SECONDS)
	      if (nextDuration > MAX_SEGMENT_SECONDS) return badRequest(c, `片段时长不能超过 ${MAX_SEGMENT_SECONDS}s`)
	      updates.duration = nextDuration
	    }
	    if (body.video_prompt !== undefined || body.videoPrompt !== undefined) {
	      updates.videoPrompt = normalizeReferencesForTarget(
	        String(body.video_prompt ?? body.videoPrompt ?? ''),
	        { type: 'segment', segmentId: id },
	      )
	    }
	    if (body.storyboard_prompt !== undefined || body.storyboardPrompt !== undefined) {
	      updates.storyboardPrompt = normalizeReferencesForTarget(
	        String(body.storyboard_prompt ?? body.storyboardPrompt ?? ''),
	        { type: 'segment', segmentId: id },
	      )
	    }
	    const storyContextProvided = body.story_context !== undefined || body.storyContext !== undefined
	    const contextInputsChanged = body.title !== undefined || body.description !== undefined || body.duration !== undefined
	    const preserveVideoPromptOutputs = body.preserve_video_outputs === true || body.preserveVideoOutputs === true
	    const changedFields = Object.keys(body).filter(field => field !== 'preserve_video_outputs' && field !== 'preserveVideoOutputs')
	    const generationInputChanged = changedFields.some((field) => {
	      if (field === 'video_prompt' || field === 'videoPrompt') return !preserveVideoPromptOutputs
	      return field === 'description'
	        || field === 'storyboard_prompt'
	        || field === 'storyboardPrompt'
	        || field === 'story_context'
	        || field === 'storyContext'
	        || field === 'duration'
	    })
	    if (!storyContextProvided && contextInputsChanged) {
	      updates.storyContext = null
	    }
	    if (((storyContextProvided || contextInputsChanged) && body.video_prompt === undefined && body.videoPrompt === undefined)) {
	      updates.videoPrompt = ''
	    }
	    if (generationInputChanged) {
	      updates.videoUrl = null
	      updates.selectedVideoGenId = null
	      updates.status = 'pending'
	    }
	    db.update(schema.segments).set(updates).where(eq(schema.segments.id, id)).run()
    const [row] = db.select().from(schema.segments).where(eq(schema.segments.id, id)).all()
    return success(c, attachStoryboards([row])[0])
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.post('/:id/story-context', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const textConfigId = Number(body.text_config_id ?? body.textConfigId ?? 0) || undefined
    const row = await ensureSegmentStoryContext(id, { force: body.force === true, textConfigId })
    return success(c, attachStoryboards([row])[0])
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

app.post('/:id/split', async (c) => {
  let arrangementVersionId = 0
  let arrangementStarted = false
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const splitStoryboardId = Number(body.storyboard_id || body.storyboardId || 0)
    const { segment, storyboards } = findSegmentWithItems(id)
    arrangementVersionId = segment.storyboardVersionId || 0
    const splitIndex = splitStoryboardId
      ? storyboards.findIndex(item => Number(item.id) === splitStoryboardId)
      : Number(body.position || 0)
    if (!Number.isInteger(splitIndex) || splitIndex <= 0 || splitIndex >= storyboards.length) {
      return badRequest(c, '请选择片段中间的镜头作为新片段起点')
    }
    arrangementStarted = true
    markArrangementProcessing(arrangementVersionId)
    const left = storyboards.slice(0, splitIndex)
    const right = storyboards.slice(splitIndex)
    const warnings = durationWarnings([left, right])
    markSegmentsOutdated([segment.id])
    insertSegmentFromItems({
      episodeId: segment.episodeId,
      storyboardVersionId: segment.storyboardVersionId || 0,
      segmentNumber: segment.segmentNumber,
      items: left,
      title: segment.title,
    })
    insertSegmentFromItems({
      episodeId: segment.episodeId,
      storyboardVersionId: segment.storyboardVersionId || 0,
      segmentNumber: segment.segmentNumber + 1,
      items: right,
    })
    renumberSegments(segment.episodeId, segment.storyboardVersionId || 0)
    const nextSegments = listCurrentSegments(segment.episodeId, segment.storyboardVersionId || 0)
    markArrangementCompleted(arrangementVersionId)
    return success(c, {
      segments: nextSegments,
      warnings,
    })
  } catch (err: any) {
    if (arrangementStarted && arrangementVersionId) {
      markArrangementFailed(arrangementVersionId, err.message)
    }
    return badRequest(c, err.message)
  }
})

app.post('/:id/merge', async (c) => {
  let arrangementVersionId = 0
  let arrangementStarted = false
  try {
    const id = Number(c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const direction = String(body.direction || '').trim()
    if (!['previous', 'next'].includes(direction)) {
      return badRequest(c, 'direction must be previous or next')
    }
    const { segment, storyboards } = findSegmentWithItems(id)
    arrangementVersionId = segment.storyboardVersionId || 0
    const rows = listActiveSegmentRows(segment.episodeId, segment.storyboardVersionId || 0)
    const currentIndex = rows.findIndex(item => item.id === segment.id)
    const neighbor = direction === 'previous' ? rows[currentIndex - 1] : rows[currentIndex + 1]
    if (!neighbor) return badRequest(c, direction === 'previous' ? '前面没有可并入的片段' : '后面没有可并入的片段')
    const neighborData = findSegmentWithItems(neighbor.id)
    const mergedItems = direction === 'previous'
      ? [...neighborData.storyboards, ...storyboards]
      : [...storyboards, ...neighborData.storyboards]
    const warnings = durationWarnings([mergedItems])
    arrangementStarted = true
    markArrangementProcessing(arrangementVersionId)
    const mergedNumber = Math.min(segment.segmentNumber, neighbor.segmentNumber)
    const mergedTitle = direction === 'previous' ? neighbor.title : segment.title
    markSegmentsOutdated([segment.id, neighbor.id])
    insertSegmentFromItems({
      episodeId: segment.episodeId,
      storyboardVersionId: segment.storyboardVersionId || 0,
      segmentNumber: mergedNumber,
      items: mergedItems,
      title: mergedTitle,
    })
    renumberSegments(segment.episodeId, segment.storyboardVersionId || 0)
    const nextSegments = listCurrentSegments(segment.episodeId, segment.storyboardVersionId || 0)
    markArrangementCompleted(arrangementVersionId)
    return success(c, {
      segments: nextSegments,
      warnings,
    })
  } catch (err: any) {
    if (arrangementStarted && arrangementVersionId) {
      markArrangementFailed(arrangementVersionId, err.message)
    }
    return badRequest(c, err.message)
  }
})

app.post('/rearrange', async (c) => {
  let arrangementVersionId = 0
  let arrangementStarted = false
  try {
    const body = await c.req.json().catch(() => ({}))
    const episodeId = Number(body.episode_id || body.episodeId || 0)
    if (!episodeId) return badRequest(c, 'episode_id is required')
    requireActiveEpisode(episodeId)
    const version = resolveLockedVersionForWrite(episodeId, body.storyboard_version_id || body.storyboardVersionId)
    arrangementVersionId = version.id
    const storyboards = listStoryboards(episodeId, version.id)
    if (!storyboards.length) throw new Error('当前分镜版本没有可编排的镜头')
    const groups = validateRearrangeGroups(parseRearrangeGroups(body.groups), storyboards)
    const warnings = durationWarnings(groups)
    const activeSegments = listActiveSegmentRows(episodeId, version.id)
    const currentByGroup = new Map<string, { segment: SegmentRow; storyboards: StoryboardRow[] }>()
    for (const row of activeSegments) {
      const data = findSegmentWithItems(row.id)
      currentByGroup.set(data.storyboards.map(item => Number(item.id)).join(','), data)
    }

    const outdatedIds: number[] = []
    arrangementStarted = true
    markArrangementProcessing(arrangementVersionId)
    groups.forEach((items, index) => {
      const key = items.map(item => Number(item.id)).join(',')
      const existing = currentByGroup.get(key)
      if (existing && sameStoryboardIds(existing.storyboards, items)) {
        if (existing.segment.segmentNumber !== index + 1) {
          db.update(schema.segments)
            .set({ segmentNumber: index + 1, updatedAt: now() })
            .where(eq(schema.segments.id, existing.segment.id))
            .run()
        }
        return
      }
      const oldSegment = activeSegments[index]
      if (oldSegment) outdatedIds.push(oldSegment.id)
      insertSegmentFromItems({
        episodeId,
        storyboardVersionId: version.id,
        segmentNumber: index + 1,
        items,
      })
    })
    markSegmentsOutdated([...new Set(outdatedIds)])
    renumberSegments(episodeId, version.id)
    const nextSegments = listCurrentSegments(episodeId, version.id)
    markArrangementCompleted(arrangementVersionId)
    return success(c, {
      segments: nextSegments,
      warnings,
    })
  } catch (err: any) {
    if (arrangementStarted && arrangementVersionId) {
      markArrangementFailed(arrangementVersionId, err.message)
    }
    return badRequest(c, err.message)
  }
})

export default app
