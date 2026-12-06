import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { canonicalizeLegacyCustomReferenceId, canonicalizeStoryboardBindings } from './asset-library-read-bridge.js'
import { archiveEpisodeVideoMerges } from './video-artifacts.js'
import {
  requireLockedEpisodeStoryboardVersion,
  requireLockedEpisodeStoryboardVersionRecord,
  requireStoryboardsInActiveVersion,
} from './storyboard-versions.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from './asset-visual-invalidation.js'
import { requireActiveDrama } from './production-guards.js'
import {
  setCurrentCharacterVersionFromGeneration,
  setCurrentCustomReferenceVersionFromGeneration,
  setCurrentPropVersionFromGeneration,
  setCurrentSceneVersionFromGeneration,
} from './canonical-asset-service.js'
import {
  isPrimaryStoryboardVideoTarget,
  normalizeStoredVideoTargetType,
} from './video-target-types.js'
import { applyGenerationToPromptReference } from './prompt-references.js'
import { assertEpisodeMediaProductionAllowed } from './pipeline-governance.js'
import { imageGenerationRequiresMediaProductionGate } from './image-target-types.js'

const STALE_STORYBOARD_TARGET_ERROR = '生成结果目标镜头已不再是当前分镜版本，已保留历史但不写回当前镜头'
const DELETED_ASSET_TARGET_ERROR = '生成结果目标资产已删除，已保留历史但不写回当前资产'
const LEGACY_PROMPT_REFERENCE_TARGET_ERROR = '旧临时参考已退场，生成历史已保留但不写回旧 assets'
const ASSET_LIBRARY_APPLY_FAILED_PREFIX = 'Asset library sync failed after generation completed; history retained but current target unchanged'
const SUPERSEDED_GENERATION_ERROR = '生成结果已晚于当前最新生成意图，已保留历史但未启用'
export const STOPPED_PIPELINE_VIDEO_RESULT_MESSAGE = '生成任务所属流水线已停止，结果已保留为历史但未启用'

function completedPath(record: { status?: string | null; localPath?: string | null; imageUrl?: string | null; videoUrl?: string | null }) {
  const status = String(record.status || '').trim()
  if (status && status !== 'completed') return ''
  return String(record.localPath || record.imageUrl || record.videoUrl || '').trim()
}

function selectableImagePath(record: { status?: string | null; localPath?: string | null; imageUrl?: string | null }) {
  const status = String(record.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (['processing', 'queued', 'queueing', 'pending', 'running', 'waiting', 'in_progress'].includes(status)) return ''
  return String(record.localPath || record.imageUrl || '').trim()
}

function clearStoryboardVideoOutputs(storyboardId: number, ts: string) {
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard) return

  db.update(schema.storyboards)
    .set({
      selectedVideoGenId: null,
      videoUrl: null,
      composedVideoUrl: null,
      updatedAt: ts,
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  archiveEpisodeVideoMerges(storyboard.episodeId)
  db.update(schema.episodes)
    .set({ videoUrl: null, updatedAt: ts })
    .where(eq(schema.episodes.id, storyboard.episodeId))
    .run()
}

function loadStoryboardWithDrama(storyboardId: number) {
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard) throw new Error('Storyboard not found')
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, storyboard.episodeId)).all()
  if (!episode) throw new Error('Episode not found')
  requireActiveDrama(episode.dramaId, 'Episode not found')
  return { storyboard, dramaId: Number(episode.dramaId || 0) }
}

function requireActiveStoryboardTarget(storyboardId: number) {
  try {
    const [storyboard] = requireStoryboardsInActiveVersion([storyboardId])
    requireLockedEpisodeStoryboardVersion(storyboard.episodeId, storyboard.storyboardVersionId)
  } catch (err) {
    const message = err instanceof Error ? err.message : ''
    if (
      message.includes('请先锁定镜头拆解版本')
      || message.includes('分镜拆解')
    ) {
      throw err
    }
    throw new Error(STALE_STORYBOARD_TARGET_ERROR)
  }
}

