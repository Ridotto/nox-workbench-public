import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const worktreeRoot = path.resolve(import.meta.dirname, '../..')
const reportPath = path.join(worktreeRoot, 'docs/RouteA-Phase1-Source-Chain-Validation-2026-05-22.md')
const pipelinePath = path.join(worktreeRoot, 'backend/src/services/episode-pipeline-runner.ts')

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-routea-source-chain-validation-'))
process.env.DB_PATH = path.join(tempDir, 'route-a-source-chain-validation.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')
const skillsDir = path.join(tempDir, 'skills')
process.env.SKILLS_DIR = skillsDir

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const { buildAgentPromptSourceEvidence } = await import('../src/agents/index.js')
const { buildProductionPrompt } = await import('../src/services/production-prompt-actions.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  rmSync(skillsDir, { recursive: true, force: true })
})

function writeSkill(skillId: string, body: string) {
  const dir = path.join(skillsDir, skillId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), body, 'utf-8')
}

function seedEpisodeFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Route A Source Chain Validation',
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
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    appearance: '银色短发，左眼下有细小伤疤',
    description: '刑侦顾问',
    personality: '冷静、克制',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    location: '废弃走廊',
    time: '夜',
    prompt: '昏暗顶灯，潮湿墙面，压迫感强',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const propId = Number(db.insert(schema.props).values({
    dramaId,
    name: '旧钥匙',
    type: '金属钥匙',
    description: '表面氧化，齿纹磨损明显',
    prompt: '单体展示，强调金属磨损与年代感',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardVersionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'v1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId,
    storyboardNumber: 1,
    sceneId,
    title: '门前停步',
    description: '林雨停在门前，侧身观察门锁',
    action: '抬手试探门把，余光扫向走廊尽头',
    result: '确认门后有人活动',
    atmosphere: '紧张、压抑',
    dialogue: '林雨（低声）：里面有人。',
    shotType: '中近景',
    angle: '平视',
    movement: '缓慢推进',
    location: '废弃走廊',
    time: '夜',
    duration: 5,
    imagePrompt: '角色站在旧门前，昏暗冷色灯光',
    videoPrompt: '镜头从走廊推近到门把手，角色停顿倾听',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const segmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId,
    segmentNumber: 1,
    title: '走廊逼近',
    description: '角色沿走廊前进并停在门前',
    duration: 10,
    videoPrompt: '片段已有提示：远景推进到门前停顿',
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const customRepairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId,
    title: '门把手补拍',
    description: '手指按下门把手，金属细节清晰',
    duration: 5,
    videoPrompt: '自定义补拍已有提示：门把手受力下压',
    referenceMode: 'first_last',
    firstFrameUrl: 'https://example.test/first.png',
    lastFrameUrl: 'https://example.test/last.png',
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  return {
    dramaId,
    episodeId,
    characterId,
    sceneId,
    propId,
    storyboardId,
    segmentId,
    customRepairShotId,
  }
}

test('Route A source-chain validation anchors mandatory evidence, unified video action, pipeline usage, and blocked report', () => {
  writeSkill('script_rewriter', '# script rewriter')
  writeSkill('extractor', '# extractor')
  writeSkill('storyboard_breaker', '# storyboard breaker')
  writeSkill('storyboard_refiner', '# storyboard refiner')
  writeSkill('character_image', '# character image')
  writeSkill('scene_image', '# scene image')
  writeSkill('prop_image', '# prop image')
  writeSkill('storyboard_image', '# storyboard image')
  writeSkill('video_prompt', '# video prompt')

  const fixture = seedEpisodeFixture()

  for (const agentType of ['script_rewriter', 'extractor', 'storyboard_breaker', 'storyboard_refiner'] as const) {
    const evidence = buildAgentPromptSourceEvidence(agentType, fixture.episodeId, fixture.dramaId, {
      skillsDir,
      userInstruction: `validate ${agentType}`,
    }) as any
    assert.equal(evidence.agent_type, agentType)
    assert.deepEqual(evidence.sources.skill.requested_skill_ids, [agentType])
    assert.deepEqual(evidence.selected_style_rule_ids, [])
    assert.deepEqual(evidence.selected_use_rule_ids, [])
  }

  const characterPrompt = buildProductionPrompt({
    action: 'character_image',
    dramaId: fixture.dramaId,
    input: {
      character: {
        id: fixture.characterId,
        name: '林雨',
        appearance: '银色短发，左眼下有细小伤疤',
        description: '刑侦顾问',
        personality: '冷静、克制',
      },
    },
    skillsDir,
  }).promptSourceEvidence
  assert.equal(characterPrompt.production_action, 'character_image')
  assert.equal(characterPrompt.primary_rule_id, 'character_image')
  assert.deepEqual(characterPrompt.selected_style_rule_ids, [])
  assert.deepEqual(characterPrompt.selected_use_rule_ids, [])

  const scenePrompt = buildProductionPrompt({
    action: 'scene_image',
    dramaId: fixture.dramaId,
    input: {
      scene: {
        id: fixture.sceneId,
        location: '废弃走廊',
        time: '夜',
        prompt: '昏暗顶灯，潮湿墙面，压迫感强',
      },
    },
    skillsDir,
  }).promptSourceEvidence
  assert.equal(scenePrompt.production_action, 'scene_image')
  assert.equal(scenePrompt.primary_rule_id, 'scene_image')
  assert.deepEqual(scenePrompt.selected_style_rule_ids, [])
  assert.deepEqual(scenePrompt.selected_use_rule_ids, [])

  const propPrompt = buildProductionPrompt({
    action: 'prop_image',
    dramaId: fixture.dramaId,
    input: {
      prop: {
        id: fixture.propId,
        name: '旧钥匙',
        type: '金属钥匙',
        description: '表面氧化，齿纹磨损明显',
        prompt: '单体展示，强调金属磨损与年代感',
      },
    },
    skillsDir,
  }).promptSourceEvidence
  assert.equal(propPrompt.production_action, 'prop_image')
  assert.equal(propPrompt.primary_rule_id, 'prop_image')
  assert.deepEqual(propPrompt.selected_style_rule_ids, [])
  assert.deepEqual(propPrompt.selected_use_rule_ids, [])

  const storyboardImagePrompt = buildProductionPrompt({
    action: 'storyboard_image',
    dramaId: fixture.dramaId,
    input: {
      storyboardId: fixture.storyboardId,
      frameType: 'storyboard_3x3',
    },
    skillsDir,
  }).promptSourceEvidence
  assert.equal(storyboardImagePrompt.production_action, 'storyboard_image')
  assert.equal(storyboardImagePrompt.primary_rule_id, 'storyboard_image')
  assert.deepEqual(storyboardImagePrompt.selected_style_rule_ids, [])
  assert.deepEqual(storyboardImagePrompt.selected_use_rule_ids, [])

  for (const input of [
    { storyboardId: fixture.storyboardId },
    { segmentId: fixture.segmentId, targetType: 'segment' },
    { customRepairShotId: fixture.customRepairShotId, targetType: 'custom_shot_repair' },
  ]) {
    const videoPrompt = buildProductionPrompt({
      action: 'video_prompt',
      dramaId: fixture.dramaId,
      input,
      skillsDir,
    }).promptSourceEvidence
    assert.equal(videoPrompt.production_action, 'video_prompt')
    assert.equal(videoPrompt.primary_rule_id, 'video_prompt')
    assert.deepEqual(videoPrompt.selected_style_rule_ids, [])
    assert.deepEqual(videoPrompt.selected_use_rule_ids, [])
  }

  const pipelineSource = readFileSync(pipelinePath, 'utf-8')
  assert.match(
    pipelineSource,
    /buildProductionPrompt\(\{\s*[\s\S]*?action:\s*'storyboard_image'/,
  )
  assert.match(
    pipelineSource,
    /buildProductionPrompt\(\{\s*[\s\S]*?action:\s*'video_prompt'/,
  )

  assert.equal(existsSync(reportPath), true, 'validation report must exist')
  const report = readFileSync(reportPath, 'utf-8')
  for (const checklistItem of [
    '1. 剧本改写',
    '2. 资产提取',
    '3. 角色图生成',
    '4. 场景图生成',
    '5. 道具图生成',
    '6. 分镜拆解',
    '7. 故事板图生成',
    '8. 视频 Prompt 生成',
    '9. 视频生成',
    '10. TTS',
    '11. 单镜头合成',
    '12. 整集合并',
  ]) {
    assert.match(report, new RegExp(checklistItem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  assert.match(report, /真实外部媒体生成未跑|blocked/i)
  assert.match(report, /当前分支同时包含 Plan A 和 Plan B 的已完成实现/)
  assert.match(report, /Plan C 本身只新增验证测试和收口报告/)
  assert.match(report, /backend\/tests\/route-a-source-chain-validation\.test\.ts/)
  assert.match(report, /Route A Phase 1 Source-Chain Validation/)
  assert.match(report, /本分支还携带进入实现前整理出的 planning artifacts/)
  assert.match(report, /writing-plans 产物来自进入实现前的计划整理/)
})
