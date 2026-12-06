import { loadProductionActionSkills, type ProductionActionSkillId } from '../agents/skills.js'
import { db, schema } from '../db/index.js'
import { eq, inArray } from 'drizzle-orm'
import {
  buildCharacterImagePrompt,
  buildPropImagePrompt,
  buildSceneImagePrompt,
} from './asset-prompts.js'
import {
  compactPromptText,
  renderPromptTemplate,
  resolvePromptTemplate,
} from './prompt-templates.js'
import { listReferenceEntriesForStoryboard } from './asset-reference-names.js'
import { buildVideoPromptStructuredInput } from './video-prompt-structured-input.js'

export type ProductionActionId = ProductionActionSkillId

export interface ProductionPromptSourceEvidence {
  schema_version: 'routea_core_prompt_source_v1'
  production_action: ProductionActionId
  final_prompt_saved: true
  final_prompt_field: 'prompt'
  primary_rule_id: string | null
  child_rule_ids: string[]
  selected_style_rule_ids: string[]
  selected_use_rule_ids: string[]
  source_order: Array<'skill' | 'structured_input' | 'template' | 'user_override'>
  sources: Record<string, unknown>
  final_prompt_length: number
}

export interface BuildProductionPromptOptions {
  action: ProductionActionId
  dramaId?: number | null
  provider?: string | null
  model?: string | null
  input: Record<string, any>
  userOverride?: unknown
  skillsDir?: string
}

export interface BuildProductionPromptResult {
  finalPrompt: string
  promptSourceEvidence: ProductionPromptSourceEvidence
}

function text(value: unknown) {
  return String(value ?? '').trim()
}

function compactLines(lines: unknown[]) {
  return lines.map(text).filter(Boolean).join('\n')
}

function jsonBlock(value: unknown) {
  return JSON.stringify(value, null, 2)
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? id : null
}

function firstValue<T>(...values: T[]) {
  return values.find(value => value != null && text(value) !== '')
}

function loadStoryboard(storyboardId?: number | null) {
  if (!storyboardId) return null
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  return storyboard || null
}

function loadScene(sceneId?: number | null) {
  if (!sceneId) return null
  const [scene] = db.select().from(schema.scenes)
    .where(eq(schema.scenes.id, sceneId))
    .all()
  return scene || null
}

function loadSegment(segmentId?: number | null) {
  if (!segmentId) return null
  const [segment] = db.select().from(schema.segments)
    .where(eq(schema.segments.id, segmentId))
    .all()
  return segment || null
}

function loadSegmentStoryboards(segmentId?: number | null) {
  if (!segmentId) return []
  const links = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, segmentId))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  const storyboardIds = links.map(link => link.storyboardId)
  if (!storyboardIds.length) return []
  const storyboards = db.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.id, storyboardIds))
    .all()
  const byId = new Map(storyboards.map(storyboard => [storyboard.id, storyboard]))
  return links
    .map(link => byId.get(link.storyboardId))
    .filter(Boolean)
}

function loadCustomRepairShot(customRepairShotId?: number | null) {
  if (!customRepairShotId) return null
  const [repairShot] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, customRepairShotId))
    .all()
  return repairShot || null
}

function storyboardReferenceNames(storyboardId?: number | null) {
  if (!storyboardId) return { characters: [] as string[], scenes: [] as string[], props: [] as string[], all: [] as string[] }
  const entries = listReferenceEntriesForStoryboard(storyboardId)
  const names = (kind: string) => entries
    .filter(item => item.kind === kind)
    .map(item => `@${item.refName}`)
  return {
    characters: names('character'),
    scenes: names('scene'),
    props: names('prop'),
    all: entries.map(item => `@${item.refName}`),
  }
}

function resolveCharacterInput(input: Record<string, any>) {
  return input.character || input.asset || input
}

function resolveSceneInput(input: Record<string, any>) {
  return input.scene || input.asset || input
}

function resolvePropInput(input: Record<string, any>) {
  return input.prop || input.asset || input
}

function resolveStoryboardInput(input: Record<string, any>) {
  const storyboard = input.storyboard || loadStoryboard(positiveId(input.storyboardId ?? input.storyboard_id))
  if (!storyboard) return null
  const scene = input.scene || loadScene(positiveId(storyboard.sceneId))
  const refs = input.references || storyboardReferenceNames(storyboard.id)
  const frameType = text(input.frameType ?? input.frame_type)
  const layout = frameType.includes('2x3') ? '2x3' : frameType.includes('3x3') ? '3x3' : ''
  return { storyboard, scene, refs, frameType, layout }
}

