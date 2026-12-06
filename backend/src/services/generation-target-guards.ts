import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getActiveDrama, getActiveEpisode } from './production-guards.js'
import {
  requireLockedEpisodeStoryboardVersion,
  requireLockedEpisodeStoryboardVersionRecord,
  requireStoryboardsInActiveVersion,
} from './storyboard-versions.js'

const STOPPED_TARGET_ERROR = '生成任务目标已失效，已停止模型调用'

function explicitDramaMismatch(recordDramaId: number | null | undefined, targetDramaId: number | null | undefined, message: string) {
  const explicitRecordDramaId = Number(recordDramaId || 0)
  const explicitTargetDramaId = Number(targetDramaId || 0)
  return explicitRecordDramaId && explicitTargetDramaId && explicitRecordDramaId !== explicitTargetDramaId
    ? message
    : ''
}

function getStoryboardTargetError(storyboardId: number, recordDramaId: number | null | undefined, mismatchMessage: string) {
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  if (!storyboard || storyboard.deletedAt) return STOPPED_TARGET_ERROR

  const episode = getActiveEpisode(storyboard.episodeId)
  if (!episode) return STOPPED_TARGET_ERROR

  const mismatch = explicitDramaMismatch(recordDramaId, episode.dramaId, mismatchMessage)
  if (mismatch) return mismatch

  try {
    const [activeStoryboard] = requireStoryboardsInActiveVersion([storyboardId])
    requireLockedEpisodeStoryboardVersionRecord(activeStoryboard.episodeId, activeStoryboard.storyboardVersionId)
  } catch (err) {
    return err instanceof Error ? err.message : STOPPED_TARGET_ERROR
  }
  return ''
}

function getCharacterTargetError(characterId: number, recordDramaId: number | null | undefined) {
  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId))
    .all()
  if (!character || character.deletedAt) return STOPPED_TARGET_ERROR
  if (!getActiveDrama(character.dramaId)) return STOPPED_TARGET_ERROR
  return explicitDramaMismatch(recordDramaId, character.dramaId, 'Image generation does not belong to this character drama')
}

function getSceneTargetError(sceneId: number, recordDramaId: number | null | undefined) {
  const [scene] = db.select().from(schema.scenes)
    .where(eq(schema.scenes.id, sceneId))
    .all()
  if (!scene || scene.deletedAt) return STOPPED_TARGET_ERROR
  if (!getActiveDrama(scene.dramaId)) return STOPPED_TARGET_ERROR
  return explicitDramaMismatch(recordDramaId, scene.dramaId, 'Image generation does not belong to this scene drama')
}

function getPropTargetError(propId: number, recordDramaId: number | null | undefined) {
  const [prop] = db.select().from(schema.props)
    .where(eq(schema.props.id, propId))
    .all()
  if (!prop || prop.deletedAt) return STOPPED_TARGET_ERROR
  if (!getActiveDrama(prop.dramaId)) return STOPPED_TARGET_ERROR
  return explicitDramaMismatch(recordDramaId, prop.dramaId, 'Image generation does not belong to this prop drama')
}

function getSegmentTargetError(segmentId: number, recordDramaId: number | null | undefined, mismatchMessage: string) {
  const [segment] = db.select().from(schema.segments)
    .where(eq(schema.segments.id, segmentId))
    .all()
  if (!segment || segment.deletedAt || segment.status === 'outdated') return STOPPED_TARGET_ERROR
  const episode = getActiveEpisode(segment.episodeId)
  if (!episode) return STOPPED_TARGET_ERROR
  try {
    requireLockedEpisodeStoryboardVersion(segment.episodeId, segment.storyboardVersionId)
  } catch (err) {
    return err instanceof Error ? err.message : STOPPED_TARGET_ERROR
  }
  return explicitDramaMismatch(recordDramaId, episode.dramaId, mismatchMessage)
}

function getCustomRepairShotTargetError(
  customRepairShotId: number,
  recordDramaId: number | null | undefined,
  mismatchMessage: string,
) {
  const [repairShot] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, customRepairShotId))
    .all()
  if (!repairShot || repairShot.deletedAt) return STOPPED_TARGET_ERROR
  const episode = getActiveEpisode(repairShot.episodeId)
  if (!episode) return STOPPED_TARGET_ERROR
  try {
    requireLockedEpisodeStoryboardVersion(repairShot.episodeId, repairShot.storyboardVersionId)
  } catch (err) {
    return err instanceof Error ? err.message : STOPPED_TARGET_ERROR
  }
  return explicitDramaMismatch(recordDramaId, episode.dramaId, mismatchMessage)
}