export function isStaleGenerationTargetError(error: unknown) {
  return error instanceof Error && (
    error.message === STALE_STORYBOARD_TARGET_ERROR
    || error.message === DELETED_ASSET_TARGET_ERROR
    || error.message === LEGACY_PROMPT_REFERENCE_TARGET_ERROR
    || error.message === STOPPED_PIPELINE_VIDEO_RESULT_MESSAGE
    || error.message === SUPERSEDED_GENERATION_ERROR
    || error.message.startsWith(ASSET_LIBRARY_APPLY_FAILED_PREFIX)
  )
}

function toRetainedGenerationApplyError(error: unknown) {
  const message = error instanceof Error ? error.message : 'Asset library sync failed'
  return new Error(`${ASSET_LIBRARY_APPLY_FAILED_PREFIX}: ${message}`)
}

function assertVideoGenerationVersion(
  record: typeof schema.videoGenerations.$inferSelect,
  targetStoryboardVersionId: number | null | undefined,
) {
  const generationVersionId = Number(record.storyboardVersionId || 0)
  const targetVersionId = Number(targetStoryboardVersionId || 0)
  if (!generationVersionId || !targetVersionId || generationVersionId !== targetVersionId) {
    throw new Error(STALE_STORYBOARD_TARGET_ERROR)
  }
}

function assertNoNewerManualSelection(
  selectedGenerationId: number | null | undefined,
  generationId: number,
  generationCreatedAt?: string | null,
  targetUpdatedAt?: string | null,
) {
  const selectedId = Number(selectedGenerationId || 0)
  if (!selectedId || selectedId === generationId) return
  const generationCreatedTime = Date.parse(String(generationCreatedAt || ''))
  const targetUpdatedTime = Date.parse(String(targetUpdatedAt || ''))
  if (Number.isFinite(generationCreatedTime) && Number.isFinite(targetUpdatedTime) && targetUpdatedTime > generationCreatedTime) {
    throw new Error(SUPERSEDED_GENERATION_ERROR)
  }
}

function assertNoNewerTargetEdit(
  currentValue: string | null | undefined,
  generationPath: string,
  generationCreatedAt?: string | null,
  targetUpdatedAt?: string | null,
) {
  if (String(currentValue || '').trim() === String(generationPath || '').trim()) return
  const generationCreatedTime = Date.parse(String(generationCreatedAt || ''))
  const targetUpdatedTime = Date.parse(String(targetUpdatedAt || ''))
  if (Number.isFinite(generationCreatedTime) && Number.isFinite(targetUpdatedTime) && targetUpdatedTime > generationCreatedTime) {
    throw new Error(SUPERSEDED_GENERATION_ERROR)
  }
}

function nullableTextEquals<TColumn>(column: TColumn, value: string | null | undefined) {
  const text = String(value || '').trim()
  return text ? eq(column as any, text) : isNull(column as any)
}

function nullableNumberEquals<TColumn>(column: TColumn, value: number | null | undefined) {
  const number = Number(value || 0)
  return number ? eq(column as any, number) : isNull(column as any)
}

