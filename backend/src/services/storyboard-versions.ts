import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { getActiveEpisode, requireActiveDrama } from './production-guards.js'
import { setCanonicalStoryboardAssets } from './canonical-asset-service.js'

type StoryboardVersionRow = typeof schema.storyboardVersions.$inferSelect
type StoryboardRow = typeof schema.storyboards.$inferSelect

function decodeSnapshot(value?: string | null) {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function extractSnapshotStoryboardVersionId(snapshot: any) {
  const parsed = Number(snapshot?.storyboard_version_id || 0)
    || Number(snapshot?.storyboardVersionId || 0)
  return parsed || null
}

function extractRunStoryboardVersionId(run?: typeof schema.episodeStageRuns.$inferSelect | null) {
  if (!run) return null
  return extractSnapshotStoryboardVersionId(decodeSnapshot(run.inputSnapshot))
    || extractSnapshotStoryboardVersionId(decodeSnapshot(run.outputSnapshot))
    || null
}

function normalizeToolName(entry: any) {
  const toolName = entry?.toolName
    || entry?.tool_name
    || entry?.tool?.toolName
    || entry?.tool?.id
    || entry?.toolCall?.toolName
    || entry?.toolCall?.tool_name
    || entry?.name
    || entry?.type
    || null
  if (toolName === 'saveStoryboards') return 'save_storyboards'
  return toolName
}

function normalizeToolResult(entry: any) {
  const result = entry?.result ?? entry?.output ?? entry?.data ?? null
  return typeof result === 'string' ? result : JSON.stringify(result)
}

function collectAgentToolEntries(result: any, key: 'toolCalls' | 'toolResults') {
  const topLevel = Array.isArray(result?.[key]) ? result[key] : []
  const stepLevel = Array.isArray(result?.steps)
    ? result.steps.flatMap((step: any) => Array.isArray(step?.[key]) ? step[key] : [])
    : []
  const targetType = key === 'toolCalls' ? 'tool-call' : 'tool-result'
  const messages = [
    ...(Array.isArray(result?.messages) ? result.messages : []),
    ...(Array.isArray(result?.response?.messages) ? result.response.messages : []),
    ...(Array.isArray(result?.response?.uiMessages) ? result.response.uiMessages : []),
  ]
  const messageLevel = messages.flatMap((message: any) => {
    const parts = [
      message,
      ...(Array.isArray(message?.content) ? message.content : []),
      ...(Array.isArray(message?.parts) ? message.parts : []),
    ]
    return parts.filter((part) => part?.type === targetType)
  })
  return [...topLevel, ...stepLevel, ...messageLevel]
}

function listVersionRowsRaw(episodeId: number) {
  return db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.episodeId, episodeId))
    .orderBy(schema.storyboardVersions.versionNumber)
    .all()
}

function listEpisodeStoryboardsRaw(episodeId: number) {
  return db.select().from(schema.storyboards)
    .where(and(
      eq(schema.storyboards.episodeId, episodeId),
      isNull(schema.storyboards.deletedAt),
    ))
    .orderBy(schema.storyboards.storyboardNumber)
    .all()
}

function listEpisodeMergesRaw(episodeId: number) {
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  if (!episode) return []

  return db.select().from(schema.videoMerges)
    .where(and(
      eq(schema.videoMerges.episodeId, episodeId),
      isNull(schema.videoMerges.deletedAt),
      or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, episode.dramaId))!,
    ))
    .all()
}

function requireActiveEpisodeRow(episodeId: number) {
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  if (!episode || episode.deletedAt) {
    throw new Error('Episode not found')
  }
  requireActiveDrama(episode.dramaId, 'Episode not found')
  return episode
}

function insertStoryboardVersion(
  episodeId: number,
  versionNumber: number,
  options?: {
    sourceVersionId?: number | null
    rebreakInstruction?: string | null
    label?: string | null
  },
) {
  const ts = now()
  const label = options?.label?.trim() || `V${versionNumber}`
  const res = db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber,
    label,
    sourceVersionId: options?.sourceVersionId ?? null,
    rebreakInstruction: options?.rebreakInstruction?.trim() || null,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const id = Number(res.lastInsertRowid)
  const [created] = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.id, id))
    .all()
  return created
}

