import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import {
  getAgentSkillIds,
  getAgentSkillTypes,
  getProductionActionSkillIds,
  getProductionActionSkillTypes,
  loadAgentSkills,
  loadProductionActionSkills,
} from '../src/agents/skills.js'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-agent-skills-'))
const skillsDir = path.join(tempDir, 'skills')

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function writeSkill(skillId: string, body: string) {
  const dir = path.join(skillsDir, skillId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), body, 'utf-8')
}

test('agent skills load all visible skills under the current stage only', () => {
  writeSkill('script_rewriter', `---
name: root
description: root prompt
---

# Root Skill

顶层改写规则`)
  writeSkill('script_rewriter/format-rules', `---
name: format rules
description: nested prompt
---

# Format Rules

嵌套格式规则`)

  const instructions = loadAgentSkills('script_rewriter', skillsDir)

  assert.match(instructions, /## Skill: script_rewriter/)
  assert.match(instructions, /顶层改写规则/)
  assert.match(instructions, /## Skill: script_rewriter\/format-rules/)
  assert.match(instructions, /嵌套格式规则/)

  const extractorInstructions = loadAgentSkills('extractor', skillsDir)
  assert.doesNotMatch(extractorInstructions, /顶层改写规则/)
  assert.doesNotMatch(extractorInstructions, /嵌套格式规则/)
})

test('agent skills ignore hidden directories', () => {
  writeSkill('extractor/.archived/old-rule', '# Hidden\n\n不应注入')
  writeSkill('extractor/current-rule', '# Current\n\n当前提取规则')

  const instructions = loadAgentSkills('extractor', skillsDir)

  assert.match(instructions, /当前提取规则/)
  assert.doesNotMatch(instructions, /不应注入/)
})

test('agent skills skip disabled skills and support episode splitter skills', () => {
  writeSkill('voice_assigner/disabled-rule', `---
name: disabled
description: disabled prompt
enabled: false
---

# Disabled

不应进入音色分配`)
  writeSkill('voice_assigner/enabled-rule', `---
name: enabled
description: enabled prompt
enabled: true
---

# Enabled

应该进入音色分配`)
  writeSkill('episode_splitter/split-rule', `---
name: split rule
description: split prompt
enabled: true
---

# Split

整剧拆集补充规则`)

  const voiceInstructions = loadAgentSkills('voice_assigner', skillsDir)
  assert.match(voiceInstructions, /应该进入音色分配/)
  assert.doesNotMatch(voiceInstructions, /不应进入音色分配/)

  const splitterInstructions = loadAgentSkills('episode_splitter', skillsDir)
  assert.match(splitterInstructions, /整剧拆集补充规则/)
})

test('agent skills skip locked and placeholder skills even when enabled', () => {
  writeSkill('script_rewriter', `---
name: root
enabled: true
---

# Root

ACTIVE_ROOT_RULE`)
  writeSkill('script_rewriter/locked-child', `---
name: locked child
enabled: true
locked: true
---

LOCKED_CHILD_MUST_NOT_LOAD`)
  writeSkill('script_rewriter/placeholder-child', `---
name: placeholder child
enabled: true
status: placeholder
---

PLACEHOLDER_CHILD_MUST_NOT_LOAD`)
  writeSkill('script_rewriter/locked-quoted-child', `---
name: locked quoted child
enabled: true
locked: 'yes'
---

LOCKED_QUOTED_YES_MUST_NOT_LOAD`)
  writeSkill('script_rewriter/placeholder-cased-child', `---
name: placeholder cased child
enabled: true
status: 'PLACEHOLDER'
---

PLACEHOLDER_CASED_MUST_NOT_LOAD`)

  const instructions = loadAgentSkills('script_rewriter', skillsDir)

  assert.match(instructions, /ACTIVE_ROOT_RULE/)
  assert.doesNotMatch(instructions, /LOCKED_CHILD_MUST_NOT_LOAD/)
  assert.doesNotMatch(instructions, /PLACEHOLDER_CHILD_MUST_NOT_LOAD/)
  assert.doesNotMatch(instructions, /LOCKED_QUOTED_YES_MUST_NOT_LOAD/)
  assert.doesNotMatch(instructions, /PLACEHOLDER_CASED_MUST_NOT_LOAD/)
})

test('production action skills skip locked and placeholder skills even when enabled', () => {
  writeSkill('video_prompt', `---
name: video root
enabled: true
---

ACTIVE_VIDEO_RULE`)
  writeSkill('video_prompt/locked-restoration', `---
name: locked restoration
enabled: true
locked: true
status: placeholder
---

RESTORE_OR_UPSCALE_MUST_NOT_LOAD`)
  writeSkill('video_prompt/locked-quoted-child', `---
name: locked quoted child
enabled: true
locked: 'yes'
---

VIDEO_LOCKED_QUOTED_YES_MUST_NOT_LOAD`)
  writeSkill('video_prompt/placeholder-cased-child', `---
name: placeholder cased child
enabled: true
status: 'PLACEHOLDER'
---

VIDEO_PLACEHOLDER_CASED_MUST_NOT_LOAD`)

  const loaded = loadProductionActionSkills('video_prompt', skillsDir)

  assert.match(loaded.text, /ACTIVE_VIDEO_RULE/)
  assert.doesNotMatch(loaded.text, /RESTORE_OR_UPSCALE_MUST_NOT_LOAD/)
  assert.doesNotMatch(loaded.text, /VIDEO_LOCKED_QUOTED_YES_MUST_NOT_LOAD/)
  assert.doesNotMatch(loaded.text, /VIDEO_PLACEHOLDER_CASED_MUST_NOT_LOAD/)
  assert.deepEqual(loaded.childRuleIds, ['video_prompt'])
})

test('default storyboard breaker keeps video prompt generation delegated to the later prompt chain', () => {
  const source = readFileSync(path.resolve(process.cwd(), 'src/agents/index.ts'), 'utf-8')
  const start = source.indexOf('storyboard_breaker:')
  const end = source.indexOf('storyboard_refiner:', start)
  const instructions = source.slice(start, end)

  assert.match(instructions, /video_prompt/)
  assert.match(instructions, /video_prompt：普通镜头不必强制填写/)
  assert.match(instructions, /最终单镜头 Prompt 由后续专门链路生成/)
  assert.match(instructions, /character_ids/)
  assert.match(instructions, /prop_ids/)
  assert.match(instructions, /scene_id/)
  assert.doesNotMatch(instructions, /@参考名/)
  assert.doesNotMatch(instructions, /使用 <location>地点<\/location> 标记场景/)
  assert.doesNotMatch(instructions, /使用 <role>角色名<\/role> 标记角色/)
  assert.doesNotMatch(instructions, /用 <n> 分隔不同时间段/)
})

test('agent skills include nested child skills, exclude disabled nested skills, and do not leak across agents', () => {
  writeSkill('storyboard_breaker', `---
name: storyboard root
description: storyboard root prompt
---

# Storyboard Root

主分镜规则`)
  writeSkill('storyboard_breaker/runtime-rules', `---
name: runtime rules
description: runtime prompt
enabled: true
---

# Runtime Rules

运行时时长规则`)
  writeSkill('storyboard_breaker/runtime-rules/disabled-child', `---
name: disabled child
description: disabled nested prompt
enabled: false
---

# Disabled Child

不应注入的禁用子规则`)
  writeSkill('storyboard_breaker/runtime-rules/style/noir', `---
name: nested unselected style
description: nested style prompt
enabled: true
---

# Nested Style

嵌套风格规则不应注入`)
  writeSkill('storyboard_breaker/runtime-rules/use/trailer', `---
name: nested unselected use
description: nested use prompt
enabled: true
---

# Nested Use

嵌套用途规则不应注入`)
  writeSkill('storyboard_breaker/style/noir', `---
name: unselected style
description: style prompt
enabled: true
---

# Style

未选择的风格规则不应注入`)
  writeSkill('storyboard_breaker/use/trailer', `---
name: unselected use
description: use prompt
enabled: true
---

# Use

未选择的用途规则不应注入`)
  writeSkill('extractor/dedup-rules', `---
name: extractor only
description: extractor prompt
---

# Extractor Rules

提取器专属规则`)

  const breakerInstructions = loadAgentSkills('storyboard_breaker', skillsDir)

  assert.match(breakerInstructions, /## Skill: storyboard_breaker/)
  assert.match(breakerInstructions, /主分镜规则/)
  assert.match(breakerInstructions, /## Skill: storyboard_breaker\/runtime-rules/)
  assert.match(breakerInstructions, /运行时时长规则/)
  assert.doesNotMatch(breakerInstructions, /禁用子规则/)
  assert.doesNotMatch(breakerInstructions, /嵌套风格规则不应注入/)
  assert.doesNotMatch(breakerInstructions, /嵌套用途规则不应注入/)
  assert.doesNotMatch(breakerInstructions, /未选择的风格规则不应注入/)
  assert.doesNotMatch(breakerInstructions, /未选择的用途规则不应注入/)
  assert.doesNotMatch(breakerInstructions, /提取器专属规则/)
})

test('route a agent skills load cleaned executable guidance while preserving tool boundaries', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')

  const scriptRewriterInstructions = loadAgentSkills('script_rewriter', repoSkillsDir)
  assert.match(scriptRewriterInstructions, /你是一位专业短剧编剧/)
  assert.match(scriptRewriterInstructions, /只处理当前集原文/)
  assert.match(scriptRewriterInstructions, /保持当前集内部的时间线、因果关系和人物状态合理衔接/)
  assert.match(scriptRewriterInstructions, /物品名称必须统一，不要使用同义词/)
  assert.match(scriptRewriterInstructions, /剧本文本必须包含/)
  assert.match(scriptRewriterInstructions, /调用 `read_episode_script`/)
  assert.match(scriptRewriterInstructions, /调用 `rewrite_to_screenplay`/)
  assert.match(scriptRewriterInstructions, /调用 `save_script`/)
  assert.match(scriptRewriterInstructions, /保留 `\(V\.O\.\)\/\(VO\)` 为旁白、`\(O\.S\.\)\/\(OS\)` 为画外音/)
  assert.match(scriptRewriterInstructions, /不写分镜字段，不写 `image_prompt`，不写 `video_prompt`，不调用图片或视频能力/)
  assert.doesNotMatch(scriptRewriterInstructions, /剧本大纲/)
  assert.doesNotMatch(scriptRewriterInstructions, /将该章节拆分为 N 个具体的剧集脚本/)
  assert.doesNotMatch(scriptRewriterInstructions, /请直接输出一个 \*\*JSON 数组\*\*/)
  assert.doesNotMatch(scriptRewriterInstructions, /continuityNote/)
  assert.doesNotMatch(scriptRewriterInstructions, /每分钟时长需要 \*\*200-250字\*\*/)
  assert.doesNotMatch(scriptRewriterInstructions, /CINEMATIC_STORYBOARD_INSTRUCTION|SHOT_SIZES|Camera Movement:/)

  const extractorInstructions = loadAgentSkills('extractor', repoSkillsDir)
  assert.match(extractorInstructions, /制片助理、选角导演和资产统筹/)
  assert.match(extractorInstructions, /"characters": \[\]/)
  assert.match(extractorInstructions, /"absent_reasons":/)
  assert.match(extractorInstructions, /`source_quote`/)
  assert.match(extractorInstructions, /`classification_reason`/)
  assert.match(extractorInstructions, /`needs_review`/)
  assert.match(extractorInstructions, /`related_character_name`/)
  assert.match(extractorInstructions, /全量遍历/)
  assert.match(extractorInstructions, /已有资产的正式名称/)
  assert.match(extractorInstructions, /场景标题/)
  assert.match(extractorInstructions, /状态化资产名/)
  assert.match(extractorInstructions, /隐式道具/)
  assert.match(extractorInstructions, /不要输出执行说明、系统流程说明或下一阶段计划/)
  assert.match(extractorInstructions, /场景只写纯背景资产/)
  assert.match(extractorInstructions, /道具按核心\/辅助\/世界物品思路判断价值/)
  assert.match(extractorInstructions, /映射进 `appearance`、`description`、`personality`/)
  assert.match(extractorInstructions, /提取阶段不生成图片、不生成视频、不写分镜/)
  assert.match(extractorInstructions, /不输出当前 JSON 结构以外的字段/)
  assert.doesNotMatch(extractorInstructions, /JSON 字符串数组/)
  assert.doesNotMatch(extractorInstructions, /basicStats/)
  assert.doesNotMatch(extractorInstructions, /appearancePrompt/)
  assert.doesNotMatch(extractorInstructions, /Visual Style Context/)
  assert.doesNotMatch(extractorInstructions, /professional headshot/)

  const storyboardBreakerInstructions = loadAgentSkills('storyboard_breaker', repoSkillsDir)
  assert.match(storyboardBreakerInstructions, /你是一位世界级的电影导演和摄影指导/)
  assert.match(storyboardBreakerInstructions, /最终输出必须使用下列分镜字段/)
  assert.match(storyboardBreakerInstructions, /分镜任务边界/)
  assert.match(storyboardBreakerInstructions, /镜头五要素必须落到当前字段/)
  assert.match(storyboardBreakerInstructions, /动作 beat 与结尾状态/)
  assert.match(storyboardBreakerInstructions, /对白和时长/)
  assert.match(storyboardBreakerInstructions, /不生成视频 Prompt/)
  assert.match(storyboardBreakerInstructions, /`bgm_prompt`/)
  assert.match(storyboardBreakerInstructions, /`sound_effect`/)
  assert.match(storyboardBreakerInstructions, /`scene_id`/)
  assert.doesNotMatch(storyboardBreakerInstructions, /调用 `read_storyboard_context`/)
  assert.doesNotMatch(storyboardBreakerInstructions, /调用 `save_storyboards`/)
  assert.doesNotMatch(storyboardBreakerInstructions, /update_storyboard/)
  assert.doesNotMatch(storyboardBreakerInstructions, /canvas|节点编排/)

  const storyboardRefinerInstructions = loadAgentSkills('storyboard_refiner', repoSkillsDir)
  assert.match(storyboardRefinerInstructions, /本技能仅服务 `storyboard_refiner` Agent；不是整集重拆工具。/)
  assert.match(storyboardRefinerInstructions, /只调用 `update_storyboard` 更新这个目标镜头/)
  assert.match(storyboardRefinerInstructions, /不要调用 `save_storyboards`/)
  assert.match(storyboardRefinerInstructions, /不要新增镜头/)
  assert.match(storyboardRefinerInstructions, /不要删除镜头/)
  assert.match(storyboardRefinerInstructions, /不要批量重排/)
  assert.match(storyboardRefinerInstructions, /当前 `update_storyboard` 可接收的字段更新对象/)
  assert.match(storyboardRefinerInstructions, /不要使用旧字段 `shotNumber`、`shotSize`、`visualDescription`/)
  assert.match(storyboardRefinerInstructions, /`video_prompt`/)
  assert.doesNotMatch(storyboardRefinerInstructions, /必须直接输出一个 \*\*JSON 数组\*\*/)
  assert.doesNotMatch(storyboardRefinerInstructions, /调用 `save_storyboards` 保存完整分镜/)
})

test('route a current skill corpus covers every Huobao runtime slot with AIYOU rebuilt source guidance', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const agentTypes = getAgentSkillTypes()
  const productionActions = getProductionActionSkillTypes()
  const expectedSkillIds = [
    ...agentTypes,
    ...productionActions,
  ]

  for (const agentType of agentTypes) {
    assert.deepEqual(getAgentSkillIds(agentType), [agentType])
  }
  for (const action of productionActions) {
    assert.deepEqual(getProductionActionSkillIds(action), [action])
  }

  for (const skillId of expectedSkillIds) {
    const skillPath = path.join(repoSkillsDir, skillId, 'SKILL.md')
    assert.equal(existsSync(skillPath), true, `${skillId} must have a SKILL.md matching the runtime slot`)

    const content = readFileSync(skillPath, 'utf-8')
    assert.match(content, /^---[\s\S]*?^---/m, `${skillId} must keep frontmatter for settings metadata`)
    if (skillId === 'video_prompt') {
      const bodyWithoutFrontmatter = content.replace(/^---[\s\S]*?^---\s*/m, '').trimStart()
      assert.doesNotMatch(
        bodyWithoutFrontmatter,
        /^```(?:text|json|md|markdown)?\s*$/,
        `${skillId} must not wrap the whole executable skill text in a markdown code fence`,
      )
    } else {
      assert.doesNotMatch(
        content,
        /^```(?:text|json|md|markdown)?\s*$/m,
        `${skillId} must not wrap executable skill text in markdown code fences`,
      )
    }
    assert.doesNotMatch(
      content,
      /AIYOU|原文直迁|无同名|来源：|来源路径|接口边界|## Huobao 接口适配|迁移审计|审计记录|不可标记为完整直迁|\/Users\/jiakun|services\/geminiService|services\/promptManager|services\/promptBuilders|services\/videoStrategies|reference\/shot-prompt\.md/,
      `${skillId} must not expose migration audit packaging in the user-visible skill body`,
    )
  }

  for (const agentType of agentTypes) {
	  const instructions = loadAgentSkills(agentType, repoSkillsDir)
	  assert.match(instructions, new RegExp(`## Skill: ${agentType}`))
	  assert.doesNotMatch(instructions, /AIYOU|原文直迁|无同名|来源：|接口边界|\/Users\/jiakun/)
	}
	for (const action of productionActions) {
	  const loaded = loadProductionActionSkills(action, repoSkillsDir)
	  assert.deepEqual(loaded.childRuleIds, [action])
	  assert.match(loaded.text, new RegExp(`## Skill: ${action}`))
	  assert.doesNotMatch(loaded.text, /AIYOU|原文直迁|无同名|来源：|接口边界|\/Users\/jiakun/)
	}

		  const videoPromptSkill = readFileSync(path.join(repoSkillsDir, 'video_prompt', 'SKILL.md'), 'utf-8')
		  assert.match(videoPromptSkill, /最终 Seedance prompt body 使用中文/)
		  assert.match(videoPromptSkill, /`storyboard_id`、`custom_repair_shot_id`、`segment_id` 使用同一中文字段词表和同一 prompt contract/)
		  assert.match(videoPromptSkill, /实际 provider-facing prompt 以 source-backed 中文 prompt 形态为准/)
		  assert.match(videoPromptSkill, /不拆成 `segment_video`、`custom_repair_video`、`repair_shot` 等新 skill/)
		})

test('only approved future placeholder shells exist in use paths', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
	  const approvedPlaceholderPaths = [
	    'script_rewriter/use/script_generation/SKILL.md',
	    'video_prompt/use/image_restoration/SKILL.md',
	    'character_image/use/character_reference_sheet/SKILL.md',
	    'scene_image/use/style_preset/SKILL.md',
	  ]

  for (const relativePath of approvedPlaceholderPaths) {
    const skillPath = path.join(repoSkillsDir, relativePath)
    assert.equal(existsSync(skillPath), true)

    const content = readFileSync(skillPath, 'utf-8')
    assert.match(content, /^enabled:\s*false$/m)
    assert.match(content, /^status:\s*placeholder$/m)
    assert.match(content, /^locked:\s*true$/m)
    assert.match(content, /^lock_reason:\s*\S.*$/m)
    assert.match(content, /^unlock_requires:\s*\S.*$/m)
  }

  assert.equal(existsSync(path.join(repoSkillsDir, 'voice_assigner/use/audio_generation/SKILL.md')), false)
  assert.equal(existsSync(path.join(repoSkillsDir, 'episode_splitter/use/story_planning/SKILL.md')), false)
  assert.equal(existsSync(path.join(repoSkillsDir, 'prop_image/use/asset_planning/SKILL.md')), false)
})

test('script_rewriter recut keeps rewrite guidance and locks upstream generation guidance', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const activeRoot = readFileSync(path.join(repoSkillsDir, 'script_rewriter', 'SKILL.md'), 'utf-8')
  const placeholder = readFileSync(path.join(repoSkillsDir, 'script_rewriter', 'use', 'script_generation', 'SKILL.md'), 'utf-8')
  const agentInstructions = loadAgentSkills('script_rewriter', repoSkillsDir)

  assert.match(activeRoot, /剧本文本必须包含/)
  assert.match(activeRoot, /保持当前集内部的时间线、因果关系和人物状态合理衔接/)
  assert.match(activeRoot, /物品名称必须统一，不要使用同义词/)
  assert.match(activeRoot, /调用 `read_episode_script`/)
  assert.match(activeRoot, /调用 `rewrite_to_screenplay`/)
  assert.match(activeRoot, /调用 `save_script`/)

  assert.doesNotMatch(activeRoot, /根据用户的核心创意和约束条件，创建一个引人入胜的\*\*中文剧本大纲\*\*/)
  assert.doesNotMatch(activeRoot, /将该章节拆分为 N 个具体的剧集脚本/)
  assert.doesNotMatch(activeRoot, /请直接输出一个 \*\*JSON 数组\*\*/)
  assert.doesNotMatch(activeRoot, /每分钟时长需要 \*\*200-250字\*\*/)
  assert.doesNotMatch(activeRoot, /continuityNote/)

  assert.match(placeholder, /^enabled:\s*false$/m)
  assert.match(placeholder, /^status:\s*placeholder$/m)
  assert.match(placeholder, /^locked:\s*true$/m)
  assert.match(placeholder, /根据用户的核心创意和约束条件，创建一个引人入胜的\*\*中文剧本大纲\*\*/)
  assert.match(placeholder, /将该章节拆分为 N 个具体的剧集脚本/)
  assert.match(placeholder, /请直接输出一个 \*\*JSON 数组\*\*/)
  assert.match(placeholder, /每分钟时长需要 \*\*200-250字\*\*/)
  assert.match(placeholder, /continuityNote/)

  assert.doesNotMatch(agentInstructions, /根据用户的核心创意和约束条件，创建一个引人入胜的\*\*中文剧本大纲\*\*/)
  assert.doesNotMatch(agentInstructions, /将该章节拆分为 N 个具体的剧集脚本/)
  assert.doesNotMatch(agentInstructions, /请直接输出一个 \*\*JSON 数组\*\*/)
  assert.doesNotMatch(agentInstructions, /continuityNote/)

  for (const action of getProductionActionSkillTypes()) {
    const loaded = loadProductionActionSkills(action, repoSkillsDir)
    assert.doesNotMatch(loaded.text, /script_generation/)
    assert.doesNotMatch(loaded.text, /根据用户的核心创意和约束条件，创建一个引人入胜的\*\*中文剧本大纲\*\*/)
    assert.doesNotMatch(loaded.text, /将该章节拆分为 N 个具体的剧集脚本/)
    assert.doesNotMatch(loaded.text, /continuityNote/)
  }
})

