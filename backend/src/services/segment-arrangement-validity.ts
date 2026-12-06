import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'

type SegmentRow = typeof schema.segments.$inferSelect
type StoryboardRow = typeof schema.storyboards.$inferSelect
type SegmentStoryboardRow = typeof schema.segmentStoryboards.$inferSelect
type DbExecutor = any

export const STALE_SEGMENT_ARRANGEMENT_MESSAGE = '片段分组已过期，请刷新片段数据后重试'

function activeSegmentRows(executor: DbExecutor, episodeId: number, storyboardVersionId: number): SegmentRow[] {
  if (!episodeId || !storyboardVersionId) return []
  const rows = executor.select().from(schema.segments)
    .where(and(
      eq(schema.segments.episodeId, episodeId),
      eq(schema.segments.storyboardVersionId, storyboardVersionId),
      isNull(schema.segments.deletedAt),
    ))
    .all() as SegmentRow[]
  return rows.filter((item: SegmentRow) => item.status !== 'outdated')
}

function listSegmentStoryboards(executor: DbExecutor, segmentIds: number[]): SegmentStoryboardRow[] {
  if (!segmentIds.length) return []
  return executor.select().from(schema.segmentStoryboards)
    .where(inArray(schema.segmentStoryboards.segmentId, segmentIds))
    .all() as SegmentStoryboardRow[]
}

function listStoryboards(executor: DbExecutor, storyboardIds: number[]): StoryboardRow[] {
  if (!storyboardIds.length) return []
  return executor.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.id, storyboardIds))
    .all() as StoryboardRow[]
}

function markSegmentsOutdated(executor: DbExecutor, segmentIds: number[]) {
  const ids = [...new Set(segmentIds.map(Number).filter(id => Number.isInteger(id) && id > 0))]
  if (!ids.length) return []
  const ts = now()
  for (const id of ids) {
    executor.update(schema.segments)
      .set({ status: 'outdated', deletedAt: ts, updatedAt: ts })
      .where(eq(schema.segments.id, id))
      .run()
  }
  return ids
}

export function markEpisodeStoryboardVersionSegmentsOutdated(options: {
  executor?: DbExecutor
  episodeId: number
  storyboardVersionId: number
}) {
  const executor = options.executor || db
  const rows = activeSegmentRows(executor, options.episodeId, options.storyboardVersionId)
  return markSegmentsOutdated(executor, rows.map(row => row.id))
}

export function findStaleSegmentIdsForStoryboardVersion(options: {
  executor?: DbExecutor
  episodeId: number
  storyboardVersionId: number
}) {
  const executor = options.executor || db
  const rows = activeSegmentRows(executor, options.episodeId, options.storyboardVersionId)
  if (!rows.length) return []

  const segmentIds = rows.map(row => row.id)
  const links = listSegmentStoryboards(executor, segmentIds)
  const linksBySegment = new Map<number, SegmentStoryboardRow[]>()
  for (const link of links) {
    const current = linksBySegment.get(link.segmentId) || []
    current.push(link)
    linksBySegment.set(link.segmentId, current)
  }

  const storyboardIds = [...new Set(links.map(link => link.storyboardId))]
  const storyboards = listStoryboards(executor, storyboardIds)
  const storyboardById = new Map<number, StoryboardRow>(storyboards.map(item => [item.id, item]))

  return rows
    .filter((segment) => {
      const segmentLinks = linksBySegment.get(segment.id) || []
      if (!segmentLinks.length) return true
      return segmentLinks.some((link) => {
        const storyboard = storyboardById.get(link.storyboardId)
        return !storyboard
          || !!storyboard.deletedAt
          || Number(storyboard.episodeId) !== Number(options.episodeId)
          || Number(storyboard.storyboardVersionId || 0) !== Number(options.storyboardVersionId)
      })
    })
    .map(segment => segment.id)
}

export function markStaleSegmentsOutdatedForStoryboardVersion(options: {
  executor?: DbExecutor
  episodeId: number
  storyboardVersionId: number
}) {
  const executor = options.executor || db
  const staleIds = findStaleSegmentIdsForStoryboardVersion({
    executor,
    episodeId: options.episodeId,
    storyboardVersionId: options.storyboardVersionId,
  })
  return markSegmentsOutdated(executor, staleIds)
}

export function assertSegmentArrangementCurrent(options: {
  executor?: DbExecutor
  episodeId: number
  storyboardVersionId: number
  segmentId: number
}) {
  const staleIds = markStaleSegmentsOutdatedForStoryboardVersion({
    executor: options.executor,
    episodeId: options.episodeId,
    storyboardVersionId: options.storyboardVersionId,
  })
  if (staleIds.includes(options.segmentId)) {
    throw new Error(STALE_SEGMENT_ARRANGEMENT_MESSAGE)
  }
}
