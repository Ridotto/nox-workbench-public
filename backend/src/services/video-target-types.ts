export const PRIMARY_STORYBOARD_VIDEO_TARGET = 'storyboard_legacy'

const STORYBOARD_TARGET_ALIASES = new Set([
  PRIMARY_STORYBOARD_VIDEO_TARGET,
  'storyboard',
])

const SUPPORTED_VIDEO_TARGET_TYPES = new Set([
  PRIMARY_STORYBOARD_VIDEO_TARGET,
  'shot_repair',
  'segment',
  'custom_shot_repair',
])

function hasPositiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0
}

export function isPrimaryStoryboardVideoTarget(value: unknown) {
  return STORYBOARD_TARGET_ALIASES.has(String(value || PRIMARY_STORYBOARD_VIDEO_TARGET).trim())
}

export function normalizeStoredVideoTargetType(value: unknown) {
  const targetType = String(value || PRIMARY_STORYBOARD_VIDEO_TARGET).trim()
  return targetType === 'storyboard' ? PRIMARY_STORYBOARD_VIDEO_TARGET : targetType
}

export function normalizeVideoGenerationTargetType(params: {
  targetType?: string | null
  storyboardId?: number | string | null
  segmentId?: number | string | null
  customRepairShotId?: number | string | null
}) {
  const fallback = params.customRepairShotId
    ? 'custom_shot_repair'
    : (params.segmentId ? 'segment' : PRIMARY_STORYBOARD_VIDEO_TARGET)
  const rawTargetType = String(params.targetType || fallback).trim()
  const targetType = normalizeStoredVideoTargetType(rawTargetType)

  if (!SUPPORTED_VIDEO_TARGET_TYPES.has(targetType)) {
    throw new Error(`Unsupported video generation target type: ${rawTargetType}`)
  }

  if ((targetType === PRIMARY_STORYBOARD_VIDEO_TARGET || targetType === 'shot_repair') && !hasPositiveId(params.storyboardId)) {
    throw new Error('Storyboard video generation requires storyboard_id')
  }
  if (targetType === 'segment' && !hasPositiveId(params.segmentId)) {
    throw new Error('Segment video generation requires segment_id')
  }
  if (targetType === 'custom_shot_repair' && !hasPositiveId(params.customRepairShotId)) {
    throw new Error('Custom repair video generation requires custom_repair_shot_id')
  }

  return targetType
}
