import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-script-rewrite-'))
process.env.DB_PATH = path.join(tempDir, 'script-rewrite.db')
const skillsDir = path.join(tempDir, 'skills')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { runScriptRewriteDirect } = await import('../src/services/script-rewrite.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  db.delete(schema.agentConfigs).run()
  db.delete(schema.aiServiceConfigs).run()
})

function seedEpisode(content = 'Laila走进广场。Laila(VO): 我想杀一个人。') {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '改写测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    content,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Stub Text',
    baseUrl: 'https://text.example.com/v1',
    apiKey: 'test-key',
    model: JSON.stringify(['stub-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return { dramaId, episodeId }
}

function writeSkill(skillId: string, body: string) {
  const dir = path.join(skillsDir, skillId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), body, 'utf-8')
}

test('runScriptRewriteDirect saves rewritten script without requiring streaming tool calls', async () => {
  const { dramaId, episodeId } = seedEpisode()
  let promptSeen = ''

  const result = await runScriptRewriteDirect({
    dramaId,
    episodeId,
    instructions: '保留旁白语义',
    generateText: async ({ prompt, model, maxTokens }) => {
      promptSeen = prompt
      assert.equal(model, 'stub-text')
      assert.ok(maxTokens >= 12000)
      return '## S01 | 外景 · 下城广场 | 清晨\n\nLaila走进广场。\n\n旁白：我想杀一个人。'
    },
  })

  assert.match(promptSeen, /保留旁白语义/)
  assert.match(promptSeen, /Laila\(VO\)/)
  assert.equal(result.type, 'done')
  assert.equal(result.promptSourceEvidence.agent_type, 'script_rewriter')
  assert.equal((result.promptSourceEvidence.sources as any).system_prompt.source, 'default_system_prompt')
  assert.equal((result.promptSourceEvidence.sources as any).user_instruction.included, true)
  assert.equal(result.promptSourceEvidence.final_prompt_length, promptSeen.length)
  assert.ok(result.toolCalls.some(item => item.toolName === 'save_script'))
  assert.ok(result.toolResults.some(item => item.toolName === 'save_script'))

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.match(episode.scriptContent || '', /## S01/)
  assert.match(episode.scriptContent || '', /旁白：我想杀一个人/)
})

test('runScriptRewriteDirect rejects episodes without raw or rewritten content', async () => {
  const { dramaId, episodeId } = seedEpisode('')

  await assert.rejects(
    () => runScriptRewriteDirect({
      dramaId,
      episodeId,
      generateText: async () => '不应调用',
    }),
    /no content to rewrite/,
  )
})

test('runScriptRewriteDirect prompt includes system prompt, Skill and runtime language rule', async () => {
  writeSkill('script_rewriter', `---
name: script rewrite skill
---

# Script Rewrite Skill

必须保留 VO 语义。`)
  const { dramaId, episodeId } = seedEpisode()
  db.update(schema.dramas).set({ language: 'en', updatedAt: now() })
    .where(eq(schema.dramas.id, dramaId))
    .run()
  db.insert(schema.agentConfigs).values({
    agentType: 'script_rewriter',
    name: 'Script Rewriter Test',
    model: 'agent-model',
    systemPrompt: '系统提示：按项目规范改写。',
    temperature: 0.4,
    maxTokens: 2048,
    maxIterations: 10,
    isActive: true,
    createdAt: now(),
    updatedAt: now(),
  }).run()

  let promptSeen = ''
  let temperatureSeen = 0
  let maxTokensSeen = 0
  let modelSeen = ''
  await runScriptRewriteDirect({
    dramaId,
    episodeId,
    instructions: '用户要求：保留紧张语气。',
    skillsDir,
    generateText: async ({ prompt, model, temperature, maxTokens }) => {
      promptSeen = prompt
      modelSeen = model
      temperatureSeen = temperature
      maxTokensSeen = maxTokens
      return '## S01 | 外景 · 下城广场 | 清晨\n\nLaila走进广场。\n\n旁白：我想杀一个人。'
    },
  })

  assert.ok(promptSeen.indexOf('系统提示：按项目规范改写。') < promptSeen.indexOf('必须保留 VO 语义。'))
  assert.ok(promptSeen.indexOf('必须保留 VO 语义。') < promptSeen.indexOf('项目对白/TTS 语言：English'))
  assert.ok(promptSeen.indexOf('项目对白/TTS 语言：English') < promptSeen.indexOf('用户要求：保留紧张语气。'))
  assert.match(promptSeen, /Only dialogue, narration, voice-over/)
  assert.match(promptSeen, /Laila\(VO\)/)
  assert.equal(modelSeen, 'agent-model')
  assert.equal(temperatureSeen, 0.4)
  assert.equal(maxTokensSeen, 2048)

  const result = await runScriptRewriteDirect({
    dramaId,
    episodeId,
    instructions: '用户要求：保留紧张语气。',
    skillsDir,
    generateText: async () => '## S01 | 外景 · 下城广场 | 清晨\n\nLaila走进广场。',
  })

  const sources = result.promptSourceEvidence.sources as any
  assert.equal(sources.system_prompt.source, 'agent_config_system_prompt')
  assert.equal(sources.skill.included, true)
  assert.deepEqual(sources.skill.requested_skill_ids, ['script_rewriter'])
  assert.equal(sources.runtime_rules.included, true)
  assert.equal(sources.runtime_rules.sections.spoken_language_rule, true)
  assert.equal(sources.user_instruction.included, true)
})
