type EpisodeLike = Record<string, any>
type GovernanceStageLike = Record<string, any>

const COMPLETED_STAGE_LABELS: Record<string, string> = {
  raw_content: '已导入原稿',
  script_rewrite: '已完成剧本',
  extract_assets: '已提取资产',
  voice_assignment: '已完成音色',
  storyboard: '已完成分镜',
  dubbing: '已完成配音',
  shot_frames: '已有故事板图',
  video_generation: '已有视频',
  compose: '已完成合成',
  merge: '已成片',
}

function hasScript(ep: EpisodeLike) {
  return !!(ep?.script_content || ep?.scriptContent)
}

function hasRaw(ep: EpisodeLike) {
  return !!(ep?.content || ep?.full_script_content || ep?.fullScriptContent)
}

function governanceStages(ep: EpisodeLike): GovernanceStageLike[] {
  return Array.isArray(ep?.governance?.stages) ? ep.governance.stages : []
}

function latestCompletedMilestone(ep: EpisodeLike) {
  const stages = governanceStages(ep)
  for (let i = stages.length - 1; i >= 0; i -= 1) {
    const stage = stages[i]
    const stageType = String(stage?.stage_type || stage?.stageType || '')
    if (stage?.status !== 'completed') continue
    const label = COMPLETED_STAGE_LABELS[stageType]
    if (label) return { stageType, label }
  }
  return null
}

export function episodeQueueStatus(ep: EpisodeLike) {
  return String(ep?.governance?.queue?.status || '').trim()
}

export function isEpisodeFailed(ep: EpisodeLike) {
  return ep?.governance?.episode_status === 'failed'
    || governanceStages(ep).some(stage => stage?.status === 'failed')
}

export function failedStageLabel(ep: EpisodeLike) {
  const failed = governanceStages(ep).find(stage => stage?.status === 'failed')
  return failed?.stage_label || failed?.stageLabel || ep?.governance?.current_stage_label || ep?.governance?.currentStageLabel || ''
}

export function hasRunnableEpisodeStage(ep: EpisodeLike) {
  if (!(hasRaw(ep) || hasScript(ep))) return false
  if (ep?.governance?.episode_status === 'completed') return false
  return !!(ep?.governance?.current_stage || ep?.governance?.currentStage)
}

export function needsEpisodeAction(ep: EpisodeLike) {
  return isEpisodeFailed(ep)
    || ep?.governance?.episode_status === 'paused'
    || ep?.status === 'paused'
    || !hasRaw(ep)
    || (hasRaw(ep) && !hasScript(ep) && !latestCompletedMilestone(ep))
    || hasRunnableEpisodeStage(ep)
}

export function episodeStatusText(ep: EpisodeLike, governanceReady: boolean) {
  if (!governanceReady) return hasScript(ep) ? '已完成剧本 / 状态加载中' : (hasRaw(ep) ? '已导入原稿 / 状态加载中' : '待导入内容')
  if (isEpisodeFailed(ep)) return '执行失败'
  if (episodeQueueStatus(ep) === 'running') return '执行中'
  if (episodeQueueStatus(ep) === 'waiting') return '等待排队'
  if (ep?.governance?.episode_status === 'paused' || ep?.status === 'paused') return '已暂停'
  if (ep?.governance?.episode_status === 'completed') return '已完成制作'

  const currentStageLabel = ep?.governance?.current_stage_label || ep?.governance?.currentStageLabel || ''
  if (currentStageLabel) {
    const base = latestCompletedMilestone(ep)?.label || (hasScript(ep) ? '已完成剧本' : (hasRaw(ep) ? '已导入原稿' : '待导入内容'))
    return `${base} / 待${currentStageLabel}`
  }

  if (hasScript(ep)) return '已完成剧本'
  if (hasRaw(ep)) return '已导入原稿 / 待 AI 改写'
  return '待导入内容'
}

export function episodeStatusTone(ep: EpisodeLike, governanceReady: boolean) {
  if (!governanceReady) return hasScript(ep) ? 'dot-ready' : (hasRaw(ep) ? 'dot-imported' : 'dot-pending')
  if (isEpisodeFailed(ep)) return 'dot-failed'
  if (episodeQueueStatus(ep) === 'running') return 'dot-running'
  if (episodeQueueStatus(ep) === 'waiting') return 'dot-waiting'
  if (ep?.governance?.episode_status === 'paused' || ep?.status === 'paused') return 'dot-waiting'
  if (ep?.governance?.episode_status === 'completed') return 'dot-ready'
  if (ep?.governance?.current_stage || ep?.governance?.currentStage) return latestCompletedMilestone(ep) ? 'dot-ready' : 'dot-imported'
  if (hasScript(ep)) return 'dot-ready'
  if (hasRaw(ep)) return 'dot-imported'
  return 'dot-pending'
}

export function episodeNextStepText(ep: EpisodeLike, governanceReady: boolean) {
  if (!governanceReady) return '制作状态正在加载，可先进入单集工作台。'
  if (isEpisodeFailed(ep)) {
    const label = failedStageLabel(ep)
    return label ? `失败在「${label}」，检查配置、Prompt 或素材后可重试。` : '执行失败，检查配置、Prompt 或素材后可重试。'
  }
  if (episodeQueueStatus(ep) === 'running') return '正在后台制作，刷新后会恢复当前阶段。'
  if (episodeQueueStatus(ep) === 'waiting') return '已进入队列，轮到后会自动继续。'
  if (ep?.governance?.episode_status === 'paused' || ep?.status === 'paused') return '已暂停，进入单集工作台后可恢复。'
  if (!hasRaw(ep)) return '下一步：导入或补写本集内容。'
  if (ep?.governance?.current_stage_label || ep?.governance?.currentStageLabel) {
    return `下一步：进入工作台处理「${ep.governance.current_stage_label || ep.governance.currentStageLabel}」。`
  }
  if (!hasScript(ep)) return '下一步：进入工作台完成 AI 改写或手动保存剧本。'
  return ''
}
