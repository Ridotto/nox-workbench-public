import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-production-prompts-'))
process.env.DB_PATH = path.join(tempDir, 'production-prompts.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')
const skillsDir = path.join(tempDir, 'skills')
process.env.SKILLS_DIR = skillsDir

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const { buildProductionPrompt } = await import('../src/services/production-prompt-actions.js')
const { generateImage } = await import('../src/services/image-generation.js')
const { generateVideo } = await import('../src/services/video-generation.js')
const imagesRoute = (await import('../src/routes/images.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  rmSync(skillsDir, { recursive: true, force: true })
})

function writeSkill(skillId: string, body: string) {
  const dir = path.join(skillsDir, skillId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), body, 'utf-8')
}

function assertCleanVideoProviderPrompt(prompt: string) {
  assert.match(prompt, /^风格：/)
  assert.match(prompt, /\n\n镜头 1：/)
  assert.match(prompt, /时长：/)
  assert.match(prompt, /画面：/)
  assert.doesNotMatch(prompt, /^Style: live-action cinematic drama/m)
  assert.doesNotMatch(prompt, /^Shot 1:/m)
  assert.doesNotMatch(prompt, /^Scene:/m)
  assert.doesNotMatch(prompt, /^Dialogue:/m)
  assert.doesNotMatch(prompt, /^SFX:/m)
  assert.doesNotMatch(prompt, /生产动作：/)
  assert.doesNotMatch(prompt, /【本环节 Skill 规则】/)
  assert.doesNotMatch(prompt, /【结构化输入】/)
  assert.doesNotMatch(prompt, /```/)
}

function seedMediaConfigFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '生产动作提示词测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const imageConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image',
    provider: 'openai',
    name: 'Stub Image',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-image']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const videoConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'minimax',
    name: 'Stub Video',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-video']),
    settings: JSON.stringify({ protocol: 'minimax' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    imageConfigId,
    videoConfigId,
    status: 'draft',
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
    title: '测试镜头',
    description: '角色转身看向门口',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const segmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId,
    segmentNumber: 1,
    title: '测试片段',
    description: '角色穿过走廊，停在门前',
    duration: 10,
    videoPrompt: '片段已有提示：从远景推到近景',
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const customRepairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId,
    title: '手部特写补拍',
    description: '手指按下门把手',
    videoPrompt: '自定义补拍已有提示：手部动作清晰',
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
    imageConfigId,
    videoConfigId,
    storyboardId,
    storyboardVersionId,
    segmentId,
    customRepairShotId,
  }
}

test('production prompt includes enabled Skill, structured input, template and user override', () => {
  writeSkill('character_image', `---
name: character image rule
---

# Character Image Rule

ROUTEA_CHARACTER_RULE: 角色图必须锁定面部特征、发型、服装和气质，避免随机换脸。`)

  const result = buildProductionPrompt({
    action: 'character_image',
    dramaId: 1,
    provider: 'openai',
    skillsDir,
    input: {
      character: {
        id: 7,
        name: '林雨',
        appearance: '银色短发，左眼下有细小伤疤',
        description: '刑侦顾问',
        personality: '冷静、克制',
      },
    },
    userOverride: '保持左眼伤疤清晰可见',
  })

  assert.match(result.finalPrompt, /ROUTEA_CHARACTER_RULE/)
  assert.match(result.finalPrompt, /林雨/)
  assert.match(result.finalPrompt, /银色短发/)
  assert.match(result.finalPrompt, /保持左眼伤疤清晰可见/)
  assert.equal(result.promptSourceEvidence.schema_version, 'routea_core_prompt_source_v1')
  assert.equal(result.promptSourceEvidence.production_action, 'character_image')
  assert.equal(result.promptSourceEvidence.primary_rule_id, 'character_image')
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['character_image'])
  assert.equal(result.promptSourceEvidence.final_prompt_saved, true)
  assert.equal(result.promptSourceEvidence.final_prompt_field, 'prompt')
  assert.deepEqual((result.promptSourceEvidence as any).selected_style_rule_ids, [])
  assert.deepEqual((result.promptSourceEvidence as any).selected_use_rule_ids, [])
  assert.equal((result.promptSourceEvidence.sources as any).skill.included, true)
  assert.equal((result.promptSourceEvidence.sources as any).structured_input.entity_type, 'character')
  assert.equal((result.promptSourceEvidence.sources as any).structured_input.entity_id, 7)
  assert.equal((result.promptSourceEvidence.sources as any).template.template_type, 'character_image')
  assert.equal((result.promptSourceEvidence.sources as any).user_override.included, true)
})

test('production prompt reserves empty style/use evidence, keeps ordinary child rules, and ignores unselected style/use child rules', () => {
  writeSkill('character_image', `---
name: character image root
---

ROOT_CHARACTER_RULE`)
  writeSkill('character_image/continuity', `---
name: ordinary child
enabled: true
---

ORDINARY_CHILD_RULE`)
  writeSkill('character_image/continuity/style/cinematic', `---
name: nested style child
enabled: true
---

NESTED_UNSELECTED_STYLE_RULE`)
  writeSkill('character_image/continuity/use/poster', `---
name: nested use child
enabled: true
---

NESTED_UNSELECTED_USE_RULE`)
  writeSkill('character_image/style/cinematic', `---
name: style child
enabled: true
---

UNSELECTED_STYLE_RULE`)
  writeSkill('character_image/use/poster', `---
name: use child
enabled: true
---

UNSELECTED_USE_RULE`)

  const result = buildProductionPrompt({
    action: 'character_image',
    dramaId: 1,
    provider: 'openai',
    skillsDir,
    input: {
      character: {
        id: 8,
        name: '周沉',
        appearance: '黑色风衣，面部冷峻',
        description: '卧底警员',
        personality: '克制、警觉',
      },
    },
  })

  assert.match(result.finalPrompt, /ROOT_CHARACTER_RULE/)
  assert.match(result.finalPrompt, /ORDINARY_CHILD_RULE/)
  assert.doesNotMatch(result.finalPrompt, /NESTED_UNSELECTED_STYLE_RULE/)
  assert.doesNotMatch(result.finalPrompt, /NESTED_UNSELECTED_USE_RULE/)
  assert.doesNotMatch(result.finalPrompt, /UNSELECTED_STYLE_RULE/)
  assert.doesNotMatch(result.finalPrompt, /UNSELECTED_USE_RULE/)
  assert.deepEqual((result.promptSourceEvidence as any).selected_style_rule_ids, [])
  assert.deepEqual((result.promptSourceEvidence as any).selected_use_rule_ids, [])
	  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['character_image', 'character_image/continuity'])
	  assert.deepEqual((result.promptSourceEvidence.sources as any).skill.child_rule_ids, ['character_image', 'character_image/continuity'])
	})

test('repo character_image recut uses three-view baseline and excludes future reference modes', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const result = buildProductionPrompt({
    action: 'character_image',
    dramaId: 1,
    provider: 'openai',
    skillsDir: repoSkillsDir,
    input: {
      character: {
        id: 301,
        name: '林霄',
        appearance: '二十岁出头，黑色短发，身形清瘦，左眉有浅疤',
        description: '隐忍的年轻调查员',
        personality: '冷静、敏锐、克制',
      },
    },
  })

  assert.match(result.finalPrompt, /CHARACTER THREE-VIEW GENERATION TASK/)
  assert.match(result.finalPrompt, /front view, side view, and back view/)
  assert.match(result.finalPrompt, /Full body standing pose/)
  assert.match(result.finalPrompt, /CONSISTENT CHARACTER DESIGN - All three views must show the SAME character/)
  assert.match(result.finalPrompt, /DSLR quality, sharp focus, realistic skin texture, visible pores/)
  assert.match(result.finalPrompt, /natural fabric folds, detailed clothing materials/)
  assert.match(result.finalPrompt, /Existing reference image details override generic assumptions/)
  assert.match(result.finalPrompt, /角色基准三视图/)
  assert.doesNotMatch(result.finalPrompt, /Character facial expressions reference sheet/)
  assert.doesNotMatch(result.finalPrompt, /3x3 grid layout showing 9 different facial expressions/)
  assert.doesNotMatch(result.finalPrompt, /角色造型\/状态变体参考资产/)
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['character_image'])
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /Character facial expressions reference sheet/)
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /3x3 grid layout showing 9 different facial expressions/)
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /角色造型\/状态变体参考资产/)
})

test('repo prop_image recut uses single-prop reference guidance and excludes item planning', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const result = buildProductionPrompt({
    action: 'prop_image',
    dramaId: 1,
    provider: 'openai',
    skillsDir: repoSkillsDir,
    input: {
      prop: {
        id: 401,
        name: '死神之眼徽章',
        type: '核心道具',
        description: '黑色金属徽章，雕刻骷髅图案，是家族传承信物',
        prompt: 'black metal badge, skull engraving, worn edges',
      },
    },
  })

  assert.match(result.finalPrompt, /单体道具参考图/)
  assert.match(result.finalPrompt, /product photography \/ prop reference sheet/)
  assert.match(result.finalPrompt, /材质、形状、比例、功能、年代感和剧情作用/)
  assert.match(result.finalPrompt, /不生成人物、手持动作、角色穿戴效果或大场景叙事画面/)
  assert.match(result.finalPrompt, /不生成可读文字、说明标签、字幕、logo、UI、水印/)
  assert.match(result.finalPrompt, /死神之眼徽章/)
  assert.match(result.finalPrompt, /black metal badge, skull engraving, worn edges/)
  assert.doesNotMatch(result.finalPrompt, /物品数量要求：\{MinItems\}-\{MaxItems\} 个关键物品/)
  assert.doesNotMatch(result.finalPrompt, /核心物品（3-5个）- 推动主线/)
  assert.doesNotMatch(result.finalPrompt, /辅助物品（5-8个）- 特定章节使用/)
  assert.doesNotMatch(result.finalPrompt, /世界物品（剩余数量）- 丰富设定/)
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['prop_image'])
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /核心物品（3-5个）- 推动主线/)
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /asset_planning/)
})

test('repo scene_image recut uses live-action scene guidance and excludes style preset placeholder', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const result = buildProductionPrompt({
    action: 'scene_image',
    dramaId: 1,
    provider: 'openai',
    skillsDir: repoSkillsDir,
    input: {
      scene: {
        id: 501,
        location: '雨夜医院走廊',
        time: '深夜',
        prompt: '冷白顶灯，潮湿地面反光，护士站在走廊尽头',
      },
    },
    userOverride: '增加压抑的真人短剧悬疑气氛，但不要出现主角正脸',
  })

  assert.match(result.finalPrompt, /真人短剧场景图提示词专家/)
  assert.match(result.finalPrompt, /live-action drama location/)
  assert.match(result.finalPrompt, /cinematic still/)
  assert.match(result.finalPrompt, /realistic production design/)
  assert.match(result.finalPrompt, /practical lighting/)
  assert.match(result.finalPrompt, /natural color grading/)
  assert.match(result.finalPrompt, /默认不要生成可识别人物或主角脸/)
  assert.match(result.finalPrompt, /允许非可读的环境标识、模糊招牌、图形化标牌/)
  assert.match(result.finalPrompt, /不硬编码画幅、固定景别或固定构图/)
  assert.match(result.finalPrompt, /雨夜医院走廊/)
  assert.match(result.finalPrompt, /深夜/)
  assert.match(result.finalPrompt, /冷白顶灯，潮湿地面反光，护士站在走廊尽头/)
  assert.match(result.finalPrompt, /增加压抑的真人短剧悬疑气氛，但不要出现主角正脸/)

  assert.doesNotMatch(result.finalPrompt, /场景风格描述词模板/)
  assert.doesNotMatch(result.finalPrompt, /风格前缀/)
  assert.doesNotMatch(result.finalPrompt, /长度：30-50个英文单词/)
  assert.doesNotMatch(result.finalPrompt, /forest, street, room/)
  assert.doesNotMatch(result.finalPrompt, /ANIME: anime style/)
  assert.doesNotMatch(result.finalPrompt, /3D: 3d render/)
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['scene_image'])
  assert.deepEqual((result.promptSourceEvidence.sources as any).skill.requested_skill_ids, ['scene_image'])
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /style_preset/)
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /场景风格描述词模板/)
})

test('disabled production Skill is not included but fallback prompt still records requested root', () => {
  writeSkill('scene_image', `---
name: disabled scene rule
enabled: false
---

ROUTEA_DISABLED_SCENE_RULE`)

  const result = buildProductionPrompt({
    action: 'scene_image',
    dramaId: 1,
    provider: 'openai',
    skillsDir,
    input: {
      scene: {
        id: 12,
        location: '雨夜巷口',
        time: '夜',
        prompt: '潮湿地面反光，冷色霓虹',
      },
    },
  })

  assert.doesNotMatch(result.finalPrompt, /ROUTEA_DISABLED_SCENE_RULE/)
  assert.match(result.finalPrompt, /雨夜巷口/)
  assert.equal((result.promptSourceEvidence.sources as any).skill.included, false)
  assert.deepEqual((result.promptSourceEvidence.sources as any).skill.requested_skill_ids, ['scene_image'])
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, [])
})

test('storyboard image prompt respects requested frame layout', () => {
  writeSkill('storyboard_image', `---
name: storyboard image layout rule
---

ROUTEA_STORYBOARD_LAYOUT_RULE`)

  const result = buildProductionPrompt({
    action: 'storyboard_image',
    dramaId: 1,
    provider: 'openai',
    skillsDir,
    input: {
      frameType: 'storyboard_3x3',
      storyboard: {
        id: 31,
        title: '追到门口',
        description: '角色从房间冲向门口',
      },
    },
  })

  assert.match(result.finalPrompt, /ROUTEA_STORYBOARD_LAYOUT_RULE/)
  assert.match(result.finalPrompt, /3x3 连续故事板图/)
  assert.match(result.finalPrompt, /exactly 9 visible panels/)
  assert.equal((result.promptSourceEvidence.sources as any).structured_input.entity_type, 'storyboard')
  assert.equal((result.promptSourceEvidence.sources as any).template.template_type, 'shot_frame')
})

test('image and video generation records store final prompt separately from source evidence', async () => {
  const { dramaId, episodeId, imageConfigId, videoConfigId, storyboardId, storyboardVersionId } = seedMediaConfigFixture()
  const imageEvidence = {
    schema_version: 'routea_core_prompt_source_v1',
    production_action: 'character_image',
    final_prompt_saved: true,
    final_prompt_field: 'prompt',
  }
  const videoEvidence = {
    schema_version: 'routea_core_prompt_source_v1',
    production_action: 'video_prompt',
    final_prompt_saved: true,
    final_prompt_field: 'prompt',
  }

  const imageGenerationId = await generateImage({
    dramaId,
    episodeId,
    prompt: 'FINAL_IMAGE_PROMPT',
    promptSourceEvidence: imageEvidence,
    configId: imageConfigId,
  })
  const videoGenerationId = await generateVideo({
    dramaId,
    episodeId,
    storyboardId,
    storyboardVersionId,
    prompt: 'FINAL_VIDEO_PROMPT',
    promptSourceEvidence: videoEvidence,
    configId: videoConfigId,
  })

  const [imageRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, imageGenerationId))
    .all()
  const [videoRecord] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, videoGenerationId))
    .all()

  assert.equal(imageRecord.prompt, 'FINAL_IMAGE_PROMPT')
  assert.equal(videoRecord.prompt, 'FINAL_VIDEO_PROMPT')
  assert.equal(JSON.parse(imageRecord.promptSourceEvidence || '{}').production_action, 'character_image')
  assert.equal(JSON.parse(videoRecord.promptSourceEvidence || '{}').production_action, 'video_prompt')
})

test('storyboard image route builds final prompt from production action while video legacy assembly stays service-only', async () => {
  writeSkill('storyboard_image', `---
name: storyboard image route rule
---

ROUTEA_STORYBOARD_IMAGE_RULE`)
  writeSkill('video_prompt', `---
name: video prompt route rule
---

ROUTEA_VIDEO_PROMPT_RULE`)
  const { dramaId, storyboardId } = seedMediaConfigFixture()

  const imageResponse = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: dramaId,
      production_action: 'storyboard_image',
      prompt: '用户补充：强调门口逆光',
    }),
  })
  assert.equal(imageResponse.status, 201)
  const imageBody = await imageResponse.json() as any
  const [imageRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, imageBody.data.id))
    .all()
  assert.match(imageRecord.prompt || '', /ROUTEA_STORYBOARD_IMAGE_RULE/)
  assert.match(imageRecord.prompt || '', /用户补充：强调门口逆光/)
  assert.equal(JSON.parse(imageRecord.promptSourceEvidence || '{}').production_action, 'storyboard_image')

  const videoResult = buildProductionPrompt({
    action: 'video_prompt',
    dramaId,
    provider: 'minimax',
    skillsDir,
    input: { storyboardId },
    userOverride: '用户补充：推镜靠近门口',
  })
  assertCleanVideoProviderPrompt(videoResult.finalPrompt)
  assert.doesNotMatch(videoResult.finalPrompt, /ROUTEA_VIDEO_PROMPT_RULE/)
  assert.match(videoResult.finalPrompt, /用户补充：推镜靠近门口/)
  assert.equal(videoResult.promptSourceEvidence.production_action, 'video_prompt')
})

test('video_prompt production action uses one shared skill across storyboard, segment and custom repair targets', () => {
  writeSkill('video_prompt', `---
name: shared video prompt route rule
---

ROUTEA_SHARED_VIDEO_PROMPT_RULE`)

  const targets = [
    buildProductionPrompt({
      action: 'video_prompt',
      dramaId: 1,
      provider: 'minimax',
      skillsDir,
      input: {
        storyboard: {
          id: 101,
          title: '普通镜头',
          description: '角色抬头看向门外',
          videoPrompt: '普通镜头已有提示',
        },
      },
    }),
    buildProductionPrompt({
      action: 'video_prompt',
      dramaId: 1,
      provider: 'minimax',
      skillsDir,
      input: {
        segment: {
          id: 102,
          title: '片段',
          description: '角色穿过走廊',
          videoPrompt: '片段已有提示',
          duration: 10,
        },
      },
    }),
    buildProductionPrompt({
      action: 'video_prompt',
      dramaId: 1,
      provider: 'minimax',
      skillsDir,
      input: {
        customRepairShot: {
          id: 103,
          title: '自定义修补镜头',
          description: '手部按下门把手',
          videoPrompt: '修补镜头已有提示',
          referenceMode: 'first_last',
        },
      },
    }),
  ]

  assert.deepEqual(targets.map(item => item.promptSourceEvidence.production_action), ['video_prompt', 'video_prompt', 'video_prompt'])
  assert.deepEqual(targets.map(item => item.promptSourceEvidence.primary_rule_id), ['video_prompt', 'video_prompt', 'video_prompt'])
  assert.deepEqual(targets.map(item => item.promptSourceEvidence.child_rule_ids), [
    ['video_prompt'],
    ['video_prompt'],
    ['video_prompt'],
  ])
  assert.deepEqual(targets.map(item => (item.promptSourceEvidence.sources as any).structured_input.entity_type), [
    'storyboard',
    'segment',
    'custom_repair_shot',
  ])
  for (const result of targets) {
    assertCleanVideoProviderPrompt(result.finalPrompt)
    assert.doesNotMatch(result.finalPrompt, /ROUTEA_SHARED_VIDEO_PROMPT_RULE/)
  }
})

test('locked placeholder production skills do not enter final prompt or source evidence', () => {
  writeSkill('video_prompt', `---
name: video root
enabled: true
---

ACTIVE_VIDEO_RULE`)
  writeSkill('video_prompt/use/image_restoration', `---
name: image restoration
enabled: true
locked: true
status: placeholder
---

RESTORE_OR_UPSCALE_MUST_NOT_LOAD`)
  writeSkill('video_prompt/locked-restoration', `---
name: locked restoration
enabled: true
locked: true
status: placeholder
---

AUTO_LOADED_LOCKED_CHILD_MUST_NOT_LOAD`)

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId: 1,
    provider: 'minimax',
    skillsDir,
    input: {
      storyboard: {
        id: 101,
        title: '普通镜头',
        description: '角色抬头看向门外',
        videoPrompt: '普通镜头已有提示',
      },
    },
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.doesNotMatch(result.finalPrompt, /ACTIVE_VIDEO_RULE/)
  assert.doesNotMatch(result.finalPrompt, /RESTORE_OR_UPSCALE_MUST_NOT_LOAD/)
  assert.doesNotMatch(result.finalPrompt, /AUTO_LOADED_LOCKED_CHILD_MUST_NOT_LOAD/)
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['video_prompt'])
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /RESTORE_OR_UPSCALE_MUST_NOT_LOAD/)
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /AUTO_LOADED_LOCKED_CHILD_MUST_NOT_LOAD/)
})

test('repo video_prompt recut excludes image restoration placeholder from production prompt and evidence', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId: 1,
    provider: 'minimax',
    skillsDir: repoSkillsDir,
    input: {
      storyboard: {
        id: 201,
        title: '统一格式镜头',
        description: '角色站在门口，听见屋内传来脚步声',
        videoPrompt: 'Style: tense cinematic realism',
      },
    },
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.match(result.finalPrompt, /风格：真人电影感短剧/)
  assert.match(result.finalPrompt, /镜头 1：/)
  assert.match(result.finalPrompt, /画面：/)
  assert.match(result.finalPrompt, /Style: tense cinematic realism/)
  assert.doesNotMatch(result.finalPrompt, /^Dialogue:/m)
  assert.doesNotMatch(result.finalPrompt, /^SFX:/m)
  assert.doesNotMatch(result.finalPrompt, /CRITICAL IMAGE RESTORATION TASK/)
  assert.doesNotMatch(result.finalPrompt, /UPSCALE and RESTORE/)
  assert.doesNotMatch(result.finalPrompt, /Only enhance existing pixels/)
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['video_prompt'])
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /CRITICAL IMAGE RESTORATION TASK/)
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /UPSCALE and RESTORE/)
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /Only enhance existing pixels/)
})

test('script generation placeholder does not enter production prompts or source evidence', () => {
  writeSkill('video_prompt', `---
name: video root
enabled: true
---

ACTIVE_VIDEO_RULE`)
  writeSkill('script_rewriter/use/script_generation', `---
name: script generation
enabled: false
locked: true
status: placeholder
---

SCRIPT_GENERATION_MUST_NOT_ENTER_PRODUCTION_PROMPT`)

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId: 1,
    provider: 'minimax',
    skillsDir,
    input: {
      storyboard: {
        id: 101,
        title: '普通镜头',
        description: '角色抬头看向门外',
        videoPrompt: '普通镜头已有提示',
      },
    },
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.doesNotMatch(result.finalPrompt, /ACTIVE_VIDEO_RULE/)
  assert.doesNotMatch(result.finalPrompt, /SCRIPT_GENERATION_MUST_NOT_ENTER_PRODUCTION_PROMPT/)
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['video_prompt'])
  assert.doesNotMatch(JSON.stringify(result.promptSourceEvidence), /SCRIPT_GENERATION_MUST_NOT_ENTER_PRODUCTION_PROMPT/)
})

test('pipeline legacy segment video_prompt builds final provider prompt', () => {
  writeSkill('video_prompt', `---
name: video prompt segment route rule
---

ROUTEA_VIDEO_PROMPT_SEGMENT_RULE`)
  const { dramaId, segmentId } = seedMediaConfigFixture()

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId,
    provider: 'minimax',
    skillsDir,
    input: { segmentId, targetType: 'segment', duration: 10 },
    userOverride: '用户补充：片段结尾停顿一秒',
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.doesNotMatch(result.finalPrompt, /ROUTEA_VIDEO_PROMPT_SEGMENT_RULE/)
  assert.match(result.finalPrompt, /测试片段/)
  assert.match(result.finalPrompt, /片段已有提示：从远景推到近景/)
  assert.match(result.finalPrompt, /用户补充：片段结尾停顿一秒/)
  const evidence = result.promptSourceEvidence as any
  assert.equal(evidence.production_action, 'video_prompt')
  assert.equal(evidence.sources.structured_input.entity_type, 'segment')
  assert.equal(evidence.sources.structured_input.entity_id, segmentId)
})

test('segment video_prompt renders linked storyboards as ordered shots', () => {
  writeSkill('video_prompt', `---
name: video prompt segment route rule
---

ROUTEA_VIDEO_PROMPT_SEGMENT_RULE`)
  const { dramaId, episodeId, storyboardVersionId, segmentId, storyboardId } = seedMediaConfigFixture()
  const ts = now()
  db.update(schema.storyboards)
    .set({
      title: '第一镜头',
      description: 'Maya ducks behind the convenience store counter',
      action: 'Maya hides while Leo watches the entrance',
      dialogue: 'Leo: Stay low.',
      soundEffect: 'fluorescent hum',
      duration: 5,
      updatedAt: ts,
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  const secondStoryboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId,
    storyboardNumber: 2,
    title: '第二镜头',
    description: 'Leo lowers the glowing coin into the grinder drawer',
    action: 'Leo hides the coin while Maya watches the door',
    dialogue: 'Maya: Keep it out of sight.',
    soundEffect: 'distant door chime',
    duration: 5,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.segmentStoryboards).values({
    segmentId,
    storyboardId,
    position: 1,
    createdAt: ts,
  }).run()
  db.insert(schema.segmentStoryboards).values({
    segmentId,
    storyboardId: secondStoryboardId,
    position: 2,
    createdAt: ts,
  }).run()

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId,
    provider: 'volcengine',
    skillsDir,
    input: { segmentId, duration: 10, targetType: 'segment' },
    userOverride: '用户补充：保持便利店夜晚冷白灯和紧张节奏',
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.match(result.finalPrompt, /镜头 1：/)
  assert.match(result.finalPrompt, /镜头 2：/)
  assert.match(result.finalPrompt, /Leo lowers the glowing coin/)
  assert.match(result.finalPrompt, /对白：Maya: Keep it out of sight\./)
  assert.match(result.finalPrompt, /音效：distant door chime/)
  assert.match(result.finalPrompt, /用户补充：保持便利店夜晚冷白灯和紧张节奏/)
  assert.doesNotMatch(result.finalPrompt, /ROUTEA_VIDEO_PROMPT_SEGMENT_RULE/)
  assert.deepEqual(result.promptSourceEvidence.child_rule_ids, ['video_prompt'])
})

test('pipeline legacy custom repair shot video_prompt builds final provider prompt', () => {
  writeSkill('video_prompt', `---
name: video prompt custom repair route rule
---

ROUTEA_VIDEO_PROMPT_CUSTOM_REPAIR_RULE`)
  const { dramaId, customRepairShotId } = seedMediaConfigFixture()

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId,
    provider: 'minimax',
    skillsDir,
    input: {
      customRepairShotId,
      targetType: 'custom_shot_repair',
      referenceMode: 'first_last',
      firstFrameUrl: 'https://example.test/first.png',
      lastFrameUrl: 'https://example.test/last.png',
      duration: 5,
    },
    userOverride: '用户补充：保持首尾帧连贯',
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.doesNotMatch(result.finalPrompt, /ROUTEA_VIDEO_PROMPT_CUSTOM_REPAIR_RULE/)
  assert.match(result.finalPrompt, /手部特写补拍/)
  assert.match(result.finalPrompt, /自定义补拍已有提示：手部动作清晰/)
  assert.match(result.finalPrompt, /用户补充：保持首尾帧连贯/)
  assert.match(result.finalPrompt, /参考模式：first_last/)
  assert.match(result.finalPrompt, /首帧参考：已提供/)
  assert.match(result.finalPrompt, /尾帧参考：已提供/)
  const evidence = result.promptSourceEvidence as any
  assert.equal(evidence.production_action, 'video_prompt')
  assert.equal(evidence.sources.structured_input.entity_type, 'custom_repair_shot')
  assert.equal(evidence.sources.structured_input.entity_id, customRepairShotId)
})

test('pipeline legacy custom repair video_prompt reuses stored first/last frame fields', () => {
  writeSkill('video_prompt', `---
name: video prompt custom repair stored refs rule
---

ROUTEA_VIDEO_PROMPT_STORED_REPAIR_REFS_RULE`)
  const { dramaId, customRepairShotId } = seedMediaConfigFixture()

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId,
    provider: 'minimax',
    skillsDir,
    input: {
      customRepairShotId,
      targetType: 'custom_shot_repair',
      duration: 5,
    },
    userOverride: '用户补充：沿用已保存首尾帧',
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.doesNotMatch(result.finalPrompt, /ROUTEA_VIDEO_PROMPT_STORED_REPAIR_REFS_RULE/)
  assert.match(result.finalPrompt, /首帧参考：已提供/)
  assert.match(result.finalPrompt, /尾帧参考：已提供/)
  assert.match(result.finalPrompt, /用户补充：沿用已保存首尾帧/)
  const evidence = result.promptSourceEvidence as any
  assert.equal(evidence.production_action, 'video_prompt')
  assert.equal(evidence.sources.structured_input.entity_type, 'custom_repair_shot')
  assert.equal(evidence.sources.structured_input.entity_id, customRepairShotId)
})

test('pipeline legacy custom repair video_prompt accepts camelCase reference fields', () => {
  writeSkill('video_prompt', `---
name: video prompt custom repair camel refs rule
---

ROUTEA_VIDEO_PROMPT_CAMEL_REPAIR_REFS_RULE`)
  const { dramaId, customRepairShotId } = seedMediaConfigFixture()

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId,
    provider: 'minimax',
    skillsDir,
    input: {
      customRepairShotId,
      targetType: 'custom_shot_repair',
      referenceMode: 'first_last',
      firstFrameUrl: 'https://example.test/camel-first.png',
      lastFrameUrl: 'https://example.test/camel-last.png',
      duration: 5,
    },
    userOverride: '用户补充：camelCase 首尾帧',
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.doesNotMatch(result.finalPrompt, /ROUTEA_VIDEO_PROMPT_CAMEL_REPAIR_REFS_RULE/)
  assert.match(result.finalPrompt, /用户补充：camelCase 首尾帧/)
  assert.match(result.finalPrompt, /首帧参考：已提供/)
  assert.match(result.finalPrompt, /尾帧参考：已提供/)
  const evidence = result.promptSourceEvidence as any
  assert.equal(evidence.production_action, 'video_prompt')
  assert.equal(evidence.sources.structured_input.entity_type, 'custom_repair_shot')
  assert.equal(evidence.sources.structured_input.entity_id, customRepairShotId)
})

test('pipeline legacy custom repair all-in-one video_prompt does not reuse stored first/last frames', () => {
  writeSkill('video_prompt', `---
name: video prompt custom repair all in one rule
---

ROUTEA_VIDEO_PROMPT_ALL_IN_ONE_REPAIR_RULE`)
  const { dramaId, customRepairShotId } = seedMediaConfigFixture()

  const result = buildProductionPrompt({
    action: 'video_prompt',
    dramaId,
    provider: 'minimax',
    skillsDir,
    input: {
      custom_repair_shot_id: customRepairShotId,
      target_type: 'custom_shot_repair',
      reference_mode: 'all_in_one',
      image_url: 'https://example.test/all-in-one-a.png',
      reference_image_urls: [
        'https://example.test/all-in-one-a.png',
        'https://example.test/all-in-one-b.png',
      ],
      duration: 5,
    },
    userOverride: '用户补充：使用整体参考图',
  })

  assertCleanVideoProviderPrompt(result.finalPrompt)
  assert.doesNotMatch(result.finalPrompt, /ROUTEA_VIDEO_PROMPT_ALL_IN_ONE_REPAIR_RULE/)
  assert.match(result.finalPrompt, /参考模式：all_in_one/)
  assert.equal(result.finalPrompt.includes('首帧：已提供'), false)
  assert.equal(result.finalPrompt.includes('尾帧：已提供'), false)
  assert.match(result.finalPrompt, /用户补充：使用整体参考图/)
  const evidence = result.promptSourceEvidence as any
  assert.equal(evidence.production_action, 'video_prompt')
  assert.equal(evidence.sources.structured_input.entity_type, 'custom_repair_shot')
  assert.equal(evidence.sources.structured_input.entity_id, customRepairShotId)
})