function latestImageGenerationIdForRecord(record: typeof schema.imageGenerations.$inferSelect) {
  const conditions = []
  if (record.storyboardId) {
    conditions.push(eq(schema.imageGenerations.storyboardId, record.storyboardId))
    conditions.push(nullableTextEquals(schema.imageGenerations.targetType, record.targetType || 'storyboard_legacy'))
    conditions.push(nullableTextEquals(schema.imageGenerations.frameType, record.frameType))
    conditions.push(nullableTextEquals(schema.imageGenerations.imageType, record.imageType))
  } else if (record.segmentId && String(record.targetType || '') === 'segment_storyboard') {
    conditions.push(eq(schema.imageGenerations.segmentId, record.segmentId))
    conditions.push(eq(schema.imageGenerations.targetType, 'segment_storyboard'))
  } else if (record.characterId) {
    conditions.push(eq(schema.imageGenerations.characterId, record.characterId))
  } else if (record.sceneId) {
    conditions.push(eq(schema.imageGenerations.sceneId, record.sceneId))
  } else if (record.propId) {
    conditions.push(eq(schema.imageGenerations.propId, record.propId))
  } else if (record.imageType === 'prompt_reference') {
    conditions.push(eq(schema.imageGenerations.imageType, 'prompt_reference'))
    conditions.push(nullableTextEquals(schema.imageGenerations.frameType, record.frameType))
  } else if (record.imageType === 'custom_reference') {
    conditions.push(eq(schema.imageGenerations.imageType, 'custom_reference'))
    conditions.push(nullableTextEquals(schema.imageGenerations.frameType, record.frameType))
    if (record.dramaId) conditions.push(eq(schema.imageGenerations.dramaId, record.dramaId))
  } else {
    return record.id
  }

  const [latest] = db.select({ id: schema.imageGenerations.id })
    .from(schema.imageGenerations)
    .where(and(...conditions))
    .orderBy(desc(schema.imageGenerations.id))
    .all()
  return Number(latest?.id || 0) || record.id
}

function latestVideoGenerationIdForRecord(record: typeof schema.videoGenerations.$inferSelect) {
  const conditions = [
    isNull(schema.videoGenerations.deletedAt),
  ]
  const targetType = normalizeStoredVideoTargetType(record.targetType)
  if (record.storyboardId && (isPrimaryStoryboardVideoTarget(targetType) || targetType === 'shot_repair')) {
    conditions.push(eq(schema.videoGenerations.storyboardId, record.storyboardId))
    conditions.push(nullableNumberEquals(schema.videoGenerations.storyboardVersionId, record.storyboardVersionId))
    conditions.push(or(
      isNull(schema.videoGenerations.targetType),
      eq(schema.videoGenerations.targetType, 'storyboard'),
      eq(schema.videoGenerations.targetType, 'storyboard_legacy'),
      eq(schema.videoGenerations.targetType, 'shot_repair'),
    )!)
  } else if (targetType === 'segment' && record.segmentId) {
    conditions.push(eq(schema.videoGenerations.segmentId, record.segmentId))
    conditions.push(nullableNumberEquals(schema.videoGenerations.storyboardVersionId, record.storyboardVersionId))
    conditions.push(nullableTextEquals(schema.videoGenerations.targetType, record.targetType || 'segment'))
  } else if (targetType === 'custom_shot_repair' && record.customRepairShotId) {
    conditions.push(eq(schema.videoGenerations.customRepairShotId, record.customRepairShotId))
    conditions.push(nullableNumberEquals(schema.videoGenerations.storyboardVersionId, record.storyboardVersionId))
    conditions.push(nullableTextEquals(schema.videoGenerations.targetType, record.targetType || 'custom_shot_repair'))
  } else {
    return record.id
  }

  const [latest] = db.select({ id: schema.videoGenerations.id })
    .from(schema.videoGenerations)
    .where(and(...conditions))
    .orderBy(desc(schema.videoGenerations.id))
    .all()
  return Number(latest?.id || 0) || record.id
}

function assertLatestImageGenerationIntent(record: typeof schema.imageGenerations.$inferSelect) {
  if (latestImageGenerationIdForRecord(record) !== record.id) throw new Error(SUPERSEDED_GENERATION_ERROR)
}

function assertLatestVideoGenerationIntent(record: typeof schema.videoGenerations.$inferSelect) {
  if (latestVideoGenerationIdForRecord(record) !== record.id) throw new Error(SUPERSEDED_GENERATION_ERROR)
}

export function isVideoGenerationPipelineOwnerActive(record: typeof schema.videoGenerations.$inferSelect) {
  const taskId = Number(record.pipelineQueueTaskId || 0)
  if (!taskId) return true
  const [task] = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.id, taskId))
    .all()
  return !!task
    && task.status === 'running'
    && task.currentStage === 'video_generation'
}

