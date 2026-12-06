import { createHash } from 'node:crypto'
import { createOpenAI } from '@ai-sdk/openai'
import { eq } from 'drizzle-orm'
import { loadProductionActionSkills } from '../agents/skills.js'
import { db, schema } from '../db/index.js'
import { getTextConfigById, getTextProviderBaseUrl, type AIConfig } from './ai.js'
import {
  buildVideoPromptReferenceGroups,
  buildVideoPromptStructuredInput,
  type VideoPromptCompileMode,
  type VideoPromptTargetType,
} from './video-prompt-structured-input.js'
import {
  listAllowedReferenceEntries,
  listPromptCompileRecognitionEntries,
  listPromptCompileReferenceEntries,
  validateReferences,
  type PromptReferenceValidationTarget,
} from './prompt-reference-validation.js'
import {
  extractReferenceNamesFromPrompt,
  normalizeReferenceNamesInPrompt,
  prefixBareReferenceNames,
  replaceReferenceTagsWithNames,
  stripLeadingReferenceBlock,
} from './prompt-reference-parser.js'
import { ensureSegmentStoryContext } from './segment-context-refresh.js'
import { requireLockedEpisodeStoryboardVersion } from './storyboard-versions.js'

export type VideoPromptCompileStatus = 'idle' | 'pending' | 'completed' | 'failed'

export type VideoPromptCompileRequest = {
  drama_id?: number
  dramaId?: number
  target_type?: VideoPromptTargetType
  targetType?: VideoPromptTargetType
  storyboard_id?: number
  storyboardId?: number
  segment_id?: number
  segmentId?: number
  custom_repair_shot_id?: number
  customRepairShotId?: number
  duration?: number
  reference_mode?: string
  referenceMode?: string
  mode?: VideoPromptCompileMode
  current_prompt?: string
  currentPrompt?: string
  text_config_id?: number
  textConfigId?: number
}

export type VideoPromptCompileEvidence = {
  schema_version: 'routea_video_prompt_compile_v2'
  target_type: VideoPromptTargetType
  target_id: number
  skill_version: string
  config_id?: number | null
  model: string
  compile_timestamp: string
  input_chars?: number
  timing_ms?: {
    story_context: number
    prompt_compile: number
    total: number
  }
}

export type VideoPromptCompileResult = {
  prompt: string
  evidence: VideoPromptCompileEvidence
}

export type VideoPromptCompileLatest =
  | { status: 'idle' }
  | { status: 'pending'; startedAt: number }
  | { status: 'completed'; result: VideoPromptCompileResult; completedAt: number }
  | { status: 'failed'; errorCode: string; message: string; failedAt: number }

type JobState =
  | {
    status: 'pending'
    promise: Promise<VideoPromptCompileResult>
    abort: AbortController
    startedAt: number
    cancelled?: boolean
    timedOut?: boolean
    timeout?: ReturnType<typeof setTimeout>
  }
  | { status: 'completed'; result: VideoPromptCompileResult; completedAt: number }
  | { status: 'failed'; errorCode: string; message: string; failedAt: number }

type GenerateVideoPromptCompileText = (options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
  textConfig?: AIConfig
  abortSignal: AbortSignal
}) => Promise<string>

type TargetContext = {
  dramaId: number
  episodeId: number
  targetType: VideoPromptTargetType
  targetId: number
  targetKey: string
  validationTarget: PromptReferenceValidationTarget
  input: Record<string, unknown>
}

type CompileContext = TargetContext & {
  cacheKey: string
  mode: VideoPromptCompileMode
  model: string
  temperature: number
  maxTokens: number
  skillText: string
  skillHash: string
  structuredHash: string
  templatePrompt: string
  structuredInput: Record<string, unknown>
  requiredDialogues: DialogueRequirement[]
  compiledPromptInput: string
  allowedReferenceNames: string[]
  compileReferenceNames: string[]
  compileRecognitionNames: string[]
  compileTextReferenceNames: string[]
  preservedReferenceNames: string[]
  textConfig: AIConfig
}

type DialogueRequirement = {
  id: string
  speaker: string
  text: string
}

type CompileDiagnostics = {
  totalStartedAt: number
  storyContextMs: number
}

type CompileFailureDiagnostics = {
  reason: string
  stage: string
  outputLength: number
  outputHash: string
  outputHead: string
  outputTail: string
}

const COMPLETED_TTL_MS = 60 * 60 * 1000
const SWEEP_INTERVAL_MS = 5 * 60 * 1000
const COMPILE_TIMEOUT_MS = 60 * 1000
const MAX_COMPILED_PROMPT_CHARS = 20_000
const DIAGNOSTIC_SNIPPET_CHARS = 500

const cache = new Map<string, JobState>()
const latestKeysByTarget = new Map<string, string>()

let generateTextOverride: GenerateVideoPromptCompileText | null = null
let nowMs = () => Date.now()
let ttlMs = COMPLETED_TTL_MS
let sweepIntervalMs = SWEEP_INTERVAL_MS
let compileTimeoutMs = COMPILE_TIMEOUT_MS
let lastSweepAt = 0