test('episode_splitter recut keeps boundary guidance and moves planning guidance out of active root', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const activeRoot = readFileSync(path.join(repoSkillsDir, 'episode_splitter', 'SKILL.md'), 'utf-8')
  const placeholder = readFileSync(path.join(repoSkillsDir, 'script_rewriter', 'use', 'script_generation', 'SKILL.md'), 'utf-8')
  const extractor = readFileSync(path.join(repoSkillsDir, 'extractor', 'SKILL.md'), 'utf-8')
  const splitterInstructions = loadAgentSkills('episode_splitter', repoSkillsDir)

  assert.match(activeRoot, /无法通过显式分集标记直接切分/)
  assert.match(activeRoot, /只判断边界，不规划章节，不生成正文，不改写原文/)
  assert.match(activeRoot, /边界应落在事件转换、场景转换、人物目标变化、冲突升级或阶段性悬念处/)
  assert.match(activeRoot, /只能返回每集 `title`、`summary`、`start_quote`、`end_quote`/)
  assert.match(activeRoot, /正文根据 start_quote\/end_quote 从导入原文切出/)

  assert.doesNotMatch(activeRoot, /创建一个引人入胜的\*\*中文剧本大纲\*\*/)
  assert.doesNotMatch(activeRoot, /本剧为 \*\*\{TotalEpisodes\} 集\*\*/)
  assert.doesNotMatch(activeRoot, /章节格式标准/)
  assert.doesNotMatch(activeRoot, /角色描述按分级处理/)
  assert.doesNotMatch(activeRoot, /物品描述按分级处理/)
  assert.doesNotMatch(activeRoot, /\[Visual Style\]/)

  assert.match(placeholder, /^enabled:\s*false$/m)
  assert.match(placeholder, /^status:\s*placeholder$/m)
  assert.match(placeholder, /^locked:\s*true$/m)
  assert.match(placeholder, /本剧为 \*\*\{TotalEpisodes\} 集\*\*/)
  assert.match(placeholder, /第3-5集：第一次小高潮/)
  assert.match(placeholder, /每章必须包含明确的起承转合/)
  assert.match(placeholder, /\[Visual Style\]/)

  assert.match(extractor, /一次性群众角色可以简化/)
  assert.match(extractor, /核心物品 - 推动主线/)
  assert.match(extractor, /道具按核心\/辅助\/世界物品思路判断价值/)

  assert.doesNotMatch(splitterInstructions, /创建一个引人入胜的\*\*中文剧本大纲\*\*/)
  assert.doesNotMatch(splitterInstructions, /本剧为 \*\*\{TotalEpisodes\} 集\*\*/)
  assert.doesNotMatch(splitterInstructions, /章节格式标准/)
  assert.doesNotMatch(splitterInstructions, /角色描述按分级处理/)
	  assert.doesNotMatch(splitterInstructions, /物品描述按分级处理/)
	})