export function ensureLegacyStoryboardVersion(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return []
  const versions = listVersionRowsRaw(episodeId)
  const storyboards = listEpisodeStoryboardsRaw(episodeId)
  const merges = listEpisodeMergesRaw(episodeId)

  const hasUnversionedStoryboards = storyboards.some(item => !item.storyboardVersionId)
  const hasUnversionedMerges = merges.some(item => !item.storyboardVersionId)
  const needsBackfill = (!versions.length && (storyboards.length || merges.length))
    || hasUnversionedStoryboards
    || hasUnversionedMerges

  if (!needsBackfill) return versions

  let v1 = versions.find(item => item.versionNumber === 1) || versions[0] || null
  if (!v1) v1 = insertStoryboardVersion(episodeId, 1, { label: 'V1' })

  const ts = now()
  for (const storyboard of storyboards.filter(item => !item.storyboardVersionId)) {
    db.update(schema.storyboards)
      .set({ storyboardVersionId: v1.id, updatedAt: ts })
      .where(eq(schema.storyboards.id, storyboard.id))
      .run()
  }

  for (const merge of merges.filter(item => !item.storyboardVersionId)) {
    db.update(schema.videoMerges)
      .set({ storyboardVersionId: v1.id })
      .where(eq(schema.videoMerges.id, merge.id))
      .run()
  }

  return listVersionRowsRaw(episodeId)
}

export function listEpisodeStoryboardVersions(episodeId: number) {
  ensureLegacyStoryboardVersion(episodeId)
  return listVersionRowsRaw(episodeId)
}

export function getEpisodeStoryboardVersion(episodeId: number, storyboardVersionId: number) {
  const version = listEpisodeStoryboardVersions(episodeId)
    .find(item => item.id === storyboardVersionId)
  if (!version) {
    throw new Error(`storyboard_version_id ${storyboardVersionId} 不属于当前集`)
  }
  return version
}

export function getEpisodeStoryboardVersionByNumber(episodeId: number, versionNumber: number) {
  const version = listEpisodeStoryboardVersions(episodeId)
    .find(item => item.versionNumber === versionNumber)
  if (!version) {
    throw new Error(`storyboard version_number ${versionNumber} 不属于当前集`)
  }
  return version
}

export function resolveEpisodeStoryboardVersion(episodeId: number, storyboardVersionId?: number | null) {
  const versions = listEpisodeStoryboardVersions(episodeId)
  if (!versions.length) return null
  if (storyboardVersionId != null) {
    return getEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  }
  return versions[versions.length - 1] || null
}

export function resolveActiveEpisodeStoryboardVersion(episodeId: number) {
  const versions = listEpisodeStoryboardVersions(episodeId)
  if (!versions.length) return null
  return versions[versions.length - 1] || null
}

export function isStoryboardVersionLocked(version?: StoryboardVersionRow | null) {
  return !!version?.lockedAt
}

function requireStoryboardVersionLockState(
  episodeId: number,
  storyboardVersionId: number | null | undefined,
  locked: boolean,
) {
  const version = requireActiveEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  if (locked && !isStoryboardVersionLocked(version)) {
    throw new Error('请先锁定镜头拆解版本，再进入后续生产')
  }
  if (!locked && isStoryboardVersionLocked(version)) {
    throw new Error('当前镜头拆解版本已锁定。如需修改镜头，请先复制为新版本')
  }
  if (locked) {
    assertStoryboardVersionReadyForProduction(episodeId, version.id)
  }
  return version
}

export function getStoryboardVersionProductionBlocker(
  episodeId: number,
  storyboardVersionId?: number | null,
) {
  const versionId = Number(storyboardVersionId || 0)
  if (!versionId) return null
  const runs = db.select().from(schema.episodeStageRuns)
    .where(and(
      eq(schema.episodeStageRuns.episodeId, episodeId),
      eq(schema.episodeStageRuns.stageType, 'storyboard'),
    ))
    .orderBy(desc(schema.episodeStageRuns.updatedAt), desc(schema.episodeStageRuns.id))
    .all()
  const [version] = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.id, versionId))
    .all()
  const versionCreatedAt = Date.parse(String(version?.createdAt || ''))
  const run = runs.find(item => extractRunStoryboardVersionId(item) === versionId)
    || runs.find((item) => {
      if (extractRunStoryboardVersionId(item)) return false
      const runUpdatedAt = Date.parse(String(item.updatedAt || ''))
      return !Number.isFinite(versionCreatedAt)
        || !Number.isFinite(runUpdatedAt)
        || runUpdatedAt >= versionCreatedAt
    })
  if (!run) return null
  if (run.status === 'processing' || run.status === 'verifying') {
    return {
      run,
      message: '分镜拆解仍在处理中，完成后才能锁定或继续下游生产',
    }
  }
  if (run.status === 'failed') {
    return {
      run,
      message: run.errorMessage || '分镜拆解失败，不能继续下游生产，请先重试分镜拆解',
    }
  }
  return null
}

