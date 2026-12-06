const ASSET_IMAGE_TARGET_TYPES = new Set([
  'character',
  'scene',
  'prop',
  'custom_reference',
])

const ASSET_IMAGE_TYPES = new Set([
  'custom_reference',
  'prompt_reference',
])

export function normalizeImageGenerationTargetType(value?: string | null) {
  const targetType = String(value || '').trim()
  return targetType || 'storyboard_legacy'
}

export function imageGenerationRequiresMediaProductionGate(input: {
  targetType?: string | null
  imageType?: string | null
  frameType?: string | null
  storyboardId?: number | null
  segmentId?: number | null
}) {
  const targetType = normalizeImageGenerationTargetType(input.targetType)
  const imageType = String(input.imageType || '').trim()
  const frameType = String(input.frameType || '').trim()

  if (ASSET_IMAGE_TARGET_TYPES.has(targetType)) return false
  if (ASSET_IMAGE_TYPES.has(imageType)) return false
  if (frameType.startsWith('custom_reference_asset:') || frameType.startsWith('prompt_reference:')) return false

  return true
}
