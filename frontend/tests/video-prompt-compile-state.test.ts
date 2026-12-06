import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyLatestCompileState,
  createVideoPromptEditorState,
  setCompilePendingPhase,
} from '../app/composables/workbench/videoPromptCompileState.ts'

test('empty editor syncs latest completed prompt into the editor state', async () => {
  const editor = createVideoPromptEditorState()
  const latest = {
    status: 'completed',
    result: {
      prompt: '最新 Prompt',
      evidence: {
        compile_timestamp: '2026-06-16T08:00:00.000Z',
      },
    },
  }

  const savedPrompts: string[] = []
  const outcome = await applyLatestCompileState(editor, latest, async (prompt) => {
    savedPrompts.push(prompt)
    return `${prompt}（已保存）`
  })

  assert.equal(outcome, 'completed')
  assert.equal(editor.prompt, '最新 Prompt（已保存）')
  assert.equal(editor.originalPrompt, '最新 Prompt（已保存）')
  assert.equal(editor.lastCompiledPrompt, '最新 Prompt（已保存）')
  assert.equal(editor.compileStatus, 'completed')
  assert.equal(editor.compilePendingLabel, '')
  assert.deepEqual(savedPrompts, ['最新 Prompt'])
})

test('pending compile state exposes a human-readable phase label', () => {
  const editor = createVideoPromptEditorState()

  setCompilePendingPhase(editor, 'story_context')
  assert.equal(editor.compileStatus, 'pending')
  assert.equal(editor.compilePendingLabel, '正在补齐剧情说明...')

  setCompilePendingPhase(editor, 'compile')
  assert.equal(editor.compileStatus, 'pending')
  assert.equal(editor.compilePendingLabel, '正在生成视频 Prompt...')
})