export function assertStoryboardVersionReadyForProduction(
  episodeId: number,
  storyboardVersionId?: number | null,
) {
  const blocker = getStoryboardVersionProductionBlocker(episodeId, storyboardVersionId)
  if (blocker) throw new Error(blocker.message)
}

export function requireLockedEpisodeStoryboardVersion(
  episodeId: number,
  storyboardVersionId?: number | null,
) {
  return requireStoryboardVersionLockState(episodeId, storyboardVersionId, true)
}

export function requireLockedEpisodeStoryboardVersionRecord(
  episodeId: number,
  storyboardVersionId?: number | null,
) {
  requireActiveEpisodeRow(episodeId)
  const version = storyboardVersionId != null
    ? getEpisodeStoryboardVersion(episodeId, storyboardVersionId)
    : resolveEpisodeStoryboardVersion(episodeId)
  if (!version) throw new Error('请先完成当前分镜版本')
  if (!isStoryboardVersionLocked(version)) {
    throw new Error('请先锁定镜头拆解版本，再进入后续生产')
  }
  assertStoryboardVersionReadyForProduction(episodeId, version.id)
  return version
}

export function requireUnlockedEpisodeStoryboardVersion(
  episodeId: number,
  storyboardVersionId?: number | null,
) {
  return requireStoryboardVersionLockState(episodeId, storyboardVersionId, false)
}

export function requireActiveEpisodeStoryboardVersion(
  episodeId: number,
  storyboardVersionId?: number | null,
) {
  requireActiveEpisodeRow(episodeId)
  const targetVersion = storyboardVersionId != null
    ? getEpisodeStoryboardVersion(episodeId, storyboardVersionId)
    : resolveActiveEpisodeStoryboardVersion(episodeId)
  if (!targetVersion) {
    throw new Error('请先完成当前分镜版本')
  }
  const activeVersion = resolveActiveEpisodeStoryboardVersion(episodeId) || targetVersion

  if (activeVersion.id !== targetVersion.id) {
    throw new Error(`历史分镜版本 ${targetVersion.label} 为只读，请切回当前版本 ${activeVersion.label} 后再操作`)
  }

  return targetVersion
}

export function requireStoryboardsInActiveVersion(storyboardIds: number[]) {
  const ids = [...new Set(storyboardIds.map(id => Number(id)).filter(id => Number.isFinite(id) && id > 0))]
  if (!ids.length) throw new Error('storyboard_ids 不能为空')

  let rows = db.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.id, ids))
    .all()
  if (rows.length !== ids.length || rows.some(item => item.deletedAt)) {
    throw new Error('存在无效镜头，无法操作')
  }

  ensureLegacyStoryboardVersion(rows[0].episodeId)
  rows = db.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.id, ids))
    .all()

  const episodeId = rows[0].episodeId
  requireActiveEpisodeRow(episodeId)
  const storyboardVersionId = rows[0].storyboardVersionId
  const mixedScope = rows.some(item => item.episodeId !== episodeId || item.storyboardVersionId !== storyboardVersionId)
  if (mixedScope) throw new Error('只能操作同一集同一分镜版本下的镜头')
  if (!storyboardVersionId) throw new Error('当前镜头未绑定分镜版本，无法操作')

  requireActiveEpisodeStoryboardVersion(episodeId, storyboardVersionId)

  const byId = new Map(rows.map(item => [item.id, item]))
  return ids.map(id => byId.get(id)).filter(Boolean) as StoryboardRow[]
}

function requireStoryboardsWithVersionLockState(storyboardIds: number[], locked: boolean) {
  const rows = requireStoryboardsInActiveVersion(storyboardIds)
  const first = rows[0]
  if (!first?.storyboardVersionId) throw new Error('当前镜头未绑定分镜版本，无法操作')
  requireStoryboardVersionLockState(first.episodeId, first.storyboardVersionId, locked)
  return rows
}

export function requireStoryboardsInLockedVersion(storyboardIds: number[]) {
  return requireStoryboardsWithVersionLockState(storyboardIds, true)
}

export function requireStoryboardsInUnlockedVersion(storyboardIds: number[]) {
  return requireStoryboardsWithVersionLockState(storyboardIds, false)
}

export function resolveEpisodeStoryboardVersionByNumber(episodeId: number, versionNumber?: number | null) {
  const versions = listEpisodeStoryboardVersions(episodeId)
  if (!versions.length) return null
  if (versionNumber != null) {
    return getEpisodeStoryboardVersionByNumber(episodeId, versionNumber)
  }
  return versions[versions.length - 1] || null
}