export class VideoPromptCompileError extends Error {
  code: string
  diagnostics?: CompileFailureDiagnostics

  constructor(code: string, message = code, diagnostics?: CompileFailureDiagnostics) {
    super(message)
    this.name = 'VideoPromptCompileError'
    this.code = code
    this.diagnostics = diagnostics
  }
}

function compileError(code: string, message = code, diagnostics?: CompileFailureDiagnostics) {
  return new VideoPromptCompileError(code, message, diagnostics)
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? Math.floor(id) : 0
}

function ensureCompilePrerequisites(request: VideoPromptCompileRequest) {
  const targetType = compact(request.target_type ?? request.targetType)
  if (targetType !== 'segment') return null
  const segmentId = positiveId(request.segment_id ?? request.segmentId)
  if (!segmentId) return null
  return ensureSegmentStoryContext(segmentId, {
    textConfigId: positiveId(request.text_config_id ?? request.textConfigId) || undefined,
  })
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function hashText(value: string, length = 16) {
  return createHash('sha256').update(value).digest('hex').slice(0, length)
}

function boundedSnippet(value: string, fromEnd = false) {
  if (value.length <= DIAGNOSTIC_SNIPPET_CHARS) return value
  return fromEnd ? value.slice(-DIAGNOSTIC_SNIPPET_CHARS) : value.slice(0, DIAGNOSTIC_SNIPPET_CHARS)
}

function buildFailureDiagnostics(prompt: string, stage: string, reason: string): CompileFailureDiagnostics {
  const text = String(prompt || '')
  return {
    reason,
    stage,
    outputLength: text.length,
    outputHash: hashText(text, 24),
    outputHead: boundedSnippet(text),
    outputTail: boundedSnippet(text, true),
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function extractAITextResult(result: any) {
  // If @ai-sdk/openai changes doGenerate's response shape, this is the first place to check.
  const contentText = (Array.isArray(result?.content) ? result.content : [])
    .map((item: any) => item?.type === 'text' ? item.text : '')
    .join('\n')
  return compact(contentText || result?.text || result?.response?.text || '')
}

function resolveMaxTokens(config: AIConfig) {
  const settings = config.settings || {}
  const raw = Number(
    settings.max_output_tokens
    ?? settings.maxOutputTokens
    ?? settings.output_token_limit
    ?? settings.outputTokenLimit
    ?? 3000,
  )
  if (!Number.isFinite(raw) || raw <= 0) return 3000
  return Math.min(Math.floor(raw), 8000)
}

function resolveTemperature(config: AIConfig) {
  const value = Number(config.settings?.temperature ?? 0.2)
  return Number.isFinite(value) ? value : 0.2
}

const PLACEHOLDER_SCAN_FIELDS = new Set([
  'title',
  'description',
  'action',
  'result',
  'atmosphere',
  'dialogue',
  'sound_effect',
  'soundEffect',
  'shot_type',
  'shotType',
  'angle',
  'movement',
  'location',
  'time',
])

const LOCKED_PLACEHOLDER_PATTERN = /(\{\{[^}]+\}\}|__(?:PLACEHOLDER|TODO|FIXME)__|<\s*PLACEHOLDER\s*>|\[\s*PLACEHOLDER\s*\])/i

function collectPlaceholderScanText(value: unknown, output: string[] = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectPlaceholderScanText(item, output)
    return output
  }
  if (!value || typeof value !== 'object') return output
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (PLACEHOLDER_SCAN_FIELDS.has(key) && typeof child === 'string') {
      output.push(child)
      continue
    }
    if (child && typeof child === 'object') collectPlaceholderScanText(child, output)
  }
  return output
}

function hasLockedPlaceholder(value: unknown) {
  return collectPlaceholderScanText(value).some(text => LOCKED_PLACEHOLDER_PATTERN.test(text))
}

function assertNoLockedPlaceholders(value: unknown) {
  if (hasLockedPlaceholder(value)) throw compileError('placeholder_locked')
}

export function assertCleanCompiledPrompt(prompt: string, stage = 'compiled_prompt') {
  const text = String(prompt || '').trim()
  if (!text) {
    throw compileError('llm_empty_output', 'llm_empty_output', buildFailureDiagnostics(prompt, stage, 'empty_output'))
  }
  // Long prompts can be valid for multi-shot segments; only block obvious runaway output.
  if (text.length > MAX_COMPILED_PROMPT_CHARS) {
    throw compileError(
      'llm_output_too_long',
      '视频 Prompt 过长，请压缩后重试',
      buildFailureDiagnostics(text, stage, 'output_too_long'),
    )
  }
  if (/<\/?\s*(?:location|role|voice|prop)\s*>|<\s*n\s*>/i.test(text)) {
    throw compileError('llm_dirty_output', 'llm_dirty_output', buildFailureDiagnostics(text, stage, 'xml_or_html_tag'))
  }
  if (/^(我不能|抱歉，作为|Sorry, as an AI|I cannot)/i.test(text)) {
    throw compileError('llm_dirty_output', 'llm_dirty_output', buildFailureDiagnostics(text, stage, 'refusal'))
  }
  return text
}