test('video_prompt recut keeps unified shot-list guidance and locks image restoration guidance', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const activeRoot = readFileSync(path.join(repoSkillsDir, 'video_prompt', 'SKILL.md'), 'utf-8')
  const placeholder = readFileSync(path.join(repoSkillsDir, 'video_prompt', 'use', 'image_restoration', 'SKILL.md'), 'utf-8')
  const productionSkill = loadProductionActionSkills('video_prompt', repoSkillsDir)

  assert.match(activeRoot, /# Seedance Prompt Writing Skill/)
  assert.match(activeRoot, /## Runtime Rule/)
  assert.match(activeRoot, /### Execution Algorithm/)
  assert.match(activeRoot, /## Hard Output Contract/)
  assert.match(activeRoot, /### Input Routing/)
  assert.match(activeRoot, /### Unified Output Shape/)
  assert.match(activeRoot, /## Always-Apply Rules/)
  assert.match(activeRoot, /### Output Before Self-Fix \/ 输出前自检修复/)
  assert.match(activeRoot, /## Source-Backed Field Manual/)
  assert.doesNotMatch(activeRoot, /## Inlined Prompt-Writing Playbook/)
  assert.doesNotMatch(activeRoot, /## Prompt-Writing Modules/)
  assert.doesNotMatch(activeRoot, /## Read Order/)
  assert.doesNotMatch(activeRoot, /\]\(references\//)
  assert.match(activeRoot, /最终 Seedance prompt body 使用中文/)
  assert.match(activeRoot, /实际 provider-facing prompt 以 source-backed 中文 prompt 形态为准/)
  assert.match(activeRoot, /不要分 `Skeleton A\/B`/)
  assert.match(activeRoot, /每个画面行都用同一套槽位/)
  assert.match(activeRoot, /`参考：` 只在上游有 `@refName` \/ raw tag 且确实需要说明引用对应正文时写/)
  assert.match(activeRoot, /全局要求：\[仅当上游明确给出跨全段风格/)
  assert.match(activeRoot, /`画面（时间窗）：...` 后面紧跟这一窗的 `台词N`、`旁白N`、`画外音N` 或 `内心独白N`/)
  assert.match(activeRoot, /用户原始对白逐字保留/)
  assert.match(activeRoot, /如果输入本身是英文，不自动机器翻译/)
  assert.match(activeRoot, /15 秒是上限，不是默认目标/)
  assert.doesNotMatch(activeRoot, /Use `Style \+ Shot list`:/)
  assert.doesNotMatch(activeRoot, /Use English for the generated prompt body/)
  assert.doesNotMatch(activeRoot, /`Scene`/)
  assert.doesNotMatch(activeRoot, /`Dialogue`/)
  assert.doesNotMatch(activeRoot, /`SFX`/)
  assert.doesNotMatch(activeRoot, /Shot 1 -> Shot 2 -> Shot 3/)
  assert.match(activeRoot, /短镜头优先让一个主动作、一个主要情绪变化、一个主要镜头运动和一组声音节奏形成清楚因果链/)
  assert.match(activeRoot, /Segment 不等于完整故事/)
  assert.match(activeRoot, /每个引用素材必须有明确职责/)
  assert.match(activeRoot, /素材冲突时优先按这些控制面拆开/)
  assert.match(activeRoot, /标签必须精确匹配输入/)
  assert.match(activeRoot, /一致性是 root 级硬能力/)
  assert.match(activeRoot, /多角色时用简短 role list 或空间表/)
  assert.match(activeRoot, /prompt 太满时按这个顺序删/)
  assert.match(activeRoot, /三细节法：强短剧镜头通常需要两到三类具体信息/)
  assert.match(activeRoot, /多 shot 要写清衔接/)
  assert.match(activeRoot, /如果一个镜头内部要保持连续运镜跨多个 beat/)
  assert.match(activeRoot, /Close-up 脸部很脆弱/)
  assert.match(activeRoot, /把抽象意图转成主体层级、身体资源、动作因果、强动作反馈、站位调度、镜头可见范围、情绪身体化/)
  assert.match(activeRoot, /动作要有因果链/)
  assert.match(activeRoot, /站位调度要写空间和轴线/)
  assert.match(activeRoot, /对白、旁白、内心独白、多 Speaker、口型和声音/)
  assert.match(activeRoot, /静默、纯音效和 SFX-only 写法/)
  assert.match(activeRoot, /图片驱动不是“让图片动起来”/)
  assert.match(activeRoot, /图里最有戏的点是什么/)
  assert.match(activeRoot, /`首 \/ 中 \/ 尾 \/ 反 \/ 闪`/)
  assert.match(activeRoot, /手机抓拍、监控、胶片、棚拍、CG、海报、社媒截图/)
  assert.match(activeRoot, /不要默默裁切掉戏眼/)
  assert.match(activeRoot, /复杂效果要写生命周期/)
  assert.match(activeRoot, /还要写它怎样影响周围的光、阴影、镜面反射或镜头质感/)
  assert.match(activeRoot, /Seedance 常规单条生成窗口按 4-15 秒思考/)
  assert.match(activeRoot, /新增段开头优先做尾帧延续微动/)
  assert.match(activeRoot, /`custom_repair_shot_id`：按 continuity repair 写；第一优先级是桥接问题镜头/)
  assert.match(activeRoot, /Default Fill Policy/)
  assert.match(activeRoot, /发现问题时直接修改 prompt/)
  assert.match(activeRoot, /默认生产语境是 \*\*真人出海短剧\*\*/)
  assert.match(activeRoot, /source_path: `snapshots\/dexhunter-seedance2-skill\/zh\/SKILL\.md:366-378`/)
  assert.match(activeRoot, /source_path: `snapshots\/zhaihao118-seedance2-chrome-extensions\/docs\/skill-task-submit\.md:30-55,152-152`/)
  assert.match(activeRoot, /source_path: `snapshots\/_clones\/YouMind-OpenLab_awesome-seedance-2-prompts\/README_zh\.md:81-99`/)
  assert.match(activeRoot, /source_path: `snapshots\/_clones\/HuyLe82US_awesome-seedance-prompts\/prompts\/06-drama-romance\/three-micro-episodes-of-love-conflict\.md:15-34`/)
  assert.match(activeRoot, /source_path: `snapshots\/_clones\/EvoLinkAI_awesome-seedance-2-guide\/use-cases\/zh-CN\/05-video-extension\.md:73-86`/)
  assert.match(activeRoot, /Source excerpt:/)
  assert.match(activeRoot, /六个小时……我尽力了。/)
  assert.match(activeRoot, /将@视频1延长15秒/)
  assert.match(activeRoot, /男人@图片1下班后疲惫的走在走廊/)
  assert.match(activeRoot, /自然停顿在 200-400 毫秒之间/)
  assert.match(activeRoot, /I gave you a chance/)
  assert.match(activeRoot, /Only the sound of rain and their breathing fills the corridor/)
  assert.match(activeRoot, /向前延长10s/)
  assert.match(activeRoot, /`图片1` 必须与 `referenceFiles` 数组中对应图片的 `fileName` 完全一致/)
  assert.doesNotMatch(activeRoot, /\[original line if provided\]/)
  assert.doesNotMatch(activeRoot, /\[preserve original line if provided\]/)
  assert.match(activeRoot, /`first_last`/)
  assert.match(activeRoot, /`all_in_one`/)
  assert.match(activeRoot, /source_path: `docs\/skill-research\/runtime-compat-notes\.md:10-12,19-25`/)
  assert.match(activeRoot, /route creation\/update only allows `first_last` or `all_in_one`/)
  assert.match(activeRoot, /reference image pack is treated as a shared continuity pack/)
  assert.match(activeRoot, /所有时间窗前后接上，最后一个时间窗终点等于上游总时长/)
  assert.match(activeRoot, /从哪里开始、怎么移动、碰到什么、怎么结束/)
  assert.match(activeRoot, /起帧和落帧要明确/)
  assert.match(activeRoot, /除非用户明确要求，不默认生成字幕、logo、品牌 slogan、UI 文案/)
  assert.match(activeRoot, /一个环境压力：冷荧光、雨打窗面、空调吹动窗帘/)
  assert.match(activeRoot, /什么转移、什么不转移/)
  assert.match(activeRoot, /图片驱动已写清时序角色、上游 duration 内的动作复杂度、来源感和比例保护/)
  assert.doesNotMatch(activeRoot, /中文短剧/)
  assert.doesNotMatch(activeRoot, /商业化的摄像展示/)
  assert.doesNotMatch(activeRoot, /黑猫/)
  assert.doesNotMatch(activeRoot, /creative-strategy/)
  assert.doesNotMatch(activeRoot, /production-pipeline/)

  assert.doesNotMatch(activeRoot, /CRITICAL IMAGE RESTORATION TASK/)
  assert.doesNotMatch(activeRoot, /UPSCALE and RESTORE/)
  assert.doesNotMatch(activeRoot, /4K quality/)
  assert.doesNotMatch(activeRoot, /Only enhance existing pixels/)
  assert.doesNotMatch(activeRoot, /\$\{visualStyle\}/)

  assert.match(placeholder, /^enabled:\s*false$/m)
  assert.match(placeholder, /^status:\s*placeholder$/m)
  assert.match(placeholder, /^locked:\s*true$/m)
  assert.match(placeholder, /CRITICAL IMAGE RESTORATION TASK/)
  assert.match(placeholder, /UPSCALE and RESTORE/)
  assert.match(placeholder, /4K quality/)
  assert.match(placeholder, /Only enhance existing pixels/)

  assert.deepEqual(productionSkill.childRuleIds, ['video_prompt'])
  assert.match(productionSkill.text, /最终 Seedance prompt body 使用中文/)
  assert.doesNotMatch(productionSkill.text, /CRITICAL IMAGE RESTORATION TASK/)
  assert.doesNotMatch(productionSkill.text, /UPSCALE and RESTORE/)
  assert.doesNotMatch(productionSkill.text, /Only enhance existing pixels/)
})

test('character_image recut keeps three-view baseline and locks future character reference modes', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const activeRoot = readFileSync(path.join(repoSkillsDir, 'character_image', 'SKILL.md'), 'utf-8')
  const placeholder = readFileSync(path.join(repoSkillsDir, 'character_image', 'use', 'character_reference_sheet', 'SKILL.md'), 'utf-8')
  const productionSkill = loadProductionActionSkills('character_image', repoSkillsDir)

  assert.match(activeRoot, /角色基准三视图/)
  assert.match(activeRoot, /CHARACTER THREE-VIEW GENERATION TASK/)
  assert.match(activeRoot, /front view, side view, and back view/)
  assert.match(activeRoot, /Full body standing pose/)
  assert.match(activeRoot, /CONSISTENT CHARACTER DESIGN - All three views must show the SAME character/)
  assert.match(activeRoot, /不要把规则压缩成一句泛泛摘要/)
  assert.match(activeRoot, /DSLR quality, sharp focus, realistic skin texture, visible pores/)
  assert.match(activeRoot, /natural fabric folds, detailed clothing materials/)
  assert.match(activeRoot, /clear garment silhouette/)
  assert.match(activeRoot, /Existing reference image details override generic assumptions/)
  assert.match(activeRoot, /Neutral expression/)
  assert.match(activeRoot, /NO TEXT, NO LABELS/)
  assert.match(activeRoot, /solid flat background/)
  assert.match(activeRoot, /不生成表情九宫格，不生成角色造型\/状态变体/)

  assert.doesNotMatch(activeRoot, /head and shoulders only/)
  assert.doesNotMatch(activeRoot, /NO full body/)
  assert.doesNotMatch(activeRoot, /NO lower body/)
  assert.doesNotMatch(activeRoot, /NO legs/)
  assert.doesNotMatch(activeRoot, /3x3 grid/)
  assert.doesNotMatch(activeRoot, /9 different facial expressions/)
  assert.doesNotMatch(activeRoot, /all 9 expressions/)
  assert.doesNotMatch(activeRoot, /\{APPEARANCE\}/)
  assert.doesNotMatch(activeRoot, /\{STATS\}/)
  assert.doesNotMatch(activeRoot, /appearancePrompt/)

  assert.match(placeholder, /^enabled:\s*false$/m)
  assert.match(placeholder, /^status:\s*placeholder$/m)
  assert.match(placeholder, /^locked:\s*true$/m)
  assert.match(placeholder, /Character facial expressions reference sheet/)
  assert.match(placeholder, /3x3 grid layout showing 9 different facial expressions/)
  assert.match(placeholder, /Consistent character design across all 9 expressions/)
  assert.match(placeholder, /角色造型\/状态变体参考资产/)
  assert.match(placeholder, /只改变服装、妆造、伤痕、年龄阶段、剧情状态/)
  assert.match(placeholder, /输出挂在同一角色下，不创建新角色/)

  assert.deepEqual(productionSkill.childRuleIds, ['character_image'])
  assert.match(productionSkill.text, /CHARACTER THREE-VIEW GENERATION TASK/)
  assert.doesNotMatch(productionSkill.text, /Character facial expressions reference sheet/)
  assert.doesNotMatch(productionSkill.text, /3x3 grid layout showing 9 different facial expressions/)
  assert.doesNotMatch(productionSkill.text, /角色造型\/状态变体参考资产/)
})

test('voice_assigner recut keeps real assignment guidance and removes audio generation pseudo-code', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const activeRoot = readFileSync(path.join(repoSkillsDir, 'voice_assigner', 'SKILL.md'), 'utf-8')
  const agentInstructions = loadAgentSkills('voice_assigner', repoSkillsDir)

  assert.match(activeRoot, /配音导演和角色音色分配专家/)
  assert.match(activeRoot, /调用 `list_voices` 获取当前集音频配置可用的真实音色列表/)
  assert.match(activeRoot, /调用 `get_characters` 获取当前集需要分配音色的角色/)
  assert.match(activeRoot, /调用 `assign_voice`/)
  assert.match(activeRoot, /只从 `list_voices` 返回的可用音色中选择/)
  assert.match(activeRoot, /中文项目优先中文、粤语或多语言音色/)
  assert.match(activeRoot, /英文项目优先英文或多语言音色/)
  assert.match(activeRoot, /同一合并角色身份必须使用同一个音色/)
  assert.match(activeRoot, /主角、反派、导师、核心亲友等高频角色/)
  assert.match(activeRoot, /配角、路人、功能性角色/)
  assert.match(activeRoot, /年龄感/)
  assert.match(activeRoot, /性别呈现/)
  assert.match(activeRoot, /性格气质/)
  assert.match(activeRoot, /关系和戏剧功能/)
  assert.match(activeRoot, /台词气质/)
  assert.match(activeRoot, /不生成配音音频，不调用音频生成服务/)

  assert.doesNotMatch(activeRoot, /generateAudio/)
  assert.doesNotMatch(activeRoot, /referenceAudio/)
  assert.doesNotMatch(activeRoot, /Modality\.AUDIO/)
  assert.doesNotMatch(activeRoot, /speechConfig/)
  assert.doesNotMatch(activeRoot, /prebuiltVoiceConfig/)
  assert.doesNotMatch(activeRoot, /voiceName/)

  assert.match(agentInstructions, /只从 `list_voices` 返回的可用音色中选择/)
  assert.match(agentInstructions, /同一合并角色身份必须使用同一个音色/)
  assert.doesNotMatch(agentInstructions, /generateAudio/)
  assert.doesNotMatch(agentInstructions, /referenceAudio/)
  assert.doesNotMatch(agentInstructions, /Modality\.AUDIO/)
  assert.equal(existsSync(path.join(repoSkillsDir, 'voice_assigner', 'use', 'audio_generation', 'SKILL.md')), false)
})

test('prop_image recut keeps single-prop image guidance and moves item planning to extractor', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const activeRoot = readFileSync(path.join(repoSkillsDir, 'prop_image', 'SKILL.md'), 'utf-8')
  const extractor = readFileSync(path.join(repoSkillsDir, 'extractor', 'SKILL.md'), 'utf-8')
  const productionSkill = loadProductionActionSkills('prop_image', repoSkillsDir)

  assert.match(activeRoot, /单体道具参考图/)
  assert.match(activeRoot, /生成一个清晰、可复用的单体道具参考图/)
  assert.match(activeRoot, /严格尊重 `name`、`type`、`description`、`prompt`/)
  assert.match(activeRoot, /product photography \/ prop reference sheet/)
  assert.match(activeRoot, /材质、形状、比例、功能、年代感和剧情作用/)
  assert.match(activeRoot, /纹理、磨损、划痕、污渍、包浆/)
  assert.match(activeRoot, /开关、锁孔、纹章、裂痕、封口、刀刃、把手、按钮、卡面、容器结构、能量痕迹/)
  assert.match(activeRoot, /背景应简洁、干净、低干扰/)
  assert.match(activeRoot, /不生成人物、手持动作、角色穿戴效果或大场景叙事画面/)
  assert.match(activeRoot, /不生成可读文字、说明标签、字幕、logo、UI、水印/)

  assert.doesNotMatch(activeRoot, /物品数量要求：\{MinItems\}-\{MaxItems\} 个关键物品/)
  assert.doesNotMatch(activeRoot, /核心物品（3-5个）- 推动主线/)
  assert.doesNotMatch(activeRoot, /辅助物品（5-8个）- 特定章节使用/)
  assert.doesNotMatch(activeRoot, /世界物品（剩余数量）- 丰富设定/)
  assert.doesNotMatch(activeRoot, /关键物品设定/)

  assert.match(extractor, /道具提取与分级判断/)
  assert.match(extractor, /核心物品 - 推动主线/)
  assert.match(extractor, /描述要求：写清楚功能、象征意义、剧情影响和视觉识别点。/)
  assert.match(extractor, /死神之眼徽章/)
  assert.match(extractor, /辅助物品 - 特定章节或场景使用/)
  assert.match(extractor, /医院门禁卡/)
  assert.match(extractor, /世界物品 - 丰富设定或画面识别/)
  assert.match(extractor, /手术刀/)
  assert.match(extractor, /不要按固定数量凑核心、辅助或世界物品/)
  assert.match(extractor, /道具按核心\/辅助\/世界物品思路判断价值/)

  assert.deepEqual(productionSkill.childRuleIds, ['prop_image'])
  assert.match(productionSkill.text, /单体道具参考图/)
  assert.match(productionSkill.text, /product photography \/ prop reference sheet/)
  assert.doesNotMatch(productionSkill.text, /核心物品（3-5个）- 推动主线/)
  assert.equal(existsSync(path.join(repoSkillsDir, 'prop_image', 'use', 'asset_planning', 'SKILL.md')), false)
})

test('scene_image recut keeps live-action scene guidance and locks style preset', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const activeRoot = readFileSync(path.join(repoSkillsDir, 'scene_image', 'SKILL.md'), 'utf-8')
  const placeholder = readFileSync(path.join(repoSkillsDir, 'scene_image', 'use', 'style_preset', 'SKILL.md'), 'utf-8')
  const productionSkill = loadProductionActionSkills('scene_image', repoSkillsDir)

  assert.match(activeRoot, /真人短剧场景图提示词专家/)
  assert.match(activeRoot, /上游场景信息和用户要求/)
  assert.match(activeRoot, /`location`、`time`、`prompt\/description`/)
  assert.match(activeRoot, /用户补充 prompt/)
  assert.match(activeRoot, /live-action drama location/)
  assert.match(activeRoot, /cinematic still/)
  assert.match(activeRoot, /realistic production design/)
  assert.match(activeRoot, /practical lighting/)
  assert.match(activeRoot, /natural color grading/)
  assert.match(activeRoot, /realistic materials/)
  assert.match(activeRoot, /空间环境清楚/)
  assert.match(activeRoot, /光线和氛围合理/)
  assert.match(activeRoot, /材质真实/)
  assert.match(activeRoot, /默认不要生成可识别人物或主角脸/)
  assert.match(activeRoot, /如果上游剧本内容或用户要求/)
  assert.match(activeRoot, /允许非可读的环境标识、模糊招牌、图形化标牌/)
  assert.match(activeRoot, /禁止可读文字、真实品牌、logo、字幕、水印、二维码或 UI 元素/)
  assert.match(activeRoot, /不硬编码画幅、固定景别或固定构图/)

  assert.doesNotMatch(activeRoot, /场景风格描述词模板/)
  assert.doesNotMatch(activeRoot, /风格前缀/)
  assert.doesNotMatch(activeRoot, /不包含具体物体、场景、构图/)
  assert.doesNotMatch(activeRoot, /forest, street, room/)
  assert.doesNotMatch(activeRoot, /tree, building, furniture/)
  assert.doesNotMatch(activeRoot, /wide shot, close-up, from above/)
  assert.doesNotMatch(activeRoot, /sunset, candlelight, neon lights/)
  assert.doesNotMatch(activeRoot, /长度：30-50个英文单词/)
  assert.doesNotMatch(activeRoot, /纯文本，逗号分隔，无换行/)
  assert.doesNotMatch(activeRoot, /\bANIME\b/)
  assert.doesNotMatch(activeRoot, /\b3D\b/)
  assert.doesNotMatch(activeRoot, /可复用/)
  assert.doesNotMatch(activeRoot, /一次性/)
  assert.doesNotMatch(activeRoot, /临时图/)

  assert.match(placeholder, /^enabled:\s*false$/m)
  assert.match(placeholder, /^status:\s*placeholder$/m)
  assert.match(placeholder, /^locked:\s*true$/m)
  assert.match(placeholder, /未来全局画面风格预设候选/)
  assert.match(placeholder, /生成一段通用的风格描述词，用作后续场景图像\/视频生成的\*\*风格前缀\*\*。/)
  assert.match(placeholder, /长度：30-50个英文单词/)
  assert.match(placeholder, /\*\*色调风格\*\*/)
  assert.match(placeholder, /\*\*画面质感\*\*/)
  assert.match(placeholder, /纯文本，逗号分隔，无换行，无markdown格式/)

  assert.deepEqual(productionSkill.childRuleIds, ['scene_image'])
  assert.match(productionSkill.text, /真人短剧场景图提示词专家/)
  assert.match(productionSkill.text, /live-action drama location/)
  assert.doesNotMatch(productionSkill.text, /场景风格描述词模板/)
  assert.doesNotMatch(productionSkill.text, /长度：30-50个英文单词/)
  assert.doesNotMatch(productionSkill.text, /scene_image\/use\/style_preset/)
})

test('route a rebuilt skills preserve representative source passages across active roots and locked placeholders', () => {
  const repoSkillsDir = path.resolve(process.cwd(), '../skills')
  const readRepoSkill = (skillId: string) => readFileSync(path.join(repoSkillsDir, skillId, 'SKILL.md'), 'utf-8')
  const requiredPassages: Record<string, string[]> = {
    script_rewriter: [
      '保持当前集内部的时间线、因果关系和人物状态合理衔接',
      '物品名称必须统一，不要使用同义词',
      '剧本文本必须包含',
      '不要输出 JSON 数组或 markdown 代码块',
    ],
    episode_splitter: [
      '无法通过显式分集标记直接切分',
      '边界应落在事件转换、场景转换、人物目标变化、冲突升级或阶段性悬念处',
      '只能返回每集 `title`、`summary`、`start_quote`、`end_quote`',
      '正文根据 start_quote/end_quote 从导入原文切出',
    ],
    extractor: [
      '制片助理、选角导演和资产统筹',
      '必须只输出一个 JSON 对象',
      '"characters": []',
      '"absent_reasons": {',
      '`source_quote`',
      '`classification_reason`',
      '`related_character_name`',
      '核心物品 - 推动主线',
      '死神之眼徽章',
      '辅助物品 - 特定章节或场景使用',
      '医院门禁卡',
      '世界物品 - 丰富设定或画面识别',
      '手术刀',
    ],
    storyboard_breaker: [
      '你是一位世界级的电影导演和摄影指导 (Director of Photography)。',
      '最终输出必须使用下列分镜字段',
      '不要使用旧字段 `shotNumber`、`shotSize`、`visualDescription`',
      'episode.minimum_duration',
      '每个分镜时长：严格控制在 **1-4 秒** 之间',
    ],
    storyboard_refiner: [
      '你是一位专业的影视分镜师和摄影指导 (Storyboard Artist & DoP)。',
      '当前 `update_storyboard` 可接收的字段更新对象',
      '不要使用旧字段 `shotNumber`、`shotSize`、`visualDescription`',
      '**肢体状态连贯性**：相邻分镜中，角色的身体姿势、位置状态应保持一致（除非有动作变化）',
      '可选的景别：大远景、远景、全景、中景、中近景、近景、特写、大特写。',
    ],
	    character_image: [
	      '角色基准三视图',
	      'CHARACTER THREE-VIEW GENERATION TASK:',
	      'CONSISTENT CHARACTER DESIGN - All three views must show the SAME character',
	      'Full body standing pose',
	      'PRODUCTION BASELINE - The result is the character identity baseline',
	    ],
	    scene_image: [
	      '真人短剧场景图提示词专家',
	      '上游场景信息和用户要求',
	      'live-action drama location',
	      'realistic production design',
	      '允许非可读的环境标识、模糊招牌、图形化标牌',
	    ],
    storyboard_image: [
      'Create a professional cinematic storyboard ${gridLayout} grid layout at 2K resolution.',
      'CRITICAL NEGATIVE CONSTRAINTS (MUST FOLLOW):',
      'Each panel MUST depict a DIFFERENT scene/angle/moment',
      'NO text, NO speech bubbles, NO dialogue boxes',
      'NO subtitles, NO captions, NO watermarks',
    ],
	    video_prompt: [
	      '最终 Seedance prompt body 使用中文',
	      '实际 provider-facing prompt 以 source-backed 中文 prompt 形态为准',
	      '用户原始对白逐字保留',
	      '如果输入本身是英文，不自动机器翻译',
	      '15 秒是上限，不是默认目标',
	      '不要分 `Skeleton A/B`',
	      '每个画面行都用同一套槽位',
	      '每个引用素材必须有明确职责',
	      '素材冲突时优先按这些控制面拆开',
	      '一致性是 root 级硬能力',
	      'prompt 太满时按这个顺序删',
	      '三细节法：强短剧镜头通常需要两到三类具体信息',
	      '多 shot 要写清衔接',
	      '如果一个镜头内部要保持连续运镜跨多个 beat',
	      '动作要有因果链',
	      '对白、旁白、内心独白、多 Speaker、口型和声音',
	      '图片驱动不是“让图片动起来”',
	      '图里最有戏的点是什么',
	      '`首 / 中 / 尾 / 反 / 闪`',
	      '不要默默裁切掉戏眼',
	      'Seedance 常规单条生成窗口按 4-15 秒思考',
	      '默认生产语境是 **真人出海短剧**',
	      '`custom_repair_shot_id`：按 continuity repair 写；第一优先级是桥接问题镜头',
	      'source_path: `snapshots/dexhunter-seedance2-skill/zh/SKILL.md:366-378`',
	      'source_path: `snapshots/zhaihao118-seedance2-chrome-extensions/docs/skill-task-submit.md:30-55,152-152`',
	      'source_path: `snapshots/_clones/YouMind-OpenLab_awesome-seedance-2-prompts/README_zh.md:81-99`',
	      'source_path: `snapshots/_clones/HuyLe82US_awesome-seedance-prompts/prompts/06-drama-romance/three-micro-episodes-of-love-conflict.md:15-34`',
	      'source_path: `snapshots/_clones/HuyLe82US_awesome-seedance-prompts/prompts/06-drama-romance/three-micro-episodes-of-love-conflict.md:35-55`',
	      'source_path: `snapshots/_clones/EvoLinkAI_awesome-seedance-2-guide/use-cases/zh-CN/05-video-extension.md:73-86`',
	      'source_path: `docs/skill-research/runtime-compat-notes.md:10-12,19-25`',
	      '六个小时……我尽力了。',
	      '静默、纯音效和 SFX-only 写法',
	      '自然停顿在 200-400 毫秒之间',
	      'I gave you a chance',
	      'Only the sound of rain and their breathing fills the corridor',
	      '向前延长10s',
	      '`图片1` 必须与 `referenceFiles` 数组中对应图片的 `fileName` 完全一致',
	      '从哪里开始、怎么移动、碰到什么、怎么结束',
	    ],
    grid_prompt_generator: [
      'Character facial expressions reference sheet, 3x3 grid layout showing 9 different facial expressions',
      'CHARACTER THREE-VIEW GENERATION TASK:',
      'CRITICAL REQUIREMENTS:',
      '3x3 grid composition',
    ],
    prop_image: [
      '单体道具参考图',
      'product photography / prop reference sheet',
      '材质、形状、比例、功能、年代感和剧情作用',
      '不生成人物、手持动作、角色穿戴效果或大场景叙事画面',
      '不生成可读文字、说明标签、字幕、logo、UI、水印',
    ],
    voice_assigner: [
      '配音导演和角色音色分配专家',
      '只从 `list_voices` 返回的可用音色中选择',
      '同一合并角色身份必须使用同一个音色',
      '主角、反派、导师、核心亲友等高频角色',
      '不生成配音音频，不调用音频生成服务',
    ],
  }

  for (const [skillId, passages] of Object.entries(requiredPassages)) {
    const content = readRepoSkill(skillId)
    for (const passage of passages) {
      assert.match(content, new RegExp(passage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${skillId} must preserve AIYOU source passage: ${passage}`)
    }
  }

		  const scriptGenerationPlaceholder = readFileSync(path.join(repoSkillsDir, 'script_rewriter', 'use', 'script_generation', 'SKILL.md'), 'utf-8')
		  const imageRestorationPlaceholder = readFileSync(path.join(repoSkillsDir, 'video_prompt', 'use', 'image_restoration', 'SKILL.md'), 'utf-8')
			  const characterReferencePlaceholder = readFileSync(path.join(repoSkillsDir, 'character_image', 'use', 'character_reference_sheet', 'SKILL.md'), 'utf-8')
			  const sceneStylePresetPlaceholder = readFileSync(path.join(repoSkillsDir, 'scene_image', 'use', 'style_preset', 'SKILL.md'), 'utf-8')
		  const placeholderPassages = [
	    '你的任务是根据用户的核心创意和约束条件，创建一个引人入胜的**中文剧本大纲**。',
	    '你的任务是根据提供的【剧本大纲】和【指定章节】，将该章节拆分为 N 个具体的剧集脚本。',
	    '请直接输出一个 **JSON 数组**',
	    '每分钟时长需要 **200-250字** 的详细剧本内容',
	    '❌ 错误：一会儿叫"脊骨"，一会儿叫"灵骨"',
	    '* 增加更详细的场景描述（环境、光影、氛围）',
	    '在每集的continuityNote中明确说明本集与剧情主线的衔接关系。',
	    '本剧为 **{TotalEpisodes} 集**，需要规划 **{ChapterCount} 个章节**',
	    '**A. 核心物品 - 推动主线**',
	    '> **死神之眼徽章**',
	    '第20-25集：中期转折/角色关系巨变',
	    '每章必须包含明确的起承转合',
	    '在创作中请始终贯彻[Visual Style]的视觉美学',
	  ]
	  for (const passage of placeholderPassages) {
    assert.match(
      scriptGenerationPlaceholder,
      new RegExp(passage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      `script_generation placeholder must preserve moved source passage: ${passage}`,
    )
	  }
	  const imageRestorationPassages = [
	    'CRITICAL IMAGE RESTORATION TASK:',
		    'Input is a low-resolution crop. Your goal is to UPSCALE and RESTORE it to 4K quality.',
		    'STRICTLY PRESERVE the original composition, character pose, camera angle, and object placement.',
		    'Add skin texture and realistic details matching the description: "${prompt}".',
		    'Ensure the style matches: "${upstreamContextStyle || \'Cinematic, High Fidelity\'}".',
		    'Only enhance existing pixels, do not invent new geometry.',
		  ]
		  for (const passage of imageRestorationPassages) {
		    assert.match(
		      imageRestorationPlaceholder,
		      new RegExp(passage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
		      `image_restoration placeholder must preserve moved source passage: ${passage}`,
		    )
		  }
			  const characterReferencePassages = [
			    'Professional portrait photography, photorealistic human, cinematic photography, professional headshot',
			    'PORTRAIT COMPOSITION: Professional headshot composition, head and shoulders only, facial expressions focus.',
			    'Character facial expressions reference sheet, 3x3 grid layout showing 9 different facial expressions',
			    'Character Face Description: {APPEARANCE}',
			    'Close-up portrait shots ONLY (head and shoulders)',
			    'NO full body, NO lower body, NO legs',
			    'Consistent character design across all 9 expressions',
			    '3x3 grid composition',
			    '角色造型/状态变体参考资产',
		    '只改变服装、妆造、伤痕、年龄阶段、剧情状态',
		    '输出挂在同一角色下，不创建新角色',
		  ]
			  for (const passage of characterReferencePassages) {
			    assert.match(
			      characterReferencePlaceholder,
			      new RegExp(passage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
			      `character_reference_sheet placeholder must preserve moved source passage: ${passage}`,
			    )
			  }
		  const sceneStylePresetPassages = [
		    '生成一段通用的风格描述词，用作后续场景图像/视频生成的**风格前缀**。',
		    '这段描述词不包含具体场景内容，只包含画风、渲染质量、色调、光影等抽象风格元素。',
		    '长度：30-50个英文单词',
		    'REAL: photorealistic style, cinematic',
		    'ANIME: anime style, anime background art',
		    '3D: 3d render, octane render',
		    '**色调风格**',
		    '**画面质感**',
		    '❌ 具体光源：sunset, candlelight, neon lights',
		    '纯文本，逗号分隔，无换行，无markdown格式',
		  ]
		  for (const passage of sceneStylePresetPassages) {
		    assert.match(
		      sceneStylePresetPlaceholder,
		      new RegExp(passage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
		      `style_preset placeholder must preserve moved source passage: ${passage}`,
		    )
		  }
			})
