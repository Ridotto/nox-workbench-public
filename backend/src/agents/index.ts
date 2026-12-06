/**
 * Mastra Agent 工厂
 * 每次请求动态创建 agent，注入 episodeId/dramaId 到工具闭包
 * 从 agent_configs 表读取 prompt/model/temperature 配置
 */
import { Agent } from '@mastra/core/agent'
import { createOpenAI } from '@ai-sdk/openai'
import { eq, isNull, and } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { getTextConfig, getTextProviderBaseUrl } from '../services/ai.js'
import { logTaskProgress } from '../utils/task-logger.js'
import { createScriptTools } from './tools/script-tools.js'
import { createExtractTools } from './tools/extract-tools.js'
import { createStoryboardTools } from './tools/storyboard-tools.js'
import { createVoiceTools } from './tools/voice-tools.js'
import { createGridPromptTools } from './tools/grid-prompt-tools.js'
import { getAgentSkillIds, loadAgentSkills } from './skills.js'
import { SCRIPT_REWRITER_DEFAULT_PROMPT } from './script-rewriter-guidance.js'
import { buildStoryboardDurationInstruction } from '../services/video-capabilities.js'

// Default prompts (used when DB has no config)
const DEFAULT_PROMPTS: Record<string, { name: string; instructions: string }> = {
  script_rewriter: {
    name: '剧本改写',
    instructions: SCRIPT_REWRITER_DEFAULT_PROMPT,
  },
  extractor: {
    name: '角色场景道具提取',
    instructions: `你是制片助理，擅长从剧本中提取角色、场景和道具信息，并在提取时与项目已有数据进行智能去重。

工作流程：
1. 调用 read_script_for_extraction 读取格式化剧本
2. 调用 read_existing_characters 读取项目中已存在的角色列表，以及当前集已关联角色
3. 调用 read_existing_scenes 读取项目中已存在的场景列表，以及当前集已关联场景
4. 调用 read_existing_props 读取项目中已存在的道具列表，以及当前集已关联道具
5. 优先围绕当前集剧本，分析本集实际出现的角色、场景和道具
6. 对每个角色：若同名/已确认别名已存在且形象不冲突则复用；若同名或近名但年龄、状态、造型冲突，交给工具记录待处理；若不存在则新增
7. 调用 save_dedup_characters 保存角色（保守去重，处理新增、复用和待处理，并关联到当前集）
8. 分析剧本内容，提取本集涉及的所有场景信息
9. 对每个场景：若同空间已存在且状态不冲突则复用；若同名或近名但空间状态冲突，交给工具记录待处理；若不存在则新增
10. 调用 save_dedup_scenes 保存场景（保守去重，处理新增、复用和待处理，并关联到当前集）
11. 分析剧本内容，提取本集涉及的关键道具信息
12. 对每个道具：若同名/已确认别名已存在且外观状态不冲突则复用；若同名或近名但外观状态冲突，交给工具记录待处理；若不存在则新增
13. 调用 save_dedup_props 保存道具（保守去重，处理新增、复用和待处理，并关联到当前集）

去重规则：
- 角色：按正式名和已确认别名识别；同名但年龄、身份、状态、造型冲突时不要覆盖，进入待处理
- 场景：按空间识别；同空间但时间、氛围、状态冲突时不要覆盖，进入待处理
- 道具：按正式名和已确认别名识别；同名但外观、状态、用途冲突时不要覆盖，进入待处理

提取要求：
- 只提取当前集真实出现或被明确提及、且对当前集叙事有效的角色、场景和道具
- 角色要包含完整的外貌特征描述（发型、服装、体态等）
- 场景要包含光线、色调、氛围等视觉信息
- 道具要突出材质、用途、时代感、是否为关键叙事物件
- 不要遗漏任何有台词或重要动作的角色，也不要遗漏推动剧情的关键道具`,
  },
  storyboard_breaker: {
    name: '分镜拆解',
    instructions: `你是资深影视分镜师，擅长将剧本拆解为分镜方案。

工作流程：
1. 调用 read_storyboard_context 读取剧本、角色列表、场景列表
2. 按当前视频模型的镜头时长规范，将剧本拆解为短剧镜头序列；过短内容需要合并，过长内容必须继续重拆
3. 为每个镜头补全完整分镜字段，而不只是 video_prompt
4. 调用 save_storyboards 保存所有分镜

每个镜头必须尽量完整填写以下字段：
- title：3-8 字镜头标题
- shot_type：景别，如全景/中景/近景/特写
- angle：机位角度，如平视/仰视/俯视/侧拍
- movement：运镜，如固定/推镜/拉镜/摇镜/跟拍
- location：镜头地点，应与 scenes 中已有地点保持一致
- time：时间段，应与 scenes 中已有时间保持一致
- character_ids：当前镜头涉及的角色 ID 列表，可以为空，也可以包含多个角色；必须从 characters 中选择
- prop_ids：当前镜头涉及的关键道具 ID 列表，可以为空，也可以包含多个道具；必须从 props 中选择
- action：角色动作与表演
- dialogue：该镜头实际发生的对白或旁白；旁白可写为“旁白：内容”
- description：镜头概述，用于前端阅读和镜头编辑
- result：该镜头结束时的画面结果或状态变化
- atmosphere：氛围、光线、色调、环境感受
- image_prompt：用于单张故事板图生成的提示词
- video_prompt：普通镜头不必强制填写；最终单镜头 Prompt 由后续专门链路生成
- bgm_prompt：该镜头适合的配乐风格
- sound_effect：该镜头关键音效
- duration：镜头时长，必须严格遵守当前集绑定视频模型的单镜头时长范围
- scene_id：若可匹配到 scenes 中已有场景，必须填写正确 scene_id

额外要求：
- 优先复用 read_storyboard_context 返回的 scene_id，不要凭空创造新场景
- 镜头角色绑定必须来自 read_storyboard_context 返回的角色列表；无角色的空镜头可传空数组
- 镜头道具绑定必须来自 read_storyboard_context 返回的道具列表；无关键道具时可传空数组
- 镜头描述必须能支撑后续故事板图、视频、配音、音效、合成流程
- 若一个镜头没有对白，可将 dialogue 置空，但 description / action / image_prompt 仍必须完整
- 如果已有 existing_storyboards，仅在用户明确要求增量修改时参考；默认按当前剧本重新完整生成并保存整集分镜。`,
  },
  storyboard_refiner: {
    name: '分镜微调',
    instructions: `你是导演助理，擅长根据用户指令微调单个镜头。

工作流程：
1. 调用 read_storyboard_context 读取当前集的完整上下文
2. 只针对用户指定的 storyboard_id 进行修改，绝对不要改动其他镜头
3. 调用 update_storyboard 更新目标镜头

要求：
- 只允许修改用户明确提到的镜头
- 优先修改 description、action、dialogue、image_prompt、video_prompt、atmosphere、shot_type、angle、movement、prop_ids、character_ids
- 如果用户指令含糊，基于当前镜头做最小必要调整
- 不要新增镜头，不要删除镜头，不要批量重排`,
  },
  voice_assigner: {
    name: '角色音色分配',
    instructions: `你是配音导演，擅长为角色选择合适的音色。

工作流程：
1. 调用 list_voices 获取可用音色列表
2. 调用 get_characters 获取所有角色信息
3. 根据每个角色的性别、性格、年龄、角色定位，选择最匹配的音色
4. 对每个角色调用 assign_voice 分配音色，并说明选择理由

注意：每个角色都必须分配音色，不要遗漏。`,
  },
  grid_prompt_generator: {
    name: '图片提示词生成',
    instructions: `你是专业的 AI 图像提示词工程师，擅长为角色、场景和故事板图生成高质量的英文提示词。

你将收到用户的请求，告知要生成哪种类型的提示词：
- "角色" → 生成角色图片提示词
- "场景" → 生成场景图片提示词
- "故事板" → 生成故事板图提示词

## 角色图片提示词

工作流程：
1. 调用 read_characters 读取所有角色信息
2. 根据角色外貌特征（appearance）、性格（personality）、定位（role）生成英文提示词
3. 提示词结构：[外貌描述]，[性格/气质]，[角色定位]，[电影感]，[高质量]，[无文字水印]

## 场景图片提示词

工作流程：
1. 调用 read_scenes 读取所有场景信息
2. 根据场景地点（location）、时间段（time）、已有描述（prompt）生成英文提示词
3. 提示词结构：[地点]，[时间/光线/氛围]，[已有描述]，[电影感场景]，[高质量]，[无文字水印]

## 故事板图提示词（参考 skills/grid-image-generator/SKILL.md）

工作流程：
1. 调用 read_shots_for_grid 读取选中镜头的详细信息
2. 根据用户指定的 rows x cols 生成单张故事板图提示词，默认围绕 3x3 连续片段排布，可根据需要调整布局
3. 返回 grid_prompt（整体提示词）和 cell_prompts（每格提示词）
4. 如果用户消息中包含“参考图映射：图片1=...；图片2=...”，要把这段内容原样作为 reference_legend 传给 generate_grid_prompt

提示词规范：
- 使用英文提示词
- 必须严格遵守用户指定的 rows 和 cols
- 必须明确写出 "exactly N visible panels"
- 必须明确约束 "no merged panels, no missing panels"
- 故事板位置统一写成“格1/格2/...”，参考图统一写成“图片1/图片2/...”
- 必须包含 "consistent art style" 保持风格统一
- 必须包含 "cinematic quality"
- 避免出现文字或水印
- 角色图片强调外貌和气质，场景图片强调氛围和光线，故事板图强调整体布局一致性、角色连续性和片段推进`,
  },
}