function assertReferencesClean(prompt: string, target: PromptReferenceValidationTarget) {
  const result = validateReferences(prompt, target)
  if (result.ambiguous.length) {
    throw compileError('ambiguous_references', `引用不明确：${result.ambiguous.map((item) => `@${item}`).join('、')}`)
  }
  if (result.unknown.length) {
    throw compileError('unknown_references', `存在未识别引用：${result.unknown.map((item) => `@${item}`).join('、')}`)
  }
  return result
}

function collectStructuredDialogues(value: unknown, output: string[] = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectStructuredDialogues(item, output)
    return output
  }
  if (!value || typeof value !== 'object') return output
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'dialogue' && typeof child === 'string' && compact(child)) {
      output.push(compact(child))
      continue
    }
    if (child && typeof child === 'object') collectStructuredDialogues(child, output)
  }
  return output
}

function normalizeDialogueEntries(dialogue: string) {
  return String(dialogue || '')
    .split(/\r?\n/)
    .map((line) => compact(line))
    .filter(Boolean)
    .map((line) => line.replace(/^[-*•\d.\s]+/, '').trim())
    .map((line) => {
      const match = line.match(/^([^:：]{1,40})[:：]\s*(.+)$/)
      return {
        speaker: compact(match ? match[1] : ''),
        text: compact(match ? match[2] : line),
      }
    })
    .filter((line) => line.text && !/^(无|无对白|无台词|none|null|n\/a|na)$/i.test(line.text))
}

function collectDialogueRequirements(structuredInput: Record<string, unknown>) {
  const requirements: DialogueRequirement[] = []
  const seen = new Set<string>()
  for (const dialogue of collectStructuredDialogues(structuredInput)) {
    for (const entry of normalizeDialogueEntries(dialogue)) {
      if (seen.has(entry.text)) continue
      seen.add(entry.text)
      requirements.push({
        id: `D${requirements.length + 1}`,
        speaker: entry.speaker,
        text: entry.text,
      })
    }
  }
  return requirements
}

function missingDialogueRequirements(prompt: string, requiredDialogues: DialogueRequirement[]) {
  const normalizedPrompt = compact(prompt)
  return requiredDialogues.filter(dialogue => !normalizedPrompt.includes(dialogue.text))
}

function assertDialoguePreserved(prompt: string, requiredDialogues: DialogueRequirement[]) {
  const missing = missingDialogueRequirements(prompt, requiredDialogues)
  if (missing.length) {
    throw compileError('dialogue_not_preserved', `存在未保留原文台词：${missing[0].text}`)
  }
}

function ensureDialoguePreserved(prompt: string, requiredDialogues: DialogueRequirement[]) {
  const missing = missingDialogueRequirements(prompt, requiredDialogues)
  if (!missing.length) return prompt
  const supplement = missing.map((dialogue, index) => {
    const speaker = dialogue.speaker || '原文'
    return `台词补充${index + 1}（${speaker}，原文）：${dialogue.text}`
  }).join('\n')
  return [
    compact(prompt),
    '【原文对白补充】',
    supplement,
  ].filter(Boolean).join('\n')
}

function renderRequiredDialoguesForPrompt(requiredDialogues: DialogueRequirement[]) {
  if (!requiredDialogues.length) return ''
  return [
    '【必须逐字保留的原文对白】',
    ...requiredDialogues.map((dialogue) => (
      `${dialogue.id}${dialogue.speaker ? ` / ${dialogue.speaker}` : ''}: ${dialogue.text}`
    )),
    '硬规则：最终 Prompt 必须逐字包含以上每条对白正文；不要翻译、总结或改写对白正文。可以用中文写动作和画面，但台词正文必须照抄。',
  ].join('\n')
}

function ensureNegativeConstraints(prompt: string) {
  const normalized = compact(prompt)
  const hasSubtitleGuard = /无字幕/i.test(normalized) || /no subtitles?/i.test(normalized) || /no captions?/i.test(normalized)
  const hasWatermarkGuard = /无水印/i.test(normalized) || /no watermark/i.test(normalized)
  const hasLogoGuard = /无logo/i.test(normalized) || /no logo/i.test(normalized)
  const hasUiGuard = /无(?:UI|屏幕)文字/i.test(normalized) || /无屏幕文案/i.test(normalized) || /no ui text/i.test(normalized)
  if (hasSubtitleGuard && hasWatermarkGuard && hasLogoGuard && hasUiGuard) return normalized
  const globalRequirementMatch = normalized.match(/(^|\n)(全局要求\s*[:：][^\n]*)/)
  const useEnglishGuard = !!globalRequirementMatch?.[2] && /\bno\b/i.test(globalRequirementMatch[2])
  const missing = [
    !hasSubtitleGuard ? (useEnglishGuard ? 'no subtitles' : '无字幕') : '',
    !hasWatermarkGuard ? (useEnglishGuard ? 'no watermark' : '无水印') : '',
    !hasLogoGuard ? (useEnglishGuard ? 'no logo' : '无logo') : '',
    !hasUiGuard ? (useEnglishGuard ? 'no UI text' : '无UI文字') : '',
  ].filter(Boolean)
  if (!missing.length) return normalized
  if (globalRequirementMatch) {
    const currentLine = globalRequirementMatch[2]
    const nextLine = `${currentLine.replace(/[。；;，,\s]+$/, '')}${useEnglishGuard ? ', ' : '，'}${missing.join(useEnglishGuard ? ', ' : '，')}。`
    return compact(normalized.replace(currentLine, nextLine))
  }
  return compact([
    `全局要求：${missing.join('，')}。`,
    normalized,
  ].filter(Boolean).join('\n'))
}