function buildCharacterTemplatePrompt(input: Record<string, any>, dramaId?: number | null, provider?: string | null) {
  const character = resolveCharacterInput(input)
  return {
    entityType: 'character',
    entityId: positiveId(character.id),
    templateType: 'character_image',
    structuredInput: {
      id: positiveId(character.id),
      name: character.name || '',
      appearance: character.appearance || '',
      description: character.description || '',
      personality: character.personality || '',
      image_prompt: character.imagePrompt || character.image_prompt || '',
    },
    templatePrompt: buildCharacterImagePrompt({
      name: character.name || '',
      appearance: character.appearance || '',
      description: character.description || '',
      personality: character.personality || '',
    }, resolvePromptTemplate('character_image', { dramaId, provider })),
  }
}

function buildSceneTemplatePrompt(input: Record<string, any>, dramaId?: number | null, provider?: string | null) {
  const scene = resolveSceneInput(input)
  return {
    entityType: 'scene',
    entityId: positiveId(scene.id),
    templateType: 'scene_image',
    structuredInput: {
      id: positiveId(scene.id),
      location: scene.location || '',
      time: scene.time || '',
      description: scene.description || '',
      prompt: scene.prompt || '',
    },
    templatePrompt: buildSceneImagePrompt({
      location: scene.location || '',
      time: scene.time || '',
      description: scene.description || '',
      prompt: scene.prompt || '',
    }, resolvePromptTemplate('scene_image', { dramaId, provider })),
  }
}

function buildPropTemplatePrompt(input: Record<string, any>, dramaId?: number | null, provider?: string | null) {
  const prop = resolvePropInput(input)
  return {
    entityType: 'prop',
    entityId: positiveId(prop.id),
    templateType: 'prop_image',
    structuredInput: {
      id: positiveId(prop.id),
      name: prop.name || '',
      type: prop.type || '',
      description: prop.description || '',
      prompt: prop.prompt || '',
    },
    templatePrompt: buildPropImagePrompt({
      name: prop.name || '',
      type: prop.type || '',
      description: prop.description || '',
      prompt: prop.prompt || '',
    }, resolvePromptTemplate('prop_image', { dramaId, provider })),
  }
}

function buildStoryboardImageTemplatePrompt(input: Record<string, any>, dramaId?: number | null, provider?: string | null) {
  const context = resolveStoryboardInput(input)
  const storyboard = context?.storyboard || {}
  const scene = context?.scene || {}
  const refs = context?.refs || { characters: [], scenes: [], props: [], all: [] }
  const layout = context?.layout || ''
  const panelCount = layout === '2x3' ? 6 : layout === '3x3' ? 9 : null
  const frameHint = layout && panelCount
    ? `${layout} 连续故事板图，exactly ${panelCount} visible panels，所有格子完整可见、不合并、不缺失；保持角色、场景、道具和参考图一致；no text, no watermark`
    : '单张故事板图，画面必须对应本镜头；保持角色、场景、道具和参考图一致；no text, no watermark'
  return {
    entityType: 'storyboard',
    entityId: positiveId(storyboard.id ?? input.storyboardId ?? input.storyboard_id),
    templateType: 'shot_frame',
    structuredInput: {
      id: positiveId(storyboard.id ?? input.storyboardId ?? input.storyboard_id),
      title: storyboard.title || '',
      description: storyboard.description || '',
      image_prompt: storyboard.imagePrompt || storyboard.image_prompt || '',
      action: storyboard.action || '',
      result: storyboard.result || '',
      atmosphere: storyboard.atmosphere || '',
      dialogue: storyboard.dialogue || '',
      shot_type: storyboard.shotType || storyboard.shot_type || '',
      angle: storyboard.angle || '',
      movement: storyboard.movement || '',
      location: firstValue(storyboard.location, scene.location),
      time: firstValue(storyboard.time, scene.time),
      references: refs.all,
      frame_type: context?.frameType || '',
      layout,
    },
    templatePrompt: renderPromptTemplate(resolvePromptTemplate('shot_frame', { dramaId, provider }), {
      title: storyboard.title || '',
      description: storyboard.imagePrompt || storyboard.image_prompt || storyboard.description || '',
      characters: refs.characters.join('、'),
      props: refs.props.join('、'),
      location: firstValue(storyboard.location, scene.location) || refs.scenes.join('、'),
      time: firstValue(storyboard.time, scene.time) || '',
      action: storyboard.action || '',
      atmosphere: storyboard.atmosphere || '',
      frame_hint: frameHint,
    }),
  }
}

