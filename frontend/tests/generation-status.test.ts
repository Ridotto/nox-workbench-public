import test from 'node:test'
import assert from 'node:assert/strict'
import {
  generationFailureMessage,
  isGenerationCompleted,
  isGenerationFailed,
  isGenerationPending,
  isStoryboardImageFrameGeneration,
  normalizeGenerationStatus,
  resolveTerminalMediaPath,
} from '../app/composables/workbench/generationStatus.ts'

test('normalizes common generation statuses', () => {
  assert.equal(normalizeGenerationStatus('processing'), 'pending')
  assert.equal(normalizeGenerationStatus('queued'), 'pending')
  assert.equal(normalizeGenerationStatus('waiting'), 'pending')
  assert.equal(normalizeGenerationStatus('running'), 'pending')
  assert.equal(normalizeGenerationStatus('completed'), 'completed')
  assert.equal(normalizeGenerationStatus('done'), 'completed')
  assert.equal(normalizeGenerationStatus('success'), 'completed')
  assert.equal(normalizeGenerationStatus('failed'), 'failed')
  assert.equal(normalizeGenerationStatus('error'), 'failed')
  assert.equal(normalizeGenerationStatus('superseded'), 'superseded')
})

test('normalizes namespaced compose and stage statuses', () => {
  assert.equal(normalizeGenerationStatus('compose_processing'), 'pending')
  assert.equal(normalizeGenerationStatus('compose_completed'), 'completed')
  assert.equal(normalizeGenerationStatus('compose_failed'), 'failed')
  assert.equal(normalizeGenerationStatus('stage-pending'), 'pending')
  assert.equal(normalizeGenerationStatus('video_in_progress'), 'pending')
  assert.equal(normalizeGenerationStatus('merge_succeeded'), 'completed')
})

test('treats empty and unknown statuses as idle', () => {
  assert.equal(normalizeGenerationStatus(''), 'idle')
  assert.equal(normalizeGenerationStatus(null), 'idle')
  assert.equal(normalizeGenerationStatus(undefined), 'idle')
  assert.equal(normalizeGenerationStatus('manual_review'), 'idle')
})

test('exposes status predicates and default failure messages', () => {
  assert.equal(isGenerationPending('compose_processing'), true)
  assert.equal(isGenerationCompleted('compose_completed'), true)
  assert.equal(isGenerationFailed('compose_failed'), true)
  assert.equal(generationFailureMessage({ status: 'failed' }, '图片生成失败'), '图片生成失败')
  assert.equal(generationFailureMessage({ error_msg: ' provider failed ' }, '图片生成失败'), 'provider failed')
})

test('falls back to latest completed media only when current and selected are empty', () => {
  assert.equal(resolveTerminalMediaPath({
    currentPath: '',
    selectedGenerationId: 0,
    selectedPath: '',
    latestCompletedPath: 'static/images/generated.jpeg',
  }), 'static/images/generated.jpeg')

  assert.equal(resolveTerminalMediaPath({
    currentPath: 'static/images/current.jpeg',
    selectedGenerationId: 0,
    selectedPath: '',
    latestCompletedPath: 'static/images/generated.jpeg',
  }), 'static/images/current.jpeg')

  assert.equal(resolveTerminalMediaPath({
    currentPath: '',
    selectedGenerationId: 42,
    selectedPath: '',
    latestCompletedPath: 'static/images/generated.jpeg',
  }), 'static/images/generated.jpeg')

  assert.equal(resolveTerminalMediaPath({
    currentPath: 'static/images/current.jpeg',
    selectedGenerationId: 42,
    selectedPath: 'static/images/selected.jpeg',
    latestCompletedPath: 'static/images/generated.jpeg',
    preferSelected: true,
  }), 'static/images/selected.jpeg')
})

test('recognizes only storyboard image frame generation rows', () => {
  assert.equal(isStoryboardImageFrameGeneration({ frame_type: 'storyboard_3x3' }), true)
  assert.equal(isStoryboardImageFrameGeneration({ frameType: 'storyboard_4x4' }), true)
  assert.equal(isStoryboardImageFrameGeneration({ frame_type: '' }), true)
  assert.equal(isStoryboardImageFrameGeneration({}), true)
  assert.equal(isStoryboardImageFrameGeneration({ frame_type: 'first_frame' }), false)
  assert.equal(isStoryboardImageFrameGeneration({ frame_type: 'cell_edit:1:3x3:0' }), false)
  assert.equal(isStoryboardImageFrameGeneration({ frameType: 'prompt_reference:12' }), false)
})