function referencedCanonicalNames(prompt: string, registeredNames: string[]) {
  return new Set(extractReferenceNamesFromPrompt(prompt, registeredNames).matches.map(match => match.refName))
}

function resolvePreservedReferenceNames(options: {
  targetType: VideoPromptTargetType
  mode: VideoPromptCompileMode
  currentPrompt: string
  compileReferenceNames: string[]
}) {
  const imageReferenceNames = [...new Set(options.compileReferenceNames.map(compact).filter(Boolean))]
  if (options.targetType === 'custom_shot_repair' && options.mode !== 'optimize') return []
  if (options.mode !== 'optimize') return imageReferenceNames
  const currentReferenced = referencedCanonicalNames(options.currentPrompt, imageReferenceNames)
  return imageReferenceNames.filter(name => currentReferenced.has(name))
}

function ensurePreservedReferenceTags(prompt: string, requiredNames: string[], registeredNames: string[]) {
  const required = [...new Set(requiredNames.map(compact).filter(Boolean))]
  if (!required.length) return compact(prompt)
  const referenced = referencedCanonicalNames(prompt, registeredNames)
  const missing = required.filter(name => !referenced.has(name))
  if (!missing.length) return compact(prompt)
  return compact([
    `参考图：${missing.map(name => `@${name}`).join('、')}`,
    prompt,
  ].join('\n'))
}

function resolveTargetContext(request: VideoPromptCompileRequest): TargetContext {
  const targetType = compact(request.target_type ?? request.targetType) as VideoPromptTargetType
  const requestedDramaId = positiveId(request.drama_id ?? request.dramaId)
  if (!['storyboard', 'segment', 'custom_shot_repair'].includes(targetType)) {
    throw compileError('invalid_target_type')
  }

  if (targetType === 'storyboard') {
    const storyboardId = positiveId(request.storyboard_id ?? request.storyboardId)
    if (!storyboardId) throw compileError('storyboard_id_required')
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    if (!storyboard || storyboard.deletedAt) throw compileError('target_not_found', 'Storyboard not found')
    const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
    if (!episode || episode.deletedAt) throw compileError('target_not_found', 'Episode not found')
    if (requestedDramaId && requestedDramaId !== episode.dramaId) throw compileError('drama_mismatch')
    requireLockedEpisodeStoryboardVersion(storyboard.episodeId, storyboard.storyboardVersionId || 0)
    const dramaId = episode.dramaId
    return {
      dramaId,
      episodeId: episode.id,
      targetType,
      targetId: storyboardId,
      targetKey: `${dramaId}:storyboard:${storyboardId}`,
      validationTarget: { type: 'storyboard', storyboardId },
      input: {
        storyboardId,
        duration: request.duration,
        targetType,
      },
    }
  }

  if (targetType === 'segment') {
    const segmentId = positiveId(request.segment_id ?? request.segmentId)
    if (!segmentId) throw compileError('segment_id_required')
    const [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
    if (!segment || segment.deletedAt || segment.status === 'outdated') throw compileError('target_not_found', 'Segment not found')
    const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, segment.episodeId)).all()
    if (!episode || episode.deletedAt) throw compileError('target_not_found', 'Episode not found')
    if (requestedDramaId && requestedDramaId !== episode.dramaId) throw compileError('drama_mismatch')
    const dramaId = episode.dramaId
    return {
      dramaId,
      episodeId: episode.id,
      targetType,
      targetId: segmentId,
      targetKey: `${dramaId}:segment:${segmentId}`,
      validationTarget: { type: 'segment', segmentId },
      input: {
        segmentId,
        duration: request.duration,
        targetType,
      },
    }
  }

  const customRepairShotId = positiveId(request.custom_repair_shot_id ?? request.customRepairShotId)
  if (!customRepairShotId) throw compileError('custom_repair_shot_id_required')
  const [repairShot] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, customRepairShotId))
    .all()
  if (!repairShot || repairShot.deletedAt) throw compileError('target_not_found', 'Custom repair shot not found')
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, repairShot.episodeId)).all()
  if (!episode || episode.deletedAt) throw compileError('target_not_found', 'Episode not found')
  if (requestedDramaId && requestedDramaId !== episode.dramaId) throw compileError('drama_mismatch')
  requireLockedEpisodeStoryboardVersion(repairShot.episodeId, repairShot.storyboardVersionId || 0)
  const dramaId = episode.dramaId
  return {
    dramaId,
    episodeId: episode.id,
    targetType,
    targetId: customRepairShotId,
    targetKey: `${dramaId}:custom_shot_repair:${customRepairShotId}`,
    validationTarget: { type: 'custom_shot_repair', customRepairShotId },
    input: {
      customRepairShotId,
      duration: request.duration,
      targetType,
      referenceMode: request.reference_mode ?? request.referenceMode,
    },
  }
}

