import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-agent-prompt-evidence-'))
process.env.DB_PATH = path.join(tempDir, 'agent-prompt-evidence.db')
const skillsDir = path.join(tempDir, 'skills')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const { buildAgentPromptSourceEvidence } = await import('../src/agents/index.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.agentConfigs).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  rmSync(skillsDir, { recursive: true, force: true })
})

function writeSkill(skillId: string, body: string) {
  const dir = path.join(skillsDir, skillId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), body, 'utf-8')
}

function seedEpisode() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Agent Evidence Test',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  return { dramaId, episodeId }
}

test('buildAgentPromptSourceEvidence reserves empty style/use fields for text agents', () => {
  const { dramaId, episodeId } = seedEpisode()

  const evidence = buildAgentPromptSourceEvidence('extractor', episodeId, dramaId, {
    userInstruction: '请提取本集资产',
  }) as any

  assert.equal(evidence.agent_type, 'extractor')
  assert.deepEqual(evidence.selected_style_rule_ids, [])
  assert.deepEqual(evidence.selected_use_rule_ids, [])
  assert.deepEqual(evidence.sources.skill.requested_skill_ids, ['extractor'])
})

test('buildAgentPromptSourceEvidence does not imply style/use selection from child skill files', () => {
  writeSkill('script_rewriter', `---
name: root
---

ROOT_SCRIPT_RULE`)
  writeSkill('script_rewriter/style/noir', `---
name: style child
enabled: true
---

UNSELECTED_SCRIPT_STYLE`)
  writeSkill('script_rewriter/use/trailer', `---
name: use child
enabled: true
---

UNSELECTED_SCRIPT_USE`)
  const { dramaId, episodeId } = seedEpisode()

  const evidence = buildAgentPromptSourceEvidence('script_rewriter', episodeId, dramaId, {
    skillsDir,
    userInstruction: '请保留冲突升级',
  }) as any

  assert.deepEqual(evidence.selected_style_rule_ids, [])
  assert.deepEqual(evidence.selected_use_rule_ids, [])
  assert.deepEqual(evidence.sources.skill.requested_skill_ids, ['script_rewriter'])
  assert.equal(evidence.sources.skill.included, true)
})
