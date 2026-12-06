import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import {
  markEpisodeStoryboardVersionSegmentsOutdated,
  markStaleSegmentsOutdatedForStoryboardVersion,
} from './segment-arrangement-validity.js'
import { ensureSegmentStoryContext } from './segment-context-refresh.js'

type SegmentRow = typeof schema.segments.$inferSelect
type StoryboardRow = typeof schema.storyboards.$inferSelect

const MIN_SEGMENT_SECONDS = 10
const MAX_SEGMENT_SECONDS = 15
const MAX_SHOT_SECONDS = 15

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

export function listActivePipelineSegments(episodeId: number, storyboardVersionId: number) {
  markStaleSegmentsOutdatedForStoryboardVersion({ episodeId, storyboardVersionId })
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

function insertGroups(episodeId: number, storyboardVersionId: number, groups: StoryboardRow[][]) {
  const ts = now()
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
  }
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

export function hasPipelineSegmentPrep(episodeId: number, storyboardVersionId: number) {
  const rows = listActivePipelineSegments(episodeId, storyboardVersionId)
  return rows.length > 0 && rows.every(row => String(row.storyContext || '').trim())
}

export async function preparePipelineSegments(options: {
  episodeId: number
  storyboardVersionId: number
  textConfigId?: number | null
}) {
  const { episodeId, storyboardVersionId } = options
  let created = 0
  let storyContextGenerated = 0

  try {
    let rows: SegmentRow[] = listActivePipelineSegments(episodeId, storyboardVersionId)
    if (!rows.length) {
      const storyboards = listStoryboards(episodeId, storyboardVersionId)
      if (!storyboards.length) throw new Error('请先完成镜头拆解')
      markArrangementProcessing(storyboardVersionId)
      markEpisodeStoryboardVersionSegmentsOutdated({ episodeId, storyboardVersionId })
      insertGroups(episodeId, storyboardVersionId, createGroups(storyboards))
      rows = listActivePipelineSegments(episodeId, storyboardVersionId)
      created = rows.length
    }

    for (const segment of rows) {
      if (String(segment.storyContext || '').trim()) continue
      await ensureSegmentStoryContext(segment.id, { textConfigId: options.textConfigId })
      storyContextGenerated += 1
    }

    markArrangementCompleted(storyboardVersionId)
    return {
      storyboardVersionId,
      segmentCount: listActivePipelineSegments(episodeId, storyboardVersionId).length,
      created,
      storyContextGenerated,
    }
  } catch (error: any) {
    markArrangementFailed(storyboardVersionId, error?.message || error)
    throw error
  }
}