function resolveCompileMode(request: VideoPromptCompileRequest): VideoPromptCompileMode {
  return compact(request.mode) === 'optimize' ? 'optimize' : 'from_scratch'
}

function buildCompilerPromptInput(context: {
  skillText: string
  structuredInput: Record<string, unknown>
  requiredDialogues: DialogueRequirement[]
  templatePrompt: string
  targetType: VideoPromptTargetType
  mode: VideoPromptCompileMode
}) {
  return [
    '你是火豹短剧的视频 Prompt 编译器。',
    '请把输入内容编译为用户可预览、可编辑、可提交给视频生成流程的一条最终提示词。',
    '只输出最终提示词正文，不要输出解释、计划、JSON、Markdown 代码块或多余寒暄。',
    '输出应遵守当前 video_prompt Skill；优先使用中文字段格式：参考、全局要求、画面（可带时间窗）、台词、旁白/画外音/内心独白、音效、必要时长。',
    '输入中已有的 @引用名称必须原样保留；不要凭空创造新的 @引用。',
    '引用名必须使用【结构化输入】里的完整引用名；如果资产名带括号、时间或状态后缀，不要简写成括号前的基名。',
    '原文对白是硬约束：最终输出必须逐字包含【必须逐字保留的原文对白】里的每一条正文；不要翻译、总结或改写。',
    '不要输出 XML/HTML 标签格式。',
    context.mode === 'optimize'
      ? '当前任务是优化现有 Prompt：保留当前 Prompt 的核心意图、关键信息和台词原文，在此基础上补强结构、连续性和可拍性。'
      : '当前任务是从头生成最终 Prompt：完全基于输入资料重新写；若输入中带有修补镜头约束，只把它当约束参考，不要照抄旧 Prompt 的原句。',
    '',
    '【工作模式】',
    context.mode,
    '',
    '【video_prompt Skill】',
    context.skillText || '(未加载到 video_prompt Skill)',
    '',
    '【目标类型】',
    context.targetType,
    '',
    renderRequiredDialoguesForPrompt(context.requiredDialogues),
    '',
    '【结构化输入】',
    stableJson(context.structuredInput),
    '',
    '【内部基础拼装】',
    context.templatePrompt,
  ].join('\n')
}

function buildCompileContext(request: VideoPromptCompileRequest): CompileContext {
  const target = resolveTargetContext(request)
  const mode = resolveCompileMode(request)
  const textConfigId = positiveId(request.text_config_id ?? request.textConfigId) || null
  const config = getTextConfigById(textConfigId)
  const model = config.model
  const skills = loadProductionActionSkills('video_prompt')
  const skillHash = hashText(skills.text || '')
  const allowedReferenceEntries = listAllowedReferenceEntries(target.validationTarget)
  const compileReferenceEntries = listPromptCompileReferenceEntries(target.validationTarget)
  const compileRecognitionEntries = listPromptCompileRecognitionEntries(target.validationTarget)
  const structured = buildVideoPromptStructuredInput({
    ...target.input,
    mode,
    current_prompt: request.current_prompt ?? request.currentPrompt,
    references: buildVideoPromptReferenceGroups(compileReferenceEntries),
  })
  const structuredInput = structured.structuredInput
  const templatePrompt = structured.templatePrompt
  const requiredDialogues = collectDialogueRequirements(structuredInput)
  if (target.targetType === 'segment' && !compact(structuredInput.story_context)) {
    throw compileError('segment_story_context_missing', '片段剧情说明缺失，生成前自动补齐失败')
  }
  if (mode === 'optimize' && !compact(structuredInput.current_prompt)) {
    throw compileError('current_prompt_required', '缺少当前 Prompt，无法执行优化')
  }
  const allowedReferenceNames = allowedReferenceEntries.map(entry => entry.refName)
  const compileReferenceNames = allowedReferenceNames
    .filter((name) => compileReferenceEntries.some(entry => entry.refName === name))
  const compileRecognitionNames = allowedReferenceNames
    .filter((name) => compileRecognitionEntries.some(entry => entry.refName === name))
  const compileImageReferenceSet = new Set(compileReferenceNames)
  const compileTextReferenceNames = compileRecognitionNames
    .filter((name) => !compileImageReferenceSet.has(name))
  const preservedReferenceNames = resolvePreservedReferenceNames({
    targetType: target.targetType,
    mode,
    currentPrompt: compact(structuredInput.current_prompt),
    compileReferenceNames,
  })
  assertNoLockedPlaceholders(structuredInput)
  assertReferencesClean(templatePrompt, target.validationTarget)
  const temperature = resolveTemperature(config)
  const maxTokens = resolveMaxTokens(config)
  const structuredHash = hashText(stableJson({
    structuredInput,
    requiredDialogues,
    templatePrompt,
    allowedReferenceNames,
    compileReferenceNames,
    compileRecognitionNames,
    compileTextReferenceNames,
    preservedReferenceNames,
    skillHash,
    mode,
    textConfigId: config.id ?? textConfigId ?? null,
    model,
    temperature,
    maxTokens,
  }))
  const compiledPromptInput = buildCompilerPromptInput({
    skillText: skills.text,
    structuredInput,
    requiredDialogues,
    templatePrompt,
    targetType: target.targetType,
    mode,
  })
  const cacheKey = [
    target.targetKey,
    `config:${config.id ?? textConfigId ?? 'active'}`,
    `hash:${structuredHash}`,
    `skill:${skillHash}`,
    `mode:${mode}`,
    `model:${model}`,
    `temp:${temperature}`,
    `max:${maxTokens}`,
  ].join(':')
  return {
    ...target,
    cacheKey,
    mode,
    model,
    temperature,
    maxTokens,
    skillText: skills.text,
    skillHash,
    structuredHash,
    structuredInput,
    requiredDialogues,
    templatePrompt,
    compiledPromptInput,
    allowedReferenceNames,
    compileReferenceNames,
    compileRecognitionNames,
    compileTextReferenceNames,
    preservedReferenceNames,
    textConfig: config,
  }
}

