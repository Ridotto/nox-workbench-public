import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'

export type PromptTemplateType = 'character_image' | 'scene_image' | 'prop_image' | 'shot_frame' | 'video'

const DEFAULT_PROMPT_TEMPLATES: Record<PromptTemplateType, string> = {
  character_image: [
    '角色：{{name}}',
    '{{appearance}}',
    '{{description}}',
    '{{personality}}',
    '风格：{{style}}',
    '高质量角色立绘，正面，人物完整，consistent art style，no text，no watermark',
  ].join('；'),
  scene_image: [
    '场景：{{location}}',
    '时间：{{time}}',
    '{{prompt}}',
    '风格：{{style}}',
    '电影感场景，atmospheric lighting，high quality，consistent art style，no text，no watermark',
  ].join('；'),
  prop_image: [
    '道具：{{name}}',
    '类型：{{type}}',
    '{{description}}',
    '{{prompt}}',
    '风格：{{style}}',
    '高质量道具参考图，清晰主体，材质细节明确，product photography, consistent art style, no text, no watermark',
  ].join('；'),
  shot_frame: [
    '镜头标题：{{title}}',
    '画面描述：{{description}}',
    '角色：{{characters}}',
    '道具：{{props}}',
    '地点：{{location}}',
    '时间：{{time}}',
    '动作：{{action}}',
    '氛围：{{atmosphere}}',
    '故事板图要求：{{frame_hint}}',
  ].join('；'),
  video: [
    '镜头标题：{{title}}',
    '画面描述：{{description}}',
    '动作：{{action}}',
    '对白：{{dialogue}}',
    '角色：{{characters}}',
    '道具：{{props}}',
    '地点：{{location}}',
    '时间：{{time}}',
    '时长：{{duration}}秒',
    '请输出适合 {{model}} 的视频提示词，强调 cinematic motion, continuity, no text watermark',
  ].join('；'),
}

function compactText(value: unknown) {
  return String(value ?? '').trim()
}

export function compactPromptText(value: unknown) {
  return compactText(value)
    .replace(/[；\s]*；+/g, '；')
    .replace(/^；|；$/g, '')
    .trim()
}

const VIDEO_PROMPT_FINAL_MARKERS = [
  '镜头标题：',
  '画面描述：',
  '动作：',
  '对白：',
  '角色：',
  '道具：',
  '地点：',
  '时间：',
  '时长：',
]

export function looksLikeFinalVideoPrompt(value: unknown) {
  const text = compactPromptText(value)
  if (!text) return false
  if (text.includes('请输出适合')) return true
  return VIDEO_PROMPT_FINAL_MARKERS.reduce((count, marker) => (
    count + (text.includes(marker) ? 1 : 0)
  ), 0) >= 3
}

export function renderPromptTemplate(template: string, values: Record<string, unknown>) {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, rawKey: string) => {
    const value = values[rawKey]
    return compactText(value)
  }).replace(/[；\s]*；+/g, '；').replace(/^；|；$/g, '').trim()
}

export function getDefaultPromptTemplate(templateType: PromptTemplateType) {
  return DEFAULT_PROMPT_TEMPLATES[templateType]
}

function findActivePromptTemplate(templateType: PromptTemplateType, provider?: string | null, dramaId?: number | null) {
  if (dramaId) {
    const rows = db.select().from(schema.promptTemplates)
      .where(and(
        eq(schema.promptTemplates.scopeType, 'drama'),
        eq(schema.promptTemplates.scopeId, dramaId),
        eq(schema.promptTemplates.templateType, templateType),
        eq(schema.promptTemplates.isActive, true),
      ))
      .all()
    const row = provider
      ? rows.find(item => item.provider === provider) || rows.find(item => !item.provider)
      : rows.find(item => !item.provider)
    if (row) return row
  }

  const rows = db.select().from(schema.promptTemplates)
    .where(and(
      eq(schema.promptTemplates.scopeType, 'global'),
      eq(schema.promptTemplates.templateType, templateType),
      eq(schema.promptTemplates.isActive, true),
    ))
    .all()
  return provider
    ? rows.find(item => item.provider === provider) || rows.find(item => !item.provider) || null
    : rows.find(item => !item.provider) || null
}

export function resolvePromptTemplate(templateType: PromptTemplateType, options?: { provider?: string | null; dramaId?: number | null }) {
  return findActivePromptTemplate(templateType, options?.provider, options?.dramaId)?.content
    || getDefaultPromptTemplate(templateType)
}

export function listResolvedPromptTemplates(dramaId?: number | null) {
  return (Object.keys(DEFAULT_PROMPT_TEMPLATES) as PromptTemplateType[]).map((templateType) => {
    const dramaTemplate = dramaId ? findActivePromptTemplate(templateType, null, dramaId) : null
    const globalTemplate = findActivePromptTemplate(templateType, null, null)
    const resolved = resolvePromptTemplate(templateType, { dramaId })
    return {
      template_type: templateType,
      content: resolved,
      default_content: getDefaultPromptTemplate(templateType),
      scope_type: dramaTemplate ? 'drama' : globalTemplate ? 'global' : 'default',
      scope_id: dramaTemplate?.scopeId || globalTemplate?.scopeId || null,
      provider: dramaTemplate?.provider || globalTemplate?.provider || null,
      is_active: true,
    }
  })
}

export function upsertPromptTemplate(options: {
  templateType: PromptTemplateType
  content: string
  scopeType?: 'global' | 'drama'
  scopeId?: number | null
  provider?: string | null
}) {
  const ts = now()
  const scopeType = options.scopeType || 'global'
  const scopeId = scopeType === 'drama' ? options.scopeId || null : null

  const existing = db.select().from(schema.promptTemplates)
    .where(scopeId == null
      ? and(
          eq(schema.promptTemplates.scopeType, scopeType),
          isNull(schema.promptTemplates.scopeId),
          eq(schema.promptTemplates.templateType, options.templateType),
        )
      : and(
          eq(schema.promptTemplates.scopeType, scopeType),
          eq(schema.promptTemplates.scopeId, scopeId),
          eq(schema.promptTemplates.templateType, options.templateType),
        ))
    .all()
    .find(item => (item.provider || null) === (options.provider || null))

  if (existing) {
    db.update(schema.promptTemplates).set({
      content: options.content,
      provider: options.provider || null,
      isActive: true,
      updatedAt: ts,
    }).where(eq(schema.promptTemplates.id, existing.id)).run()
    return existing.id
  }

  const res = db.insert(schema.promptTemplates).values({
    scopeType,
    scopeId,
    templateType: options.templateType,
    provider: options.provider || null,
    content: options.content,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return Number(res.lastInsertRowid)
}