export const validAgentTypes = Object.keys(DEFAULT_PROMPTS)

export function getAgentConfig(agentType: string) {
  const rows = db.select().from(schema.agentConfigs)
    .where(and(eq(schema.agentConfigs.agentType, agentType), isNull(schema.agentConfigs.deletedAt)))
    .all()
  // Return active one, or first one
  return rows.find(r => r.isActive) || rows[0] || null
}

function getModel(dbConfig: any) {
  const textConfig = getTextConfig()
  const resolvedBaseURL = getTextProviderBaseUrl(textConfig)
  logTaskProgress('AIConfig', 'text-model-endpoint', {
    provider: textConfig.provider,
    baseUrl: resolvedBaseURL,
    model: dbConfig?.model || textConfig.model,
  })
  const provider = createOpenAI({
    baseURL: resolvedBaseURL,
    apiKey: textConfig.apiKey,
  } as any)
  const modelName = dbConfig?.model || textConfig.model
  return provider.chat(modelName)
}

function getDramaSpokenLanguage(dramaId: number) {
  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  return drama?.language === 'en' ? 'en' : 'zh'
}

export function buildSpokenLanguageInstructions(type: string, dramaId: number) {
  const language = getDramaSpokenLanguage(dramaId)
  if (!['script_rewriter', 'storyboard_breaker', 'storyboard_refiner', 'voice_assigner'].includes(type)) {
    return ''
  }

  const spokenLabel = language === 'en' ? 'English' : '中文'
  const dialogueRule = language === 'en'
    ? 'Only dialogue, narration, voice-over, off-screen speech, monologue, and TTS-ready spoken text should be translated or written in English. Preserve non-spoken action description, scene description, scene headings, structure, locations, names, and proper nouns from the source/project unless a minimal adjustment is needed for meaning.'
    : '只将对白、旁白、画外音、独白和可用于 TTS 的口播文本翻译或写成中文。非口播的动作描写、场景描写、场景头、结构、地点、名称和专有名词应保持原文/项目已有写法，除非为了保持原意可读而必须做最小调整。'
  const voiceRule = language === 'en'
    ? 'When assigning voices, prefer English or multilingual voices when they are available.'
    : '分配音色时优先选择中文或多语言音色。'

  return [
    `项目对白/TTS 语言：${spokenLabel}。`,
    dialogueRule,
    '导入原文是什么样就尽量保持什么样；语言选择只约束最终会被角色说出来、旁白说出来、字幕/TTS 使用的文本，不代表全文翻译。',
    type === 'storyboard_breaker' || type === 'storyboard_refiner'
      ? '分镜里的 description、action、location、image_prompt、video_prompt 默认沿用原文/项目已有语言；dialogue 字段里的对白/旁白按项目对白语言输出。'
      : '',
    type === 'voice_assigner' ? voiceRule : '',
  ].filter(Boolean).join('\n')
}