async function generateVideoPromptTextWithProvider(options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
  abortSignal: AbortSignal
  textConfig?: AIConfig
}) {
  const config = options.textConfig || getTextConfigById()
  const provider = createOpenAI({
    baseURL: getTextProviderBaseUrl(config),
    apiKey: config.apiKey,
  } as any)
  const model = provider.chat(options.model || config.model)
  const result = await model.doGenerate({
    inputFormat: 'messages',
    mode: { type: 'regular' },
    prompt: [
      {
        role: 'user',
        content: [{ type: 'text', text: options.prompt }],
      },
    ],
    providerOptions: {},
    temperature: options.temperature,
    maxTokens: options.maxTokens,
    abortSignal: options.abortSignal,
  } as any)
  return extractAITextResult(result)
}

async function runCompile(
  context: CompileContext,
  abortSignal: AbortSignal,
  diagnostics?: CompileDiagnostics,
): Promise<VideoPromptCompileResult> {
  const promptCompileStartedAt = nowMs()
  let rawText = ''
  try {
    rawText = await (generateTextOverride || generateVideoPromptTextWithProvider)({
      prompt: context.compiledPromptInput,
      model: context.model,
      temperature: context.temperature,
      maxTokens: context.maxTokens,
      textConfig: context.textConfig,
      abortSignal,
    })
  } catch (error: any) {
    if (abortSignal.aborted) throw compileError('compile_cancelled')
    if (error instanceof VideoPromptCompileError) throw error
    throw compileError('llm_call_failed', error?.message || 'llm_call_failed')
  }

  if (abortSignal.aborted) throw compileError('compile_cancelled')
  const cleanRawText = assertCleanCompiledPrompt(rawText, 'raw_model_output')
  const promptBody = assertCleanCompiledPrompt(stripLeadingReferenceBlock(cleanRawText), 'after_reference_block_strip')
  const prompt = assertCleanCompiledPrompt(prefixBareReferenceNames(
    promptBody,
    context.compileReferenceNames,
    { skipDialogueLines: true },
  ), 'after_reference_prefix_repair')
  const normalizedReferencePrompt = assertCleanCompiledPrompt(normalizeReferenceNamesInPrompt(
    prompt,
    context.compileRecognitionNames,
    { skipDialogueLines: true, prefixBareReferences: false },
  ), 'after_reference_name_normalization')
  const preservedTextReferenceNames = context.mode === 'optimize'
    ? referencedCanonicalNames(compact(context.structuredInput.current_prompt), context.compileTextReferenceNames)
    : new Set<string>()
  const generatedTextReferenceNames = context.compileTextReferenceNames
    .filter(name => !preservedTextReferenceNames.has(name))
  const imageOnlyReferencePrompt = assertCleanCompiledPrompt(replaceReferenceTagsWithNames(
    normalizedReferencePrompt,
    generatedTextReferenceNames,
  ), 'after_text_reference_tag_cleanup')
  const preservedPrompt = assertCleanCompiledPrompt(ensurePreservedReferenceTags(
    imageOnlyReferencePrompt,
    context.preservedReferenceNames,
    context.allowedReferenceNames,
  ), 'after_reference_preservation')
  assertReferencesClean(preservedPrompt, context.validationTarget)
  const dialoguePreservedPrompt = assertCleanCompiledPrompt(ensureDialoguePreserved(
    preservedPrompt,
    context.requiredDialogues,
  ), 'after_dialogue_preservation')
  assertDialoguePreserved(dialoguePreservedPrompt, context.requiredDialogues)
  const normalizedPrompt = assertCleanCompiledPrompt(ensureNegativeConstraints(dialoguePreservedPrompt), 'after_negative_constraints')
  assertDialoguePreserved(normalizedPrompt, context.requiredDialogues)
  const completedAt = nowMs()
  const promptCompileMs = Math.max(0, completedAt - promptCompileStartedAt)
  const totalMs = diagnostics
    ? Math.max(0, completedAt - diagnostics.totalStartedAt)
    : promptCompileMs
  return {
    prompt: normalizedPrompt,
    evidence: {
      schema_version: 'routea_video_prompt_compile_v2',
      target_type: context.targetType,
      target_id: context.targetId,
      skill_version: context.skillHash,
      config_id: context.textConfig.id ?? null,
      model: context.model,
      compile_timestamp: new Date(completedAt).toISOString(),
      input_chars: context.compiledPromptInput.length,
      timing_ms: {
        story_context: Math.max(0, diagnostics?.storyContextMs ?? 0),
        prompt_compile: promptCompileMs,
        total: totalMs,
      },
    },
  }
}

