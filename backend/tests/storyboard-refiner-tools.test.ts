import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-storyboard-refiner-tools-'))
process.env.DB_PATH = path.join(tempDir, 'storyboard-refiner-tools.db')

const { closeDb } = await import('../src/db/index.js')
const { createStoryboardTools } = await import('../src/agents/tools/storyboard-tools.js')
const { assertAgentPersistedOutput } = await import('../src/routes/agent.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

test('storyboard refiner tool scope exposes single-shot update tools only', () => {
  const tools = createStoryboardTools(1, 1, { toolScope: 'refine' } as any)

  assert.deepEqual(Object.keys(tools).sort(), ['readStoryboardContext', 'updateStoryboard'])
})

test('storyboard refiner agent is wired to refine-only storyboard tools', () => {
  const source = readFileSync(path.resolve(process.cwd(), 'src/agents/index.ts'), 'utf-8')

  assert.match(source, /case 'storyboard_refiner': tools = createStoryboardTools\(episodeId, dramaId, \{ \.\.\.options, toolScope: 'refine' \}\); break/)
})

test('storyboard refiner route records prompt source evidence', () => {
  const source = readFileSync(path.resolve(process.cwd(), 'src/routes/agent.ts'), 'utf-8')
  const evidenceSet = source.match(/const PROMPT_SOURCE_EVIDENCE_AGENT_TYPES = new Set\(\[([\s\S]*?)\]\)/)?.[1] || ''

  assert.match(evidenceSet, /'storyboard_refiner'/)
})

test('storyboard refiner output must actually update the target shot', () => {
  assert.throws(() => {
    assertAgentPersistedOutput({
      agentType: 'storyboard_refiner',
      episodeId: 1,
      toolCalls: [{ toolName: 'read_storyboard_context' }],
      toolResults: [],
      result: {},
    })
  }, /AI 微调没有调用更新镜头工具/)

  assert.throws(() => {
    assertAgentPersistedOutput({
      agentType: 'storyboard_refiner',
      episodeId: 1,
      toolCalls: [{ toolName: 'update_storyboard' }],
      toolResults: [],
      result: {},
    })
  }, /AI 微调没有完成镜头更新/)

  for (const result of [undefined, null, '', 'null']) {
    assert.throws(() => {
      assertAgentPersistedOutput({
        agentType: 'storyboard_refiner',
        episodeId: 1,
        toolCalls: [{ toolName: 'update_storyboard' }],
        toolResults: [{
          toolName: 'update_storyboard',
          result,
        } as any],
        result: {},
      })
    }, /AI 微调没有完成镜头更新/)
  }

  assert.throws(() => {
    assertAgentPersistedOutput({
      agentType: 'storyboard_refiner',
      episodeId: 1,
      toolCalls: [{ toolName: 'update_storyboard' }],
      toolResults: [{
        toolName: 'update_storyboard',
        result: JSON.stringify({ error: 'Storyboard 999 not found' }),
      } as any],
      result: {},
    })
  }, /Storyboard 999 not found/)

  assert.doesNotThrow(() => {
    assertAgentPersistedOutput({
      agentType: 'storyboard_refiner',
      episodeId: 1,
      toolCalls: [{ toolName: 'update_storyboard' }],
      toolResults: [{
        toolName: 'update_storyboard',
        result: JSON.stringify({ message: 'Storyboard 1 updated' }),
      } as any],
      result: {},
    })
  })
})