export function applyVideoGenerationToTarget(
  generationId: number,
  options: { respectPipelineOwner?: boolean, respectCurrentIntent?: boolean } = {},
) {
  const [record] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, generationId)).all()
  if (!record) throw new Error('Video generation not found')
  assertEpisodeMediaProductionAllowed(record.episodeId)
  if (options.respectPipelineOwner && !isVideoGenerationPipelineOwnerActive(record)) {
    throw new Error(STOPPED_PIPELINE_VIDEO_RESULT_MESSAGE)
  }
  if (options.respectCurrentIntent) assertLatestVideoGenerationIntent(record)

  const targetType = normalizeStoredVideoTargetType(record.targetType)
  if (targetType === 'segment') return applyVideoGenerationToSegment(generationId, options)
  if (targetType === 'custom_shot_repair') return applyVideoGenerationToCustomRepairShot(generationId, options)
  if (isPrimaryStoryboardVideoTarget(targetType) || targetType === 'shot_repair') {
    return applyVideoGenerationToStoryboard(generationId, options)
  }
  throw new Error('Unsupported video generation target type')
}

function assertSameExplicitDrama(recordDramaId: number | null | undefined, targetDramaId: number | null | undefined, message: string) {
  const explicitRecordDramaId = Number(recordDramaId || 0)
  const explicitTargetDramaId = Number(targetDramaId || 0)
  if (explicitRecordDramaId && explicitTargetDramaId && explicitRecordDramaId !== explicitTargetDramaId) {
    throw new Error(message)
  }
}

function canonicalizeImageTarget(record: typeof schema.imageGenerations.$inferSelect) {
  const dramaId = Number(record.dramaId || 0)
  if (!dramaId) {
    return {
      dramaId,
      characterId: record.characterId || null,
      sceneId: record.sceneId || null,
      propId: record.propId || null,
    }
  }

  const normalized = canonicalizeStoryboardBindings({
    dramaId,
    sceneId: record.sceneId || null,
    characterIds: record.characterId ? [record.characterId] : [],
    propIds: record.propId ? [record.propId] : [],
  })

  return {
    dramaId,
    characterId: normalized.characterIds[0] || record.characterId || null,
    sceneId: normalized.sceneId || record.sceneId || null,
    propId: normalized.propIds[0] || record.propId || null,
  }
}