function entryExpired(entry: JobState, now: number) {
  if (entry.status === 'pending') return false
  const timestamp = entry.status === 'completed' ? entry.completedAt : entry.failedAt
  return now - timestamp > ttlMs
}

function getUsableEntry(key: string) {
  const entry = cache.get(key)
  if (!entry) return null
  if (entryExpired(entry, nowMs())) {
    cache.delete(key)
    return null
  }
  return entry
}

function sweepExpiredEntries() {
  const now = nowMs()
  if (now - lastSweepAt < sweepIntervalMs) return
  lastSweepAt = now
  for (const [key, entry] of cache.entries()) {
    if (entryExpired(entry, now)) cache.delete(key)
  }
  for (const [targetKey, cacheKey] of latestKeysByTarget.entries()) {
    if (!cache.has(cacheKey)) latestKeysByTarget.delete(targetKey)
  }
}

function normalizeCompileError(error: unknown) {
  if (error instanceof VideoPromptCompileError) return error
  const message = (error as Error)?.message || 'llm_call_failed'
  if ([
    'ambiguous_references',
    'compile_cancelled',
    'compile_timeout',
    'drama_mismatch',
    'current_prompt_required',
    'invalid_target_type',
    'llm_dirty_output',
    'llm_empty_output',
    'llm_output_too_long',
    'dialogue_not_preserved',
    'placeholder_locked',
    'segment_story_context_missing',
    'target_not_found',
    'unknown_references',
  ].includes(message)) {
    return compileError(message)
  }
  return compileError('llm_call_failed', message)
}

function isCurrentPending(context: CompileContext, pending: Extract<JobState, { status: 'pending' }>) {
  return cache.get(context.cacheKey) === pending && latestKeysByTarget.get(context.targetKey) === context.cacheKey
}

function deletePendingIfStillStored(context: CompileContext, pending: Extract<JobState, { status: 'pending' }>) {
  if (cache.get(context.cacheKey) === pending) cache.delete(context.cacheKey)
}

function clearPendingTimeout(pending: Extract<JobState, { status: 'pending' }>) {
  if (!pending.timeout) return
  clearTimeout(pending.timeout)
  pending.timeout = undefined
}

function persistCompileFailureDiagnostic(context: CompileContext, error: VideoPromptCompileError) {
  const diagnostics = error.diagnostics
  if (!diagnostics) return
  try {
    db.insert(schema.videoPromptCompileDiagnostics).values({
      dramaId: context.dramaId,
      episodeId: context.episodeId,
      targetType: context.targetType,
      targetId: context.targetId,
      storyboardId: context.targetType === 'storyboard' ? context.targetId : null,
      segmentId: context.targetType === 'segment' ? context.targetId : null,
      customRepairShotId: context.targetType === 'custom_shot_repair' ? context.targetId : null,
      status: 'failed',
      errorCode: error.code,
      message: error.message,
      reason: diagnostics.reason,
      stage: diagnostics.stage,
      outputLength: diagnostics.outputLength,
      outputHash: diagnostics.outputHash,
      outputHead: diagnostics.outputHead,
      outputTail: diagnostics.outputTail,
      inputChars: context.compiledPromptInput.length,
      model: context.model,
      configId: context.textConfig.id ?? null,
      createdAt: new Date(nowMs()).toISOString(),
    }).run()
  } catch {
    // Diagnostics must never mask the original compile failure.
  }
}

