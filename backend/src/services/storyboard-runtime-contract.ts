export type StoryboardRuntimeMode =
  | 'fresh_breakdown'
  | 'full_rebreak_from_script'
  | 'optimize_from_version'

export const FRESH_BREAKDOWN_USER_INSTRUCTION =
  '请根据当前剧本、角色、场景和道具生成整集分镜。只输出导演 shotlist 需要的分镜字段，不要生成最终视频 Prompt。'

function compact(value: unknown, max = 500) {
  return String(value ?? '').trim().slice(0, max)
}

export function buildStoryboardRuntimeInstruction(
  mode: StoryboardRuntimeMode,
  options?: {
    instruction?: string | null
    sourceVersionLabel?: string | null
  },
) {
  const extraInstruction = compact(options?.instruction)
  const sourceVersionLabel = compact(options?.sourceVersionLabel, 120)

  if (mode === 'fresh_breakdown') {
    return FRESH_BREAKDOWN_USER_INSTRUCTION
  }

  if (mode === 'full_rebreak_from_script') {
    return [
      FRESH_BREAKDOWN_USER_INSTRUCTION,
      '这是一次从剧本重新生成的新分镜版本。只依据当前剧本、角色、场景和道具生成整集分镜，不要参考旧镜头结构。',
      extraInstruction ? `本次补充要求：${extraInstruction}` : '',
    ].filter(Boolean).join('\n')
  }

  return [
    FRESH_BREAKDOWN_USER_INSTRUCTION,
    '请基于来源版本优化这一整集的分镜。',
    '保留来源版本的大体叙事结构、镜头密度、主要动作和总时长，除非用户明确要求改变。',
    sourceVersionLabel ? `来源版本：${sourceVersionLabel}` : '',
    extraInstruction ? `本次优化要求：${extraInstruction}` : '',
  ].filter(Boolean).join('\n')
}