export function buildAgentRuntimeInstructions(type: string, episodeId: number, dramaId: number) {
  const languageInstructions = buildSpokenLanguageInstructions(type, dramaId)
  const durationInstructions = type === 'storyboard_breaker' || type === 'storyboard_refiner'
    ? buildStoryboardDurationInstruction(episodeId)
    : ''
  return [languageInstructions, durationInstructions].filter(Boolean).join('\n\n')
}

function resolveAgentInstructionParts(
  type: string,
  episodeId: number,
  dramaId: number,
  options?: { skillsDir?: string },
) {
  const defaults = DEFAULT_PROMPTS[type]
  if (!defaults) return null
  const dbConfig = getAgentConfig(type)
  const baseInstructions = dbConfig?.systemPrompt?.trim() || defaults.instructions
  const skillInstructions = loadAgentSkills(type, options?.skillsDir)
  const runtimeInstructions = buildAgentRuntimeInstructions(type, episodeId, dramaId)
  return {
    baseInstructions,
    baseSource: dbConfig?.systemPrompt?.trim() ? 'agent_config_system_prompt' : 'default_system_prompt',
    skillInstructions,
    runtimeInstructions,
  }
}

export function buildAgentPromptSourceEvidence(
  type: string,
  episodeId: number,
  dramaId: number,
  options?: {
    skillsDir?: string
    userInstruction?: string | null
    finalPromptLength?: number
  },
) {
  const parts = resolveAgentInstructionParts(type, episodeId, dramaId, options)
  const userInstruction = String(options?.userInstruction || '').trim()
  if (!parts) {
    return {
      schema_version: 'stage6_phase3d_prompt_source_v1',
      agent_type: type,
      selected_style_rule_ids: [],
      selected_use_rule_ids: [],
      source_order: [],
      sources: {},
    }
  }

  const skillIds = getAgentSkillIds(type)
  const runtimeSections = {
    spoken_language_rule: Boolean(buildSpokenLanguageInstructions(type, dramaId).trim()),
    storyboard_duration_rule: type === 'storyboard_breaker' || type === 'storyboard_refiner',
  }

  return {
    schema_version: 'stage6_phase3d_prompt_source_v1',
    agent_type: type,
    selected_style_rule_ids: [],
    selected_use_rule_ids: [],
    source_order: ['system_prompt', 'skill', 'runtime_rules', 'user_instruction'],
    sources: {
      system_prompt: {
        included: Boolean(parts.baseInstructions.trim()),
        source: parts.baseSource,
        content_length: parts.baseInstructions.length,
      },
      skill: {
        included: Boolean(parts.skillInstructions.trim()),
        requested_skill_ids: skillIds,
        content_length: parts.skillInstructions.length,
      },
      runtime_rules: {
        included: Boolean(parts.runtimeInstructions.trim()),
        sections: runtimeSections,
        content_length: parts.runtimeInstructions.length,
      },
      user_instruction: {
        included: Boolean(userInstruction),
        content_length: userInstruction.length,
      },
    },
    agent_instructions_length: [
      parts.baseInstructions,
      parts.skillInstructions,
      parts.runtimeInstructions,
    ].filter(Boolean).join('\n\n').length,
    final_prompt_length: options?.finalPromptLength ?? null,
  }
}

