const LEGACY_CUSTOM_PLACEHOLDER_NAMES = new Set([
  '自定义角色',
  '自定义场景',
  '自定义道具',
])

const DRAFT_REFERENCE_NAME_RE = /^未命名(?:角色|场景|道具)(?:-第\d+集)?-\d{3}$/

function compact(value: unknown, max = 120) {
  return String(value ?? '').trim().slice(0, max)
}

export function buildCustomDraftReferenceName(label: '角色' | '场景' | '道具', episodeNumber: number | null | undefined, index: number) {
  const suffix = String(Math.max(1, Number(index || 1))).padStart(3, '0')
  const episodePart = Number(episodeNumber || 0) > 0 ? `-第${Number(episodeNumber)}集` : ''
  return `未命名${label}${episodePart}-${suffix}`
}

export function isLegacyCustomPlaceholderReferenceName(value: unknown) {
  return LEGACY_CUSTOM_PLACEHOLDER_NAMES.has(compact(value))
}

export function isSystemGeneratedAssetReferenceName(value: unknown) {
  const name = compact(value)
  return isLegacyCustomPlaceholderReferenceName(name) || DRAFT_REFERENCE_NAME_RE.test(name)
}

export function wantsAutoDraftReferenceName(body: Record<string, unknown>) {
  return !!(body.auto_name ?? body.autoName ?? body.draft_name ?? body.draftName)
}

export function isReferenceNameConflictError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes('引用名') && message.includes('已被') && message.includes('占用')
}