function getCustomReferenceTargetError(record: typeof schema.imageGenerations.$inferSelect) {
  if (record.imageType !== 'custom_reference') return ''

  const frameAssetId = Number(String(record.frameType || '').match(/^custom_reference_asset:(\d+)$/)?.[1] || 0)
  if (!frameAssetId) return ''

  const [asset] = db.select().from(schema.assets)
    .where(eq(schema.assets.id, frameAssetId))
    .all()
  if (!asset || asset.deletedAt || asset.category !== 'custom_reference') return STOPPED_TARGET_ERROR
  if (asset.storyboardId || asset.segmentId || asset.storyboardNum) return STOPPED_TARGET_ERROR
  if (!getActiveDrama(Number(asset.dramaId || record.dramaId || 0))) return STOPPED_TARGET_ERROR
  return explicitDramaMismatch(record.dramaId, asset.dramaId, 'Image generation does not belong to this custom reference drama')
}

function getPromptReferenceTargetError(record: typeof schema.imageGenerations.$inferSelect) {
  if (record.imageType !== 'prompt_reference') return ''

  const promptReferenceId = Number(String(record.frameType || '').match(/^prompt_reference:(\d+)$/)?.[1] || 0)
  if (!promptReferenceId) return STOPPED_TARGET_ERROR

  const [ref] = db.select().from(schema.promptReferences)
    .where(eq(schema.promptReferences.id, promptReferenceId))
    .all()
  if (!ref || ref.deletedAt) return STOPPED_TARGET_ERROR
  if (!getActiveDrama(Number(ref.dramaId || record.dramaId || 0))) return STOPPED_TARGET_ERROR
  return explicitDramaMismatch(record.dramaId, ref.dramaId, 'Image generation does not belong to this prompt reference drama')
}

export function getImageGenerationTargetError(record: typeof schema.imageGenerations.$inferSelect) {
  if (record.segmentId) {
    return getSegmentTargetError(
      record.segmentId,
      record.dramaId,
      'Image generation does not belong to this segment drama',
    )
  }

  if (record.storyboardId) {
    if (String(record.targetType || '') === 'shot_repair') {
      const [storyboard] = db.select().from(schema.storyboards)
        .where(eq(schema.storyboards.id, record.storyboardId))
        .all()
      if (!storyboard || storyboard.deletedAt) return STOPPED_TARGET_ERROR
      const episode = getActiveEpisode(storyboard.episodeId)
      if (!episode) return STOPPED_TARGET_ERROR
      const mismatch = explicitDramaMismatch(record.dramaId, episode.dramaId, 'Video generation does not belong to this storyboard drama')
      if (mismatch) return mismatch
      try {
        requireLockedEpisodeStoryboardVersionRecord(storyboard.episodeId, storyboard.storyboardVersionId)
      } catch (err) {
        return err instanceof Error ? err.message : STOPPED_TARGET_ERROR
      }
      return ''
    }
    return getStoryboardTargetError(
      record.storyboardId,
      record.dramaId,
      'Image generation does not belong to this storyboard drama',
    )
  }

  if (record.characterId) {
    const error = getCharacterTargetError(record.characterId, record.dramaId)
    if (error) return error
  }
  if (record.sceneId) {
    const error = getSceneTargetError(record.sceneId, record.dramaId)
    if (error) return error
  }
  if (record.propId) {
    const error = getPropTargetError(record.propId, record.dramaId)
    if (error) return error
  }
  const customReferenceError = getCustomReferenceTargetError(record)
  if (customReferenceError) return customReferenceError
  const promptReferenceError = getPromptReferenceTargetError(record)
  if (promptReferenceError) return promptReferenceError

  const dramaId = Number(record.dramaId || 0)
  if (dramaId && !getActiveDrama(dramaId)) return STOPPED_TARGET_ERROR
  return ''
}

export function getVideoGenerationTargetError(record: typeof schema.videoGenerations.$inferSelect) {
  if (record.customRepairShotId) {
    return getCustomRepairShotTargetError(
      record.customRepairShotId,
      record.dramaId,
      'Video generation does not belong to this custom repair shot drama',
    )
  }

  if (record.segmentId) {
    return getSegmentTargetError(
      record.segmentId,
      record.dramaId,
      'Video generation does not belong to this segment drama',
    )
  }

  if (record.storyboardId) {
    return getStoryboardTargetError(
      record.storyboardId,
      record.dramaId,
      'Video generation does not belong to this storyboard drama',
    )
  }

  const dramaId = Number(record.dramaId || 0)
  if (dramaId && !getActiveDrama(dramaId)) return STOPPED_TARGET_ERROR
  return ''
}