export function ensureEpisodeStoryboardVersion(episodeId: number, storyboardVersionId?: number | null) {
  requireActiveEpisodeRow(episodeId)
  if (storyboardVersionId != null) {
    return getEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  }
  const existing = resolveEpisodeStoryboardVersion(episodeId)
  if (existing) return existing
  return insertStoryboardVersion(episodeId, 1, { label: 'V1' })
}

export function createEpisodeStoryboardVersion(
  episodeId: number,
  options?: {
    sourceVersionId?: number | null
    rebreakInstruction?: string | null
  },
) {
  requireActiveEpisodeRow(episodeId)
  const versions = listEpisodeStoryboardVersions(episodeId)
  if (options?.sourceVersionId != null) {
    getEpisodeStoryboardVersion(episodeId, options.sourceVersionId)
  }
  const nextVersionNumber = (versions[versions.length - 1]?.versionNumber || 0) + 1
  return insertStoryboardVersion(episodeId, nextVersionNumber, {
    sourceVersionId: options?.sourceVersionId ?? null,
    rebreakInstruction: options?.rebreakInstruction ?? null,
    label: `V${nextVersionNumber}`,
  })
}

export function lockEpisodeStoryboardVersion(
  episodeId: number,
  storyboardVersionId?: number | null,
) {
  const version = requireActiveEpisodeStoryboardVersion(episodeId, storyboardVersionId)
  if (version.lockedAt) return version
  assertStoryboardVersionReadyForProduction(episodeId, version.id)
  const ts = now()
  db.update(schema.storyboardVersions)
    .set({ lockedAt: ts, updatedAt: ts })
    .where(eq(schema.storyboardVersions.id, version.id))
    .run()
  return getEpisodeStoryboardVersion(episodeId, version.id)
}

export function duplicateEpisodeStoryboardVersion(
  episodeId: number,
  sourceStoryboardVersionId?: number | null,
) {
  requireActiveEpisodeRow(episodeId)
  const sourceVersion = sourceStoryboardVersionId != null
    ? getEpisodeStoryboardVersion(episodeId, sourceStoryboardVersionId)
    : requireActiveEpisodeStoryboardVersion(episodeId, sourceStoryboardVersionId)
  const nextVersion = createEpisodeStoryboardVersion(episodeId, {
    sourceVersionId: sourceVersion.id,
    rebreakInstruction: `复制自 ${sourceVersion.label}`,
  })
  const sourceStoryboards = listStoryboardsForVersion(episodeId, sourceVersion.id)
  const sourceStoryboardIds = sourceStoryboards.map(item => item.id)
  const characterLinks = sourceStoryboardIds.length
    ? db.select().from(schema.storyboardCharacters)
      .where(inArray(schema.storyboardCharacters.storyboardId, sourceStoryboardIds))
      .all()
    : []
  const propLinks = sourceStoryboardIds.length
    ? db.select().from(schema.storyboardProps)
      .where(inArray(schema.storyboardProps.storyboardId, sourceStoryboardIds))
      .all()
    : []

  const idMap = new Map<number, number>()
  const ts = now()
  for (const storyboard of sourceStoryboards) {
    const res = db.insert(schema.storyboards).values({
      episodeId: storyboard.episodeId,
      storyboardVersionId: nextVersion.id,
      sceneId: storyboard.sceneId,
      storyboardNumber: storyboard.storyboardNumber,
      title: storyboard.title,
      location: storyboard.location,
      time: storyboard.time,
      shotType: storyboard.shotType,
      angle: storyboard.angle,
      movement: storyboard.movement,
      action: storyboard.action,
      result: storyboard.result,
      atmosphere: storyboard.atmosphere,
      imagePrompt: storyboard.imagePrompt,
      videoPrompt: storyboard.videoPrompt,
      bgmPrompt: storyboard.bgmPrompt,
      soundEffect: storyboard.soundEffect,
      dialogue: storyboard.dialogue,
      description: storyboard.description,
      duration: storyboard.duration,
      videoDuration: storyboard.videoDuration,
      markedForRepair: false,
      repairVideoPrompt: null,
      repairReferenceMode: null,
      repairFirstFrameUrl: null,
      repairLastFrameUrl: null,
      status: 'pending',
      createdAt: ts,
      updatedAt: ts,
    }).run()
    idMap.set(storyboard.id, Number(res.lastInsertRowid))
  }

  const characterIdsBySourceStoryboard = new Map<number, number[]>()
  for (const link of characterLinks) {
    const list = characterIdsBySourceStoryboard.get(link.storyboardId) || []
    list.push(link.characterId)
    characterIdsBySourceStoryboard.set(link.storyboardId, list)
  }
  const propIdsBySourceStoryboard = new Map<number, number[]>()
  for (const link of propLinks) {
    const list = propIdsBySourceStoryboard.get(link.storyboardId) || []
    list.push(link.propId)
    propIdsBySourceStoryboard.set(link.storyboardId, list)
  }

  for (const storyboard of sourceStoryboards) {
    const storyboardId = idMap.get(storyboard.id)
    if (!storyboardId) continue
    setCanonicalStoryboardAssets({
      storyboardId,
      sceneId: storyboard.sceneId,
      characterIds: characterIdsBySourceStoryboard.get(storyboard.id) || [],
      propIds: propIdsBySourceStoryboard.get(storyboard.id) || [],
      source: 'storyboard_version_duplicate',
    })
  }

  return nextVersion
}

