import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-stage-coverage-meta-'))
process.env.DB_PATH = path.join(tempDir, 'stage-coverage-meta.db')

const { closeDb } = await import('../src/db/index.js')
const { EPISODE_STAGE_ORDER } = await import('../src/services/pipeline-governance.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

const STAGE_INDEX_ROWS = {
  raw_content: '剧本导入 / 拆集',
  script_rewrite: '剧本改写',
  extract_assets: '资产提取',
  voice_assignment: '模型配置 / provider',
  storyboard: '分镜版本 / 锁定',
  dubbing: '合成 / 合并 / 导出',
  shot_frames: '图片生成',
  video_generation: '视频生成',
  compose: '合成 / 合并 / 导出',
  merge: '合成 / 合并 / 导出',
}

test('接管索引 covers every production stage code used by pipeline governance', () => {
  const takeoverIndex = readFileSync(
    new URL('../../docs/接管索引.md', import.meta.url),
    'utf8',
  )

  assert.deepEqual(Object.keys(STAGE_INDEX_ROWS), [...EPISODE_STAGE_ORDER])
  for (const [stageCode, matrixRow] of Object.entries(STAGE_INDEX_ROWS)) {
    assert.match(takeoverIndex, new RegExp(`\\| \`${stageCode}\` \\| ${escapeRegExp(matrixRow)} \\|`))
  }
})

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