export function applyImageGenerationToTarget(
  generationId: number,
  options: { respectCurrentIntent?: boolean } = {},
) {
  const [record] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, generationId)).all()
  if (!record) throw new Error('Image generation not found')
  if (imageGenerationRequiresMediaProductionGate({
    targetType: record.targetType,
    imageType: record.imageType,
    frameType: record.frameType,
    storyboardId: record.storyboardId,
    segmentId: record.segmentId,
  })) {
    assertEpisodeMediaProductionAllowed(record.episodeId)
  }
  if (options.respectCurrentIntent) assertLatestImageGenerationIntent(record)

  const imagePath = selectableImagePath(record)
  if (!imagePath) throw new Error('Image generation is not ready')

  const ts = now()
  if (record.imageType === 'prompt_reference') {
    const promptReferenceId = Number(String(record.frameType || '').match(/^prompt_reference:(\d+)$/)?.[1] || 0)
    if (!promptReferenceId) throw new Error(DELETED_ASSET_TARGET_ERROR)
    const [target] = db.select().from(schema.promptReferences)
      .where(eq(schema.promptReferences.id, promptReferenceId))
      .all()
    if (!target || target.deletedAt) throw new Error(DELETED_ASSET_TARGET_ERROR)
    requireActiveDrama(Number(target.dramaId || record.dramaId || 0), DELETED_ASSET_TARGET_ERROR)
    assertSameExplicitDrama(record.dramaId, target.dramaId, 'Image generation does not belong to this prompt reference drama')
    const updated = applyGenerationToPromptReference(target.id, generationId, imagePath)
    return { target: 'prompt_reference', target_id: updated.id, image_url: imagePath }
  }

  if (record.storyboardId) {
    requireActiveStoryboardTarget(record.storyboardId)
    const { storyboard, dramaId } = loadStoryboardWithDrama(record.storyboardId)
    assertEpisodeMediaProductionAllowed(storyboard.episodeId)
    assertSameExplicitDrama(record.dramaId, dramaId, 'Image generation does not belong to this storyboard drama')
    const frameType = String(record.frameType || '').trim()
    const updates: Record<string, any> = { updatedAt: ts }
    if (frameType === 'first_frame') {
      if (options.respectCurrentIntent) {
        assertNoNewerTargetEdit(storyboard.firstFrameImage, imagePath, record.createdAt, storyboard.updatedAt)
      }
      updates.firstFrameImage = imagePath
    } else if (frameType === 'last_frame') {
      if (options.respectCurrentIntent) {
        assertNoNewerTargetEdit(storyboard.lastFrameImage, imagePath, record.createdAt, storyboard.updatedAt)
      }
      updates.lastFrameImage = imagePath
    } else {
      if (options.respectCurrentIntent) {
        assertNoNewerManualSelection(storyboard.selectedImageGenId, generationId, record.createdAt, storyboard.updatedAt)
      }
      updates.composedImage = imagePath
      updates.selectedImageGenId = generationId
      clearStoryboardVideoOutputs(record.storyboardId, ts)
    }
    db.update(schema.storyboards)
      .set(updates)
      .where(eq(schema.storyboards.id, record.storyboardId))
      .run()
    return { target: 'storyboard', target_id: record.storyboardId, image_url: imagePath }
  }

  if (record.segmentId && String(record.targetType || '') === 'segment_storyboard') {
    const [segment] = db.select().from(schema.segments)
      .where(eq(schema.segments.id, record.segmentId)).all()
    if (!segment || segment.deletedAt || segment.status === 'outdated') throw new Error('Segment not found')
    if (options.respectCurrentIntent) {
      assertNoNewerManualSelection(segment.selectedImageGenId, generationId, record.createdAt, segment.updatedAt)
    }
    const [episode] = db.select().from(schema.episodes)
      .where(eq(schema.episodes.id, segment.episodeId)).all()
    if (!episode || episode.deletedAt) throw new Error('Episode not found')
    assertEpisodeMediaProductionAllowed(episode.id)
    requireActiveDrama(episode.dramaId, DELETED_ASSET_TARGET_ERROR)
    requireLockedEpisodeStoryboardVersionRecord(segment.episodeId, segment.storyboardVersionId)
    assertSameExplicitDrama(record.dramaId, episode.dramaId, 'Image generation does not belong to this segment drama')

    db.update(schema.segments)
      .set({
        storyboardImageUrl: imagePath,
        selectedImageGenId: generationId,
        updatedAt: ts,
      })
      .where(eq(schema.segments.id, record.segmentId))
      .run()
    return { target: 'segment_storyboard', target_id: record.segmentId, image_url: imagePath }
  }

  const canonicalTarget = canonicalizeImageTarget(record)

  if (canonicalTarget.characterId) {
    const characterId = canonicalTarget.characterId
    const [character] = db.select().from(schema.characters)
      .where(eq(schema.characters.id, characterId)).all()
    if (character) {
      if (character.deletedAt) throw new Error(DELETED_ASSET_TARGET_ERROR)
      requireActiveDrama(character.dramaId, DELETED_ASSET_TARGET_ERROR)
      if (options.respectCurrentIntent) {
        assertNoNewerManualSelection(character.selectedImageGenId, generationId, record.createdAt, character.updatedAt)
      }
      assertSameExplicitDrama(record.dramaId, character.dramaId, 'Image generation does not belong to this character drama')
    }
    const dramaId = Number(character?.dramaId || canonicalTarget.dramaId || 0)
    try {
      const result = setCurrentCharacterVersionFromGeneration({
        characterId,
        generationId,
        imagePath,
      })
      canonicalTarget.characterId = result.characterId
    } catch (error) {
      throw toRetainedGenerationApplyError(error)
    }
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId,
      kind: 'character',
      assetIds: [canonicalTarget.characterId],
      reason: `Character ${canonicalTarget.characterId} image version changed; downstream outputs invalidated`,
    })
    return { target: 'character', target_id: canonicalTarget.characterId, image_url: imagePath }
  }

  if (canonicalTarget.sceneId) {
    const sceneId = canonicalTarget.sceneId
    const [scene] = db.select().from(schema.scenes)
      .where(eq(schema.scenes.id, sceneId)).all()
    if (scene) {
      if (scene.deletedAt) throw new Error(DELETED_ASSET_TARGET_ERROR)
      requireActiveDrama(scene.dramaId, DELETED_ASSET_TARGET_ERROR)
      if (options.respectCurrentIntent) {
        assertNoNewerManualSelection(scene.selectedImageGenId, generationId, record.createdAt, scene.updatedAt)
      }
      assertSameExplicitDrama(record.dramaId, scene.dramaId, 'Image generation does not belong to this scene drama')
    }
    const dramaId = Number(scene?.dramaId || canonicalTarget.dramaId || 0)
    try {
      const result = setCurrentSceneVersionFromGeneration({
        sceneId,
        generationId,
        imagePath,
      })
      canonicalTarget.sceneId = result.sceneId
    } catch (error) {
      throw toRetainedGenerationApplyError(error)
    }
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId,
      kind: 'scene',
      assetIds: [canonicalTarget.sceneId],
      reason: `Scene ${canonicalTarget.sceneId} image version changed; downstream outputs invalidated`,
    })
    return { target: 'scene', target_id: canonicalTarget.sceneId, image_url: imagePath }
  }

  if (canonicalTarget.propId) {
    const propId = canonicalTarget.propId
    const [prop] = db.select().from(schema.props)
      .where(eq(schema.props.id, propId)).all()
    if (prop) {
      if (prop.deletedAt) throw new Error(DELETED_ASSET_TARGET_ERROR)
      requireActiveDrama(prop.dramaId, DELETED_ASSET_TARGET_ERROR)
      if (options.respectCurrentIntent) {
        assertNoNewerManualSelection(prop.selectedImageGenId, generationId, record.createdAt, prop.updatedAt)
      }
      assertSameExplicitDrama(record.dramaId, prop.dramaId, 'Image generation does not belong to this prop drama')
    }
    const dramaId = Number(prop?.dramaId || canonicalTarget.dramaId || 0)
    try {
      const result = setCurrentPropVersionFromGeneration({
        propId,
        generationId,
        imagePath,
      })
      canonicalTarget.propId = result.propId
    } catch (error) {
      throw toRetainedGenerationApplyError(error)
    }
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId,
      kind: 'prop',
      assetIds: [canonicalTarget.propId],
      reason: `Prop ${canonicalTarget.propId} image version changed; downstream outputs invalidated`,
    })
    return { target: 'prop', target_id: canonicalTarget.propId, image_url: imagePath }
  }

  if (record.imageType === 'custom_reference') {
    const frameAssetId = Number(String(record.frameType || '').match(/^custom_reference_asset:(\d+)$/)?.[1] || 0)
    const [target] = db.select().from(schema.assets).where(and(
      eq(schema.assets.imageGenId, generationId),
      eq(schema.assets.category, 'custom_reference'),
      isNull(schema.assets.deletedAt),
    )).all()
    const [frameTarget] = !target && frameAssetId
      ? db.select().from(schema.assets).where(and(
        eq(schema.assets.id, frameAssetId),
        eq(schema.assets.category, 'custom_reference'),
        isNull(schema.assets.deletedAt),
      )).all()
      : []
    const legacyTarget = target || frameTarget || null
    if (!legacyTarget && frameAssetId) {
      throw new Error(DELETED_ASSET_TARGET_ERROR)
    }
    if (legacyTarget) {
      requireActiveDrama(Number(legacyTarget.dramaId || record.dramaId || 0), DELETED_ASSET_TARGET_ERROR)
      assertSameExplicitDrama(record.dramaId, legacyTarget.dramaId, 'Image generation does not belong to this custom reference drama')
      const targetId = canonicalizeLegacyCustomReferenceId({
        dramaId: Number(legacyTarget.dramaId || record.dramaId || 0),
        assetId: legacyTarget.id,
      })
      const dramaId = Number(legacyTarget.dramaId || record.dramaId || 0)
      if (legacyTarget.storyboardId || legacyTarget.segmentId || legacyTarget.storyboardNum) {
        throw new Error(LEGACY_PROMPT_REFERENCE_TARGET_ERROR)
      }
      try {
        const result = setCurrentCustomReferenceVersionFromGeneration({
          assetId: targetId || legacyTarget.id,
          generationId,
          imagePath,
        })
        if (result.assetId) {
          legacyTarget.id = result.assetId
        }
      } catch (error) {
        throw toRetainedGenerationApplyError(error)
      }
      invalidateCurrentVisualOutputsForDramaAssets({
        dramaId,
        kind: 'custom_reference',
        assetIds: [legacyTarget.id || targetId],
        refNames: [legacyTarget.name || ''],
        reason: `Custom reference ${legacyTarget.id || targetId} image version changed; downstream outputs invalidated`,
      })
      return { target: 'custom_reference', target_id: legacyTarget.id || targetId, image_url: imagePath }
    }
  }

  return { target: 'none', target_id: null, image_url: imagePath }
}

