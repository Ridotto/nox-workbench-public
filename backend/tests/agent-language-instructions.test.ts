import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-agent-language-'))
process.env.DB_PATH = path.join(tempDir, 'agent-language.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { buildAgentRuntimeInstructions, buildSpokenLanguageInstructions } = await import('../src/agents/index.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.episodes).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.dramas).run()
})

function seedDrama(language: 'zh' | 'en') {
  const ts = now()
  const res = db.insert(schema.dramas).values({
    title: 'Language rule test',
    language,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return Number(res.lastInsertRowid)
}

test('English project language only targets spoken and TTS-ready text', () => {
  const dramaId = seedDrama('en')

  const instruction = buildSpokenLanguageInstructions('script_rewriter', dramaId)

  assert.match(instruction, /项目对白\/TTS 语言：English/)
  assert.match(instruction, /Only dialogue, narration, voice-over/)
  assert.match(instruction, /TTS-ready spoken text/)
  assert.match(instruction, /Preserve non-spoken action description/)
  assert.match(instruction, /导入原文是什么样就尽量保持什么样/)
  assert.match(instruction, /不代表全文翻译/)
})

test('storyboard language instructions keep non-dialogue fields in source language', () => {
  const dramaId = seedDrama('en')

  const instruction = buildSpokenLanguageInstructions('storyboard_breaker', dramaId)

  assert.match(instruction, /description、action、location、image_prompt、video_prompt/)
  assert.match(instruction, /dialogue 字段里的对白\/旁白按项目对白语言输出/)
})

test('extractor does not receive spoken language rewrite instructions', () => {
  const dramaId = seedDrama('en')

  const instruction = buildSpokenLanguageInstructions('extractor', dramaId)

  assert.equal(instruction, '')
})

test('storyboard agents keep storyboard duration separate from video model minimum', () => {
  const dramaId = seedDrama('zh')
  const ts = now()
  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'Seedance UI Label',
    name: 'Seedance 4-15',
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    model: JSON.stringify(['doubao-seedance']),
    settings: JSON.stringify({
      protocol: 'volcengine',
      video_capabilities: {
        min_duration_seconds: 4,
        max_duration_seconds: 15,
      },
    }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    videoConfigId: Number(configRes.lastInsertRowid),
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const breakerInstruction = buildAgentRuntimeInstructions('storyboard_breaker', episodeId, dramaId)
  const refinerInstruction = buildAgentRuntimeInstructions('storyboard_refiner', episodeId, dramaId)

  assert.match(breakerInstruction, /分镜 duration 是创作时长/)
  assert.match(breakerInstruction, /每个分镜 duration 必须是 1-15 之间的整数秒/)
  assert.match(breakerInstruction, /片段或单镜头如何适配具体视频模型，是后续视频生成环节处理/)
  assert.match(refinerInstruction, /分镜 duration 是创作时长/)
  assert.doesNotMatch(breakerInstruction, /当前视频模型支持单镜头 4-15s/)
})