function buildActionContext(options: BuildProductionPromptOptions) {
  if (options.action === 'character_image') {
    return buildCharacterTemplatePrompt(options.input, options.dramaId, options.provider)
  }
  if (options.action === 'scene_image') {
    return buildSceneTemplatePrompt(options.input, options.dramaId, options.provider)
  }
  if (options.action === 'prop_image') {
    return buildPropTemplatePrompt(options.input, options.dramaId, options.provider)
  }
  if (options.action === 'storyboard_image') {
    return buildStoryboardImageTemplatePrompt(options.input, options.dramaId, options.provider)
  }
  return buildVideoPromptStructuredInput(options.input)
}

function buildFinalPrompt(parts: {
  action: ProductionActionId
  skillText: string
  structuredInput: unknown
  templatePrompt: string
  userOverride: string
}) {
  const labels: Record<ProductionActionId, string> = {
    character_image: '角色图生成',
    scene_image: '场景图生成',
    prop_image: '道具图生成',
    storyboard_image: '故事板图生成',
    video_prompt: '视频 Prompt 生成',
  }
  return compactLines([
    `生产动作：${labels[parts.action]}（${parts.action}）`,
    parts.skillText ? `【本环节 Skill 规则】\n${parts.skillText}` : '',
    `【结构化输入】\n${jsonBlock(parts.structuredInput)}`,
    parts.templatePrompt ? `【内部基础拼装】\n${parts.templatePrompt}` : '',
    parts.userOverride ? `【用户补充要求】\n${parts.userOverride}` : '',
    '请把以上内容作为同一条最终生成提示词执行；不得忽略本环节 Skill 规则，也不得用用户补充要求覆盖结构化事实。',
  ])
}