export function applyVideoGenerationToStoryboard(
  generationId: number,
  options: { respectCurrentIntent?: boolean } = {},
) {
  const [record] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, generationId)).all()
	  if (!record) throw new Error('Video generation not found')
  assertEpisodeMediaProductionAllowed(record.episodeId)
	  if (!record.storyboardId) throw new Error('Video generation is not attached to a storyboard')
		  const targetType = normalizeStoredVideoTargetType(record.targetType)
		  if (!isPrimaryStoryboardVideoTarget(targetType) && targetType !== 'shot_repair') {
	    throw new Error('Video generation is not a primary storyboard version')
	  }
  if (options.respectCurrentIntent) assertLatestVideoGenerationIntent(record)

  const videoPath = completedPath(record)
  if (!videoPath) throw new Error('Video generation is not ready')

  requireActiveStoryboardTarget(record.storyboardId)
	  const [storyboard] = db.select().from(schema.storyboards)
	    .where(eq(schema.storyboards.id, record.storyboardId)).all()
	  if (!storyboard) throw new Error('Storyboard not found')
  assertEpisodeMediaProductionAllowed(storyboard.episodeId)
	  assertVideoGenerationVersion(record, storyboard.storyboardVersionId)
	  const { dramaId } = loadStoryboardWithDrama(record.storyboardId)
  assertSameExplicitDrama(record.dramaId, dramaId, 'Video generation does not belong to this storyboard drama')
  if (options.respectCurrentIntent) {
    assertNoNewerManualSelection(storyboard.selectedVideoGenId, generationId, record.createdAt, storyboard.updatedAt)
  }

  const ts = now()
	  const updates: Record<string, any> = {
	    selectedVideoGenId: generationId,
	    videoUrl: videoPath,
	    composedVideoUrl: null,
	    updatedAt: ts,
	  }
	  if (record.duration != null) updates.videoDuration = record.duration
	  if (targetType === 'shot_repair') updates.repairVideoPrompt = record.prompt || ''
	  else updates.videoPrompt = record.prompt || ''

  db.update(schema.storyboards)
    .set(updates)
    .where(eq(schema.storyboards.id, record.storyboardId))
    .run()
  archiveEpisodeVideoMerges(storyboard.episodeId)
  db.update(schema.episodes)
    .set({ videoUrl: null, updatedAt: ts })
    .where(eq(schema.episodes.id, storyboard.episodeId))
    .run()

  return { target: 'storyboard', target_id: record.storyboardId, video_url: videoPath }
}

