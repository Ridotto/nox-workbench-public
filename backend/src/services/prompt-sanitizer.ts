const GENERATED_PROMPT_MARKERS = [
  '生产动作：',
  '【本环节 Skill 规则】',
  '## Skill:',
]

export function looksLikeGeneratedProductionPrompt(value: unknown) {
  const text = String(value ?? '').trim()
  if (!text) return false
  return GENERATED_PROMPT_MARKERS.some(marker => text.includes(marker))
}

export function userFacingAssetPrompt(value: unknown) {
  const text = String(value ?? '').trim()
  return looksLikeGeneratedProductionPrompt(text) ? '' : text
}

export function firstUserFacingAssetPrompt(...values: unknown[]) {
  for (const value of values) {
    const text = userFacingAssetPrompt(value)
    if (text) return text
  }
  return ''
}