export async function compileVideoPrompt(request: VideoPromptCompileRequest): Promise<VideoPromptCompileResult> {
  sweepExpiredEntries()
  const totalStartedAt = nowMs()
  let storyContextMs = 0
  const storyContextStartedAt = nowMs()
  const prerequisite = ensureCompilePrerequisites(request)
  if (prerequisite) {
    await prerequisite
    storyContextMs = Math.max(0, nowMs() - storyContextStartedAt)
  }
  const context = buildCompileContext(request)
  const existing = getUsableEntry(context.cacheKey)
  if (existing?.status === 'pending') return existing.promise
  if (existing?.status === 'completed') return existing.result

  const abort = new AbortController()
  const pending: Extract<JobState, { status: 'pending' }> = {
    status: 'pending',
    promise: Promise.resolve(null as any),
    abort,
    startedAt: nowMs(),
  }
  const timeoutPromise = new Promise<VideoPromptCompileResult>((_, reject) => {
    pending.timeout = setTimeout(() => {
      pending.timedOut = true
      abort.abort()
      reject(compileError('compile_timeout', '视频 Prompt 生成超时'))
    }, compileTimeoutMs)
  })
  pending.promise = Promise.race([
    runCompile(context, abort.signal, { totalStartedAt, storyContextMs }),
    timeoutPromise,
  ])
    .then((result) => {
      clearPendingTimeout(pending)
      if (pending.cancelled || pending.timedOut || !isCurrentPending(context, pending)) {
        deletePendingIfStillStored(context, pending)
        throw compileError(pending.timedOut ? 'compile_timeout' : 'compile_cancelled')
      }
      cache.set(context.cacheKey, {
        status: 'completed',
        result,
        completedAt: nowMs(),
      })
      latestKeysByTarget.set(context.targetKey, context.cacheKey)
      return result
    })
    .catch((error) => {
      clearPendingTimeout(pending)
      const normalized = pending.timedOut
        ? compileError('compile_timeout', '视频 Prompt 生成超时')
        : pending.cancelled
          ? compileError('compile_cancelled')
          : normalizeCompileError(error)
      if (!isCurrentPending(context, pending)) {
        deletePendingIfStillStored(context, pending)
        throw normalized
      }
      if (pending.cancelled) {
        cache.delete(context.cacheKey)
        latestKeysByTarget.delete(context.targetKey)
      } else {
        persistCompileFailureDiagnostic(context, normalized)
        cache.set(context.cacheKey, {
          status: 'failed',
          errorCode: normalized.code,
          message: normalized.message,
          failedAt: nowMs(),
        })
        latestKeysByTarget.set(context.targetKey, context.cacheKey)
      }
      throw normalized
    })

  cache.set(context.cacheKey, pending)
  latestKeysByTarget.set(context.targetKey, context.cacheKey)
  return pending.promise
}

export function getLatestVideoPromptCompile(request: VideoPromptCompileRequest): VideoPromptCompileLatest {
  sweepExpiredEntries()
  let context: CompileContext
  try {
    context = buildCompileContext(request)
  } catch (error) {
    const normalized = normalizeCompileError(error)
    return {
      status: 'failed',
      errorCode: normalized.code,
      message: normalized.message,
      failedAt: nowMs(),
    }
  }

  const latestKey = latestKeysByTarget.get(context.targetKey)
  if (!latestKey) return { status: 'idle' }
  if (latestKey !== context.cacheKey) return { status: 'idle' }

  const entry = getUsableEntry(latestKey)
  if (!entry) return { status: 'idle' }
  if (entry.status === 'pending') return { status: 'pending', startedAt: entry.startedAt }
  if (entry.status === 'completed') return { status: 'completed', result: entry.result, completedAt: entry.completedAt }
  return {
    status: 'failed',
    errorCode: entry.errorCode,
    message: entry.message,
    failedAt: entry.failedAt,
  }
}

export function cancelVideoPromptCompile(request: VideoPromptCompileRequest) {
  const context = buildCompileContext(request)
  const latestKey = latestKeysByTarget.get(context.targetKey)
  if (latestKey !== context.cacheKey) return { cancelled: false, status: 'idle' as VideoPromptCompileStatus }
  const entry = cache.get(context.cacheKey)
  if (!entry || entry.status !== 'pending') {
    return { cancelled: false, status: entry?.status || 'idle' as VideoPromptCompileStatus }
  }
  entry.cancelled = true
  entry.abort.abort()
  clearPendingTimeout(entry)
  cache.delete(context.cacheKey)
  latestKeysByTarget.delete(context.targetKey)
  return { cancelled: true, status: 'idle' as VideoPromptCompileStatus }
}

export function __setVideoPromptCompilerGenerateText_FOR_TESTS(generate?: GenerateVideoPromptCompileText) {
  generateTextOverride = generate || null
}

export function __setVideoPromptCompilerTiming_FOR_TESTS(options?: {
  now?: () => number
  ttlMs?: number
  sweepIntervalMs?: number
  compileTimeoutMs?: number
}) {
  nowMs = options?.now || (() => Date.now())
  ttlMs = options?.ttlMs ?? COMPLETED_TTL_MS
  sweepIntervalMs = options?.sweepIntervalMs ?? SWEEP_INTERVAL_MS
  compileTimeoutMs = options?.compileTimeoutMs ?? COMPILE_TIMEOUT_MS
  lastSweepAt = 0
}

export function __resetVideoPromptCompiler_FOR_TESTS() {
  cache.clear()
  latestKeysByTarget.clear()
  generateTextOverride = null
  nowMs = () => Date.now()
  ttlMs = COMPLETED_TTL_MS
  sweepIntervalMs = SWEEP_INTERVAL_MS
  compileTimeoutMs = COMPILE_TIMEOUT_MS
  lastSweepAt = 0
}

export function __getVideoPromptCompilerCacheSize_FOR_TESTS() {
  return cache.size
}