export function applyVideoGenerationToSegment(
  generationId: number,
  options: { respectCurrentIntent?: boolean } = {},
) {
  const [record] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, generationId)).all()
  if (!record) throw new Error('Video generation not found')
  if (String(record.targetType || '') !== 'segment' || !record.segmentId) {
    throw new Error('Video generation is not attached to a segment')
  }
  if (options.respectCurrentIntent) assertLatestVideoGenerationIntent(record)

  const videoPath = completedPath(record)
  if (!videoPath) throw new Error('Video generation is not ready')

  const [segment] = db.select().from(schema.segments)
    .where(eq(schema.segments.id, record.segmentId)).all()
  if (!segment || segment.deletedAt || segment.status === 'outdated') throw new Error('Segment not found')
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, segment.episodeId)).all()
  if (!episode || episode.deletedAt) throw new Error('Episode not found')
  assertEpisodeMediaProductionAllowed(episode.id)
  requireLockedEpisodeStoryboardVersion(segment.episodeId, segment.storyboardVersionId)
  assertVideoGenerationVersion(record, segment.storyboardVersionId)
  if (options.respectCurrentIntent) {
    assertNoNewerManualSelection(segment.selectedVideoGenId, generationId, record.createdAt, segment.updatedAt)
  }
  assertSameExplicitDrama(record.dramaId, episode.dramaId, 'Video generation does not belong to this segment drama')

  const ts = now()
  db.update(schema.segments)
	    .set({
	      selectedVideoGenId: generationId,
	      videoUrl: videoPath,
	      videoPrompt: record.prompt || '',
	      status: 'completed',
	      updatedAt: ts,
	    })
    .where(eq(schema.segments.id, record.segmentId))
    .run()

  return { target: 'segment', target_id: record.segmentId, video_url: videoPath }
}

