import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { requireActiveEpisode } from './production-guards.js'
import { requireLockedEpisodeStoryboardVersion } from './storyboard-versions.js'
import { assertSegmentArrangementCurrent } from './segment-arrangement-validity.js'
import {
  generateSegmentStoryContext,
  type SegmentStoryContextDraft,
  type SegmentStoryContextShot,
} from './segment-story-context.js'

type SegmentRow = typeof schema.segments.$inferSelect
type StoryboardRow = typeof schema.storyboards.$inferSelect

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function normalizeDuration(value: unknown, fallback = 5) {
  const parsed = Math.round(Number(value))
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return parsed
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

function loadSegmentStoryboards(segmentId: number) {
  const links = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, segmentId))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  const storyboardIds = links.map(link => link.storyboardId)
  if (!storyboardIds.length) return []
  const rows = db.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.id, storyboardIds))
    .all()
  const byId = new Map(rows.map(row => [row.id, row]))
  return links
    .map(link => byId.get(link.storyboardId))
    .filter((item): item is StoryboardRow => !!item && !item.deletedAt)
}

function buildSegmentStoryContextShots(items: StoryboardRow[]): SegmentStoryContextShot[] {
  return items.map((item, index) => ({
    storyboardNumber: Number(item.storyboardNumber || index + 1) || (index + 1),
    title: compact(item.title),
    description: compact(item.description),
    action: compact(item.action),
    result: compact(item.result),
    dialogue: compact(item.dialogue),
    atmosphere: compact(item.atmosphere),
    location: compact(item.location),
    time: compact(item.time),
    duration: normalizeDuration(item.duration, 5),
  }))
}

function buildSegmentStoryContextDraft(segment: SegmentRow): SegmentStoryContextDraft {
  const segmentNumber = Number(segment.segmentNumber || 0) || 1
  const storyboards = loadSegmentStoryboards(segment.id)
  if (!storyboards.length) throw new Error('片段里没有可用镜头')
  return {
    id: segment.id,
    segmentNumber,
    title: compact(segment.title) || `片段 #${String(segmentNumber).padStart(2, '0')}`,
    description: compact(segment.description),
    duration: normalizeDuration(segment.duration, 10),
    shots: buildSegmentStoryContextShots(storyboards),
  }
}

function buildOptionalSegmentStoryContextDraft(segment?: SegmentRow | null) {
  if (!segment) return null
  try {
    return buildSegmentStoryContextDraft(segment)
  } catch (error) {
    if (error instanceof Error && error.message === '片段里没有可用镜头') return null
    throw error
  }
}

function loadActiveSegment(segmentId: number) {
  const [segment] = db.select().from(schema.segments)
    .where(eq(schema.segments.id, segmentId))
    .all()
  if (!segment || segment.deletedAt || segment.status === 'outdated') {
    throw new Error('Segment not found')
  }
  return segment
}

export async function ensureSegmentStoryContext(segmentId: number, options: { force?: boolean; textConfigId?: number | null } = {}) {
  const segment = loadActiveSegment(segmentId)
  requireLockedEpisodeStoryboardVersion(segment.episodeId, segment.storyboardVersionId || 0)
  assertSegmentArrangementCurrent({
    episodeId: segment.episodeId,
    storyboardVersionId: segment.storyboardVersionId || 0,
    segmentId: segment.id,
  })
  if (!options.force && compact(segment.storyContext)) return segment

  const episode = requireActiveEpisode(segment.episodeId)
  const script = compact(episode.scriptContent || episode.content)
  if (!script) throw new Error('当前集缺少剧本内容，无法生成片段剧情说明')

  const activeSegments = listActiveSegmentRows(segment.episodeId, segment.storyboardVersionId || 0)
  const currentIndex = activeSegments.findIndex(item => item.id === segment.id)
  if (currentIndex < 0) throw new Error('Segment not found')

  const currentDraft = buildSegmentStoryContextDraft(activeSegments[currentIndex])
  const previousDraft = buildOptionalSegmentStoryContextDraft(activeSegments[currentIndex - 1] || null)
  const nextDraft = buildOptionalSegmentStoryContextDraft(activeSegments[currentIndex + 1] || null)
  const storyContext = await generateSegmentStoryContext({
    script,
    segment: currentDraft,
    previousSegment: previousDraft,
    nextSegment: nextDraft,
    textConfigId: options.textConfigId,
  })

  db.update(schema.segments)
    .set({
      storyContext,
      updatedAt: now(),
    })
    .where(eq(schema.segments.id, segment.id))
    .run()

  return loadActiveSegment(segment.id)
}