function normalizeDurationSeconds(value: unknown, fallback = 5) {
  const parsed = Math.round(Number(value ?? fallback))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function videoField(source: any, ...keys: string[]) {
  for (const key of keys) {
    const value = text(source?.[key])
    if (value) return value
  }
  return ''
}

function resolveLegacyExistingVideoPrompt(actionContext: ReturnType<typeof buildActionContext>, input: Record<string, any>) {
  if (actionContext.templateType !== 'video_prompt') return ''
  const structuredInput = (actionContext.structuredInput || {}) as Record<string, any>
  const existingStructuredPrompt = compactPromptText(videoField(structuredInput, 'video_prompt', 'videoPrompt'))
  if (existingStructuredPrompt) return existingStructuredPrompt

  if (actionContext.entityType === 'storyboard') {
    const storyboard = input.storyboard || loadStoryboard(positiveId(input.storyboardId ?? input.storyboard_id ?? structuredInput.id))
    return compactPromptText(videoField(storyboard, 'video_prompt', 'videoPrompt'))
  }

  if (actionContext.entityType === 'segment') {
    const segment = input.segment || loadSegment(positiveId(input.segmentId ?? input.segment_id ?? structuredInput.id))
    return compactPromptText(videoField(segment, 'video_prompt', 'videoPrompt'))
  }

  if (actionContext.entityType === 'custom_repair_shot') {
    const repairShot = input.customRepairShot
      || input.custom_repair_shot
      || loadCustomRepairShot(positiveId(input.customRepairShotId ?? input.custom_repair_shot_id ?? structuredInput.id))
    return compactPromptText(videoField(repairShot, 'video_prompt', 'videoPrompt'))
  }

  return ''
}

function renderVideoShot(shot: any, index: number, userOverride = '') {
  const duration = normalizeDurationSeconds(shot.duration, 5)
  const title = videoField(shot, 'title')
  const location = videoField(shot, 'location')
  const time = videoField(shot, 'time')
  const shotType = videoField(shot, 'shot_type', 'shotType')
  const angle = videoField(shot, 'angle')
  const movement = videoField(shot, 'movement')
  const description = videoField(shot, 'description')
  const action = videoField(shot, 'action')
  const result = videoField(shot, 'result')
  const existingPrompt = compactPromptText(videoField(shot, 'video_prompt', 'videoPrompt'))
  const referenceMode = videoField(shot, 'reference_mode', 'referenceMode')
  const dialogue = videoField(shot, 'dialogue')
  const sfx = [
    videoField(shot, 'sound_effect', 'soundEffect'),
    videoField(shot, 'atmosphere'),
  ].filter(Boolean).join('; ')

  const scene = [
    title ? `镜头意图：${title}` : '',
    location || time ? `场景：${[location, time].filter(Boolean).join('，')}` : '',
    shotType ? `景别：${shotType}` : '',
    angle ? `机位角度：${angle}` : '',
    movement ? `运镜：${movement}` : '',
    referenceMode ? `参考模式：${referenceMode}。` : '',
    shot.first_frame_url_provided ? '首帧参考：已提供。' : '',
    shot.last_frame_url_provided ? '尾帧参考：已提供。' : '',
    description,
    action ? `动作推进：${action}` : '',
    result ? `结束状态：${result}` : '',
    existingPrompt,
    userOverride ? `用户补充：${userOverride}` : '',
    '保持角色身份、服装、道具、空间方位、光线和运镜连续稳定。不要字幕、说明文字、水印、logo、二维码或 UI 文案。',
  ].filter(Boolean).join(' ')

  return compactLines([
    `镜头 ${index + 1}：`,
    `时长：${duration}秒`,
    `画面：${scene}`,
    dialogue ? `对白：${dialogue}` : '',
    sfx ? `音效：${sfx}` : '',
  ])
}

function buildVideoProviderPrompt(parts: {
  structuredInput: any
  templatePrompt: string
  userOverride: string
}) {
  const input = parts.structuredInput || {}
  const rawShots = Array.isArray(input.shots) && input.shots.length ? input.shots : [input]
  const existingPrompt = compactPromptText(videoField(input, 'video_prompt', 'videoPrompt'))
  const sharedExistingPrompt = rawShots.length > 1 ? existingPrompt : ''
  const shots = rawShots.map((shot: any, index: number) => renderVideoShot({
    ...shot,
    duration: shot.duration ?? input.duration,
    video_prompt: shot.video_prompt || shot.videoPrompt || (rawShots.length === 1 ? existingPrompt : '') || parts.templatePrompt,
  }, index, parts.userOverride))

  return [
    '风格：真人电影感短剧，真实动作，自然实景光线，色调连续，角色身份和服装稳定，道具与场景连续，画面干净稳定，无闪烁、无扭曲、无多余肢体、无脸部漂移。',
    sharedExistingPrompt ? `已有视频提示：${sharedExistingPrompt}` : '',
    '',
    shots.join('\n\n'),
  ].join('\n')
}

export function buildProductionPrompt(options: BuildProductionPromptOptions): BuildProductionPromptResult {
  const actionContext = buildActionContext(options)
  const skills = loadProductionActionSkills(options.action, options.skillsDir)
  const userOverride = text(options.userOverride)
  const legacyExistingVideoPrompt = options.action === 'video_prompt'
    ? resolveLegacyExistingVideoPrompt(actionContext, options.input)
    : ''
  const structuredInput = legacyExistingVideoPrompt
    ? {
        ...(actionContext.structuredInput as Record<string, any>),
        video_prompt: (actionContext.structuredInput as Record<string, any>)?.video_prompt
          || (actionContext.structuredInput as Record<string, any>)?.videoPrompt
          || legacyExistingVideoPrompt,
      }
    : actionContext.structuredInput
  // User-facing video generation uses /prompts/video/compile so the user can preview
  // and confirm the exact provider prompt. Keep this branch only for the automatic
  // episode pipeline until that path gets its own compile migration.
  const finalPrompt = options.action === 'video_prompt'
    ? buildVideoProviderPrompt({
        structuredInput,
        templatePrompt: actionContext.templatePrompt,
        userOverride,
      })
    : buildFinalPrompt({
        action: options.action,
        skillText: skills.text,
        structuredInput,
        templatePrompt: actionContext.templatePrompt,
        userOverride,
      })

  const promptSourceEvidence: ProductionPromptSourceEvidence = {
    schema_version: 'routea_core_prompt_source_v1',
    production_action: options.action,
    final_prompt_saved: true,
    final_prompt_field: 'prompt',
    primary_rule_id: skills.primaryRuleId,
    child_rule_ids: skills.childRuleIds,
    selected_style_rule_ids: [],
    selected_use_rule_ids: [],
    source_order: ['skill', 'structured_input', 'template', 'user_override'],
    sources: {
      skill: {
        included: !!skills.text,
        requested_skill_ids: skills.requestedSkillIds,
        primary_rule_id: skills.primaryRuleId,
        child_rule_ids: skills.childRuleIds,
        content_length: skills.contentLength,
      },
      structured_input: {
        included: true,
        entity_type: actionContext.entityType,
        entity_id: actionContext.entityId,
      },
      template: {
        included: !!actionContext.templatePrompt,
        template_type: actionContext.templateType,
      },
      user_override: {
        included: !!userOverride,
        content_length: userOverride.length,
      },
    },
    final_prompt_length: finalPrompt.length,
  }

  return {
    finalPrompt,
    promptSourceEvidence,
  }
}