export function applyVideoGenerationToCustomRepairShot(
  generationId: number,
  options: { respectCurrentIntent?: boolean } = {},
) {
  const [record] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, generationId)).all()
  if (!record) throw new Error('Video generation not found')
  if (String(record.targetType || '') !== 'custom_shot_repair' || !record.customRepairShotId) {
    throw new Error('Video generation is not attached to a custom repair shot')
  }
  if (options.respectCurrentIntent) assertLatestVideoGenerationIntent(record)

  const videoPath = completedPath(record)
  if (!videoPath) throw new Error('Video generation is not ready')

  const [repairShot] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, record.customRepairShotId)).all()
  if (!repairShot || repairShot.deletedAt) throw new Error('Custom repair shot not found')
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, repairShot.episodeId)).all()
  if (!episode || episode.deletedAt) throw new Error('Episode not found')
  assertEpisodeMediaProductionAllowed(episode.id)
  requireLockedEpisodeStoryboardVersion(repairShot.episodeId, repairShot.storyboardVersionId)
  assertVideoGenerationVersion(record, repairShot.storyboardVersionId)
  if (options.respectCurrentIntent) {
    assertNoNewerManualSelection(repairShot.selectedVideoGenId, generationId, record.createdAt, repairShot.updatedAt)
  }
  assertSameExplicitDrama(record.dramaId, episode.dramaId, 'Video generation does not belong to this custom repair shot drama')

  const ts = now()
  db.update(schema.customRepairShots)
	    .set({
	      selectedVideoGenId: generationId,
	      videoUrl: videoPath,
	      videoPrompt: record.prompt || '',
	      status: 'completed',
	      updatedAt: ts,
	    })
    .where(eq(schema.customRepairShots.id, record.customRepairShotId))
    .run()

  return { target: 'custom_shot_repair', target_id: record.customRepairShotId, video_url: videoPath }
}