export function listStoryboardsForVersion(episodeId: number, storyboardVersionId: number) {
  return db.select().from(schema.storyboards)
    .where(and(
      eq(schema.storyboards.episodeId, episodeId),
      eq(schema.storyboards.storyboardVersionId, storyboardVersionId),
      isNull(schema.storyboards.deletedAt),
    ))
    .orderBy(schema.storyboards.storyboardNumber)
    .all()
}

export function syncEpisodeMergedVideoUrl(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return null
  const latestCompleted = listEpisodeMergesRaw(episodeId)
    .filter(item => item.status === 'completed' && item.mergedUrl)
    .sort((a, b) => Number(a.id || 0) - Number(b.id || 0))
    .pop() || null

  db.update(schema.episodes)
    .set({ videoUrl: latestCompleted?.mergedUrl || null, updatedAt: now() })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  return latestCompleted?.mergedUrl || null
}

export function buildEpisodeStoryboardVersionSummaries(episodeId: number) {
  if (!getActiveEpisode(episodeId)) return []
  const versions = listEpisodeStoryboardVersions(episodeId)
  const storyboards = listEpisodeStoryboardsRaw(episodeId)
  const merges = listEpisodeMergesRaw(episodeId)

  return versions.map((version) => {
    const versionStoryboards = storyboards.filter(item => item.storyboardVersionId === version.id)
    const latestMerge = merges
      .filter(item => item.storyboardVersionId === version.id)
      .sort((a, b) => Number(a.id || 0) - Number(b.id || 0))
      .pop() || null

    return {
      ...version,
      storyboardCount: versionStoryboards.length,
      mergeStatus: latestMerge?.status || 'pending',
      mergedUrl: latestMerge?.mergedUrl || null,
    }
  })
}

export function inspectStoryboardAgentResult(
  episodeId: number,
  storyboardVersionId: number | null | undefined,
  result: any,
) {
  if (!getActiveEpisode(episodeId)) {
    return {
      toolCalls: [],
      toolResults: [],
      targetVersion: null,
      storyboardCount: 0,
      usedSaveStoryboards: false,
      saved: false,
    }
  }
  const toolCalls = collectAgentToolEntries(result, 'toolCalls').map((entry: any) => ({
    toolName: normalizeToolName(entry),
    args: entry?.args ?? entry?.input ?? null,
  }))
  const toolResults = collectAgentToolEntries(result, 'toolResults').map((entry: any) => ({
    toolName: normalizeToolName(entry),
    result: normalizeToolResult(entry),
  }))
  const targetVersion = storyboardVersionId != null
    ? getEpisodeStoryboardVersion(episodeId, storyboardVersionId)
    : resolveEpisodeStoryboardVersion(episodeId, null)
  const storyboardCount = targetVersion
    ? listStoryboardsForVersion(episodeId, targetVersion.id).length
    : 0
  const usedSaveStoryboards = [...toolCalls, ...toolResults]
    .some((entry) => entry.toolName === 'save_storyboards')

  return {
    toolCalls,
    toolResults,
    targetVersion,
    storyboardCount,
    usedSaveStoryboards,
    saved: usedSaveStoryboards && storyboardCount > 0,
  }
}

export function getStoryboardAgentFailureMessage(inspection: {
  usedSaveStoryboards: boolean
  storyboardCount: number
}) {
  if (!inspection.usedSaveStoryboards) {
    return '分镜拆解没有真正执行保存，请重试'
  }
  if (inspection.storyboardCount <= 0) {
    return '分镜拆解没有保存出任何镜头，请重试'
  }
  return '分镜拆解结果无效，请重试'
}
