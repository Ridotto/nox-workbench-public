import test from 'node:test'
import assert from 'node:assert/strict'
import {
  episodeNextStepText,
  episodeStatusText,
  episodeStatusTone,
  hasRunnableEpisodeStage,
  needsEpisodeAction,
} from '../app/composables/drama/episodeCardStatus.ts'

const storyboardedEpisode = {
  content: '原始剧本',
  script_content: '',
  governance: {
    episode_status: 'draft',
    current_stage: 'shot_frames',
    current_stage_label: '故事板图',
    stages: [
      { stage_type: 'raw_content', stage_label: '原始内容', status: 'completed' },
      { stage_type: 'script_rewrite', stage_label: 'AI 改写', status: 'skipped' },
      { stage_type: 'extract_assets', stage_label: '提取角色/场景/道具', status: 'completed' },
      { stage_type: 'voice_assignment', stage_label: '角色音色', status: 'completed' },
      { stage_type: 'storyboard', stage_label: '分镜拆解', status: 'completed' },
      { stage_type: 'shot_frames', stage_label: '故事板图', status: 'pending' },
    ],
  },
}

test('episode cards use governance progress when script rewrite was skipped', () => {
  assert.equal(episodeStatusText(storyboardedEpisode, true), '已完成分镜 / 待故事板图')
  assert.equal(episodeStatusTone(storyboardedEpisode, true), 'dot-ready')
  assert.equal(episodeNextStepText(storyboardedEpisode, true), '下一步：进入工作台处理「故事板图」。')
  assert.equal(hasRunnableEpisodeStage(storyboardedEpisode), true)
  assert.equal(needsEpisodeAction(storyboardedEpisode), true)
})

test('episode cards keep old loading and raw-content fallback before governance arrives', () => {
  assert.equal(episodeStatusText({ content: '原始剧本' }, false), '已导入原稿 / 状态加载中')
  assert.equal(episodeNextStepText({ content: '原始剧本' }, false), '制作状态正在加载，可先进入单集工作台。')
  assert.equal(episodeStatusText({ content: '原始剧本' }, true), '已导入原稿 / 待 AI 改写')
  assert.equal(needsEpisodeAction({ content: '原始剧本' }), true)
})

test('episode cards prioritize failures over normal governance progress', () => {
  const failedEpisode = {
    ...storyboardedEpisode,
    governance: {
      ...storyboardedEpisode.governance,
      episode_status: 'failed',
      stages: [
        ...storyboardedEpisode.governance.stages,
        { stage_type: 'shot_frames', stage_label: '故事板图', status: 'failed' },
      ],
    },
  }

  assert.equal(episodeStatusText(failedEpisode, true), '执行失败')
  assert.equal(episodeNextStepText(failedEpisode, true), '失败在「故事板图」，检查配置、Prompt 或素材后可重试。')
  assert.equal(needsEpisodeAction(failedEpisode), true)
})