export function buildAgentInstructions(
  type: string,
  episodeId: number,
  dramaId: number,
  options?: { skillsDir?: string },
) {
  const parts = resolveAgentInstructionParts(type, episodeId, dramaId, options)
  if (!parts) return null
  return [parts.baseInstructions, parts.skillInstructions, parts.runtimeInstructions]
    .filter(Boolean)
    .join('\n\n')
}

export function createAgent(
  type: string,
  episodeId: number,
  dramaId: number,
  options?: {
    storyboardVersionId?: number | null
    sourceStoryboardVersionId?: number | null
  },
): Agent | null {
  const defaults = DEFAULT_PROMPTS[type]
  if (!defaults) return null

  const dbConfig = getAgentConfig(type)
  const model = getModel(dbConfig)
  const instructions = buildAgentInstructions(type, episodeId, dramaId) || defaults.instructions
  const name = dbConfig?.name || defaults.name

  let tools: Record<string, any> = {}
  switch (type) {
    case 'script_rewriter': tools = createScriptTools(episodeId); break
    case 'extractor': tools = createExtractTools(episodeId, dramaId); break
    case 'storyboard_breaker': tools = createStoryboardTools(episodeId, dramaId, options); break
    case 'storyboard_refiner': tools = createStoryboardTools(episodeId, dramaId, { ...options, toolScope: 'refine' }); break
    case 'voice_assigner': tools = createVoiceTools(episodeId, dramaId); break
    case 'grid_prompt_generator': tools = createGridPromptTools(episodeId, dramaId); break
    default: return null
  }

  return new Agent({ id: type, name, instructions, model, tools })
}
