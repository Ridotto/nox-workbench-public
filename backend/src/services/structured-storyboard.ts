import { createOpenAI } from '@ai-sdk/openai'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { buildAgentInstructions, buildAgentPromptSourceEvidence, getAgentConfig } from '../agents/index.js'
import {
  buildStoryboardContextPayload,
  createEmptyBindingWarnings,
  mergeBindingWarnings,
  persistStoryboardsForVersion,
  type StoryboardBindingWarnings,
  type StoryboardPersistencePreview,
  storyboardToolItemSchema,
} from '../agents/tools/storyboard-tools.js'
import { db, schema } from '../db/index.js'
import { buildReferenceAliases } from './prompt-reference-parser.js'
import { getSceneReferenceName } from './scene-reference.js'
import { getTextConfigById, getTextProviderBaseUrl, type AIConfig } from './ai.js'
import { listCanonicalEpisodeAssets } from './asset-library-read-bridge.js'
import { getActiveEpisode } from './production-guards.js'
import { listStoryboardsForVersion, requireUnlockedEpisodeStoryboardVersion } from './storyboard-versions.js'
import { logTaskPayload, logTaskProgress } from '../utils/task-logger.js'
import {
  extractJsonPayload,
  formatStructuredOutputError,
  normalizeNullishOptionals,
} from './structured-output-guard.js'
import {
  buildStoryboardRagReferenceBlock,
  selectStoryboardRagReferences,
} from './storyboard-rag-references.js'

const structuredStoryboardItemSchema = storyboardToolItemSchema.extend({
  shot_number: z.number().int().positive(),
  character_ids: z.array(z.number()).optional().default([]),
  prop_ids: z.array(z.number()).optional().default([]),
})

export const storyboardStructuredOutputSchema = z.object({
  storyboards: z.array(structuredStoryboardItemSchema).min(1),
})

export type StoryboardStructuredOutput = z.infer<typeof storyboardStructuredOutputSchema>

export type StoryboardVerification = {
  current_run_attempted: true
  current_run_succeeded: true
  persistence_owner: 'backend_structured_save'
  partial_success: false
  storyboard_version_id: number
  generated_count: number
  persisted_count: number
  binding_warnings: StoryboardBindingWarnings
  binding_summary: {
    storyboards_total: number
    shots_with_scene_binding: number
    shots_with_character_bindings: number
    shots_with_prop_bindings: number
    available_scene_count: number
    available_character_count: number
    available_prop_count: number
  }
  warnings: string[]
  soft_field_warnings: Array<{ shot_number: number; field: 'title' | 'action' | 'description' | 'atmosphere' }>
}

type GenerateStoryboardText = (options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
  responseFormatJson?: boolean
  textConfig?: AIConfig
}) => Promise<string>

export type StoryboardStructuredFailureDiagnostic = {
  schema_version: 'storyboard_structured_failure_v1'
  attempt: number
  model: string
  provider: string
  protocol: string
  config_id: number | null
  config_name: string
  response_format: 'json_object' | 'prompt_only'
  error_message: string
  raw_text_length: number
  raw_text_head: string
  raw_text_tail: string
}

class RetryableStoryboardError extends Error {
  diagnostic?: StoryboardStructuredFailureDiagnostic

  constructor(message: string, diagnostic?: StoryboardStructuredFailureDiagnostic) {
    super(message)
    this.name = 'RetryableStoryboardError'
    this.diagnostic = diagnostic
  }
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function readPositiveInteger(value: unknown) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.floor(parsed)
}

function resolveStoryboardMaxTokens(settings?: Record<string, unknown>, agentMaxTokens?: number | null) {
  const candidates = [
    readPositiveInteger(agentMaxTokens),
    readPositiveInteger(settings?.max_output_tokens),
    readPositiveInteger(settings?.maxOutputTokens),
    readPositiveInteger(settings?.output_token_limit),
    readPositiveInteger(settings?.outputTokenLimit),
  ].filter(Boolean)
  return Math.min(candidates[0] || 24000, 32000)
}

function extractAITextResult(result: any) {
  const contentText = (Array.isArray(result?.content) ? result.content : [])
    .map((item: any) => item?.type === 'text' ? item.text : '')
    .join('\n')
  return compact(contentText || result?.text || result?.response?.text || '')
}

function getStoryboardBreakerConfig() {
  const rows = db.select().from(schema.agentConfigs)
    .where(and(
      eq(schema.agentConfigs.agentType, 'storyboard_breaker'),
      isNull(schema.agentConfigs.deletedAt),
    ))
    .all()
  return rows.find(row => row.isActive) || rows[0] || null
}

async function generateStoryboardTextWithProvider(options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
  responseFormatJson?: boolean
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
    responseFormat: options.responseFormatJson ? { type: 'json' } : undefined,
    temperature: options.temperature,
    maxTokens: options.maxTokens,
  } as any)
  return extractAITextResult(result)
}

function shouldRequestJsonResponseFormat(config: AIConfig) {
  const setting = config.settings?.structured_json_response_format
    ?? config.settings?.structuredJsonResponseFormat
    ?? config.settings?.response_format_json
    ?? config.settings?.responseFormatJson
  if (setting === false) return false
  if (setting === true) return true
  return String(config.protocol || config.provider || '').trim().toLowerCase() === 'openai'
}

function isJsonResponseFormatUnsupportedError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || '')
  return /response_format|json_object|json_schema/i.test(message)
    && /unsupported|not support|unknown|unrecognized|invalid/i.test(message)
}

function rawTextExcerpt(text: string, fromStart: boolean) {
  const value = compact(text)
  if (value.length <= 1200) return value
  return fromStart ? value.slice(0, 1200) : value.slice(-1200)
}

function buildFailureDiagnostic(options: {
  attempt: number
  model: string
  textConfig: AIConfig
  responseFormatJson: boolean
  errorMessage: string
  rawText: string
}): StoryboardStructuredFailureDiagnostic {
  return {
    schema_version: 'storyboard_structured_failure_v1',
    attempt: options.attempt,
    model: options.model,
    provider: options.textConfig.provider || '',
    protocol: options.textConfig.protocol || '',
    config_id: options.textConfig.id || null,
    config_name: options.textConfig.name || '',
    response_format: options.responseFormatJson ? 'json_object' : 'prompt_only',
    error_message: options.errorMessage,
    raw_text_length: options.rawText.length,
    raw_text_head: rawTextExcerpt(options.rawText, true),
    raw_text_tail: rawTextExcerpt(options.rawText, false),
  }
}

export function getStoryboardStructuredFailureDiagnostics(error: unknown): StoryboardStructuredFailureDiagnostic[] {
  const value = (error as any)?.storyboard_structured_failure_diagnostics
  return Array.isArray(value) ? value : []
}

function attachFailureDiagnostics(error: unknown, diagnostics: StoryboardStructuredFailureDiagnostic[]) {
  if (error && typeof error === 'object' && diagnostics.length) {
    ;(error as any).storyboard_structured_failure_diagnostics = diagnostics
  }
  return error
}

export function parseStoryboardStructuredOutput(text: string): StoryboardStructuredOutput {
  let payload: any
  try {
    payload = normalizeNullishOptionals(extractJsonPayload(text, { arrayKey: 'storyboards' }))
  } catch (error) {
    throw new RetryableStoryboardError(formatStructuredOutputError(error))
  }
  if (Array.isArray(payload?.storyboards)) {
    payload.storyboards = payload.storyboards.map((item: any, index: number) => ({
      ...item,
      shot_number: item?.shot_number ?? item?.shotNumber ?? index + 1,
    }))
  }
  try {
    return storyboardStructuredOutputSchema.parse(payload)
  } catch (error) {
    throw new RetryableStoryboardError(formatStructuredOutputError(error))
  }
}

function buildStoryboardPrompt(options: {
  instructions: string
  contextPayload: Record<string, any>
  userInstruction?: string | null
  ragReferenceBlock?: string
  strictJsonOnly?: boolean
  retryReason?: string
}) {
  const promptLines = [
    options.instructions,
    '',
    '本次执行必须输出完整整集分镜结果，后端会负责保存，你不要调用任何工具。',
    '必须输出一个 JSON 对象，顶层结构固定为 {"storyboards":[...]}。',
    '每个 storyboards 元素都要保留完整分镜字段，包括 scene_id / character_ids / prop_ids / dialogue / shot_type / angle / movement / location / time / atmosphere / sound_effect / bgm_prompt / duration。',
    '字段名必须使用当前后端字段：shot_number / shot_type / scene_id / image_prompt；不要使用旧字段 shotNumber / shotSize / visualDescription / cameraAngle / cameraMovement。',
    '即使 storyboards 已按数组顺序排列，每个镜头对象也必须显式填写连续递增的 shot_number。',
    '对于角色、场景、道具绑定：有把握时优先填写上下文目录里的数字 ID；不确定时留空，不要编造 ID。',
    '整集分镜总时长必须至少达到 episode.minimum_duration 秒；低于该下限时补充短剧反应镜头、环境压迫镜头或动作过渡镜头，不要通过拉长单个镜头凑时长。',
    'episode.preferred_max_duration 是给 LLM 的最长时长创作建议，不是后端硬校验；默认按短剧 60-90 秒设计，用户设置后尽量控制在用户给出的最长时长内。超过建议上限时不要机械删剧情，优先保证短剧节奏和剧情完整。',
    '必须保证 shot_number 从 1 开始递增，duration 为正数，title / action / description / result / atmosphere / image_prompt 非空。普通镜头不必强制填写 video_prompt。',
    options.strictJsonOnly
      ? '只输出 JSON。不要输出任何解释、前言、后记、markdown、代码围栏。'
      : '不要输出解释文字或 markdown 代码块。',
    options.retryReason ? `【上次失败原因】\n${options.retryReason}` : '',
    options.userInstruction ? `【本次用户指令】\n${options.userInstruction}` : '',
    options.ragReferenceBlock || '',
    '',
    '【当前分镜上下文（带数字 ID）】',
    JSON.stringify(options.contextPayload, null, 2),
  ]
  return promptLines.filter(Boolean).join('\n')
}

function mentionedReferenceNames(text: string, names: string[]) {
  const normalized = String(text || '')
  const hits = new Set<string>()
  for (const name of names) {
    const cleanName = compact(name)
    if (!cleanName) continue
    for (const alias of buildReferenceAliases(cleanName)) {
      if (alias && normalized.includes(alias)) {
        hits.add(cleanName)
        break
      }
    }
  }
  return [...hits]
}

function buildSoftFieldWarnings(storyboards: StoryboardStructuredOutput['storyboards']) {
  const warnings: Array<{ shot_number: number; field: 'title' | 'action' | 'description' | 'atmosphere' }> = []
  for (const storyboard of storyboards) {
    for (const field of ['title', 'action', 'description', 'atmosphere'] as const) {
      if (!compact(storyboard[field])) {
        warnings.push({ shot_number: storyboard.shot_number, field })
      }
    }
  }
  return warnings
}

function assertStoryboardHardGate(output: StoryboardStructuredOutput) {
  const storyboards = [...output.storyboards].sort((a, b) => a.shot_number - b.shot_number)
  const requiredDirectorFields = [
    'title',
    'action',
    'description',
    'result',
    'atmosphere',
  ] as const
  for (let index = 0; index < storyboards.length; index += 1) {
    const expectedShotNumber = index + 1
    if (storyboards[index].shot_number !== expectedShotNumber) {
      throw new RetryableStoryboardError('AI 分镜拆解的 shot_number 必须从 1 开始连续递增')
    }
    if (!compact(storyboards[index].image_prompt)) {
      throw new RetryableStoryboardError(`镜头 #${storyboards[index].shot_number} 缺少 image_prompt`)
    }
    if (!(Number(storyboards[index].duration) > 0)) {
      throw new RetryableStoryboardError(`镜头 #${storyboards[index].shot_number} duration 必须大于 0`)
    }
    for (const field of requiredDirectorFields) {
      if (!compact(storyboards[index][field])) {
        throw new RetryableStoryboardError(`镜头 #${storyboards[index].shot_number} 缺少 ${field}`)
      }
    }
  }
}

function targetDurationPolicyFromContext(contextPayload: Record<string, any>) {
  const minDuration = Number(contextPayload?.episode?.minimum_duration || 60)
  const preferredMaxDuration = Number(contextPayload?.episode?.preferred_max_duration || 82)
  const safeMin = Number.isFinite(minDuration) && minDuration > 0 ? Math.floor(minDuration) : 60
  const safePreferredMax = Number.isFinite(preferredMaxDuration) && preferredMaxDuration >= safeMin
    ? Math.floor(preferredMaxDuration)
    : safeMin
  return {
    minDuration: safeMin,
    label: `短剧最低时长 ${safeMin}s`,
    retryInstruction: `直到 duration 总和达到最低 ${safeMin}s；同时尽量控制在 ${safePreferredMax}s 以内`,
  }
}

function storyboardTotalDuration(output: StoryboardStructuredOutput) {
  return output.storyboards.reduce((sum, item) => sum + Number(item.duration || 0), 0)
}

function assertTargetDurationCovered(output: StoryboardStructuredOutput, contextPayload: Record<string, any>) {
  const durationPolicy = targetDurationPolicyFromContext(contextPayload)
  if (!durationPolicy) return
  const totalDuration = storyboardTotalDuration(output)
  if (totalDuration < durationPolicy.minDuration) {
    throw new RetryableStoryboardError(
      `AI 分镜拆解总时长 ${totalDuration}s 低于${durationPolicy.label}；请补充短剧反应镜头、环境压迫镜头或动作过渡镜头，${durationPolicy.retryInstruction}。`,
    )
  }
}

function buildVerification(options: {
  output: StoryboardStructuredOutput
  episodeId: number
  storyboardVersionId: number
  contextPayload: Record<string, any>
  bindingWarnings: StoryboardBindingWarnings
  softFieldWarnings: StoryboardVerification['soft_field_warnings']
  persistencePreview?: StoryboardPersistencePreview | null
}) {
  const warnings: string[] = []
  let persistedCount = 0
  let shotsWithSceneBinding = 0
  let shotsWithCharacterBindings = 0
  let shotsWithPropBindings = 0
  const sceneBoundByShotNumber = new Map<number, boolean>()
  const characterBoundByShotNumber = new Map<number, boolean>()
  const propBoundByShotNumber = new Map<number, boolean>()

  if (options.persistencePreview) {
    persistedCount = options.persistencePreview.storyboardsTotal
    shotsWithSceneBinding = options.persistencePreview.shotsWithSceneBinding
    shotsWithCharacterBindings = options.persistencePreview.shotsWithCharacterBindings
    shotsWithPropBindings = options.persistencePreview.shotsWithPropBindings
    for (const item of options.persistencePreview.preparedStoryboards) {
      const shotNumber = Number(item.storyboard.shot_number || 0)
      sceneBoundByShotNumber.set(shotNumber, item.bindings.sceneId != null)
      characterBoundByShotNumber.set(shotNumber, item.bindings.characterIds.length > 0)
      propBoundByShotNumber.set(shotNumber, item.bindings.propIds.length > 0)
    }
  } else {
    const persistedStoryboards = listStoryboardsForVersion(options.episodeId, options.storyboardVersionId)
    persistedCount = persistedStoryboards.length
    const persistedStoryboardIds = persistedStoryboards.map(item => item.id)
    const characterStoryboardIds = persistedStoryboardIds.length
      ? new Set(db.select().from(schema.storyboardCharacters)
        .where(inArray(schema.storyboardCharacters.storyboardId, persistedStoryboardIds))
        .all()
        .map(item => item.storyboardId))
      : new Set<number>()
    const propStoryboardIds = persistedStoryboardIds.length
      ? new Set(db.select().from(schema.storyboardProps)
        .where(inArray(schema.storyboardProps.storyboardId, persistedStoryboardIds))
        .all()
        .map(item => item.storyboardId))
      : new Set<number>()
    shotsWithSceneBinding = persistedStoryboards.filter(item => item.sceneId != null).length
    shotsWithCharacterBindings = persistedStoryboards.filter(item => characterStoryboardIds.has(item.id)).length
    shotsWithPropBindings = persistedStoryboards.filter(item => propStoryboardIds.has(item.id)).length
    for (const item of persistedStoryboards) {
      const shotNumber = Number(item.storyboardNumber || 0)
      sceneBoundByShotNumber.set(shotNumber, item.sceneId != null)
      characterBoundByShotNumber.set(shotNumber, characterStoryboardIds.has(item.id))
      propBoundByShotNumber.set(shotNumber, propStoryboardIds.has(item.id))
    }
  }

  const contextCharacterNames = Array.isArray(options.contextPayload.characters)
    ? options.contextPayload.characters.map((item: any) => String(item?.name || '').trim()).filter(Boolean)
    : []
  const contextSceneNames = Array.isArray(options.contextPayload.scenes)
    ? options.contextPayload.scenes.flatMap((item: any) => [
        getSceneReferenceName(item),
        String(item?.location || '').trim(),
        item?.time ? `${String(item?.location || '').trim()}（${String(item.time).trim()}）` : '',
      ]).map(compact).filter(Boolean)
    : []
  const contextPropNames = Array.isArray(options.contextPayload.props)
    ? options.contextPayload.props.map((item: any) => String(item?.name || '').trim()).filter(Boolean)
    : []
  const contextSceneCount = Array.isArray(options.contextPayload.scenes) ? options.contextPayload.scenes.length : 0
  const contextPropCount = Array.isArray(options.contextPayload.props) ? options.contextPayload.props.length : 0

  if (options.bindingWarnings.dropped_scene_ids.length) {
    warnings.push(`丢弃了 ${options.bindingWarnings.dropped_scene_ids.length} 个非法 scene_id`)
  }
  if (options.bindingWarnings.dropped_character_ids.length) {
    warnings.push(`丢弃了 ${options.bindingWarnings.dropped_character_ids.length} 个非法 character_id`)
  }
  if (options.bindingWarnings.dropped_prop_ids.length) {
    warnings.push(`丢弃了 ${options.bindingWarnings.dropped_prop_ids.length} 个非法 prop_id`)
  }
  if ((options.bindingWarnings.autofilled_scene_ids || []).length) {
    warnings.push(`自动补全了 ${options.bindingWarnings.autofilled_scene_ids.length} 个 scene_id`)
  }
  if ((options.bindingWarnings.autofilled_character_ids || []).length) {
    warnings.push(`自动补全了 ${options.bindingWarnings.autofilled_character_ids.length} 个 character_id`)
  }
  if ((options.bindingWarnings.autofilled_prop_ids || []).length) {
    warnings.push(`自动补全了 ${options.bindingWarnings.autofilled_prop_ids.length} 个 prop_id`)
  }
  if (contextCharacterNames.length > 0 && shotsWithCharacterBindings === 0) {
    warnings.push('当前集角色目录非空，但所有镜头的 character_ids 都为空')
  }
  if (contextSceneCount > 0 && shotsWithSceneBinding === 0) {
    warnings.push('当前集场景目录非空，但所有镜头的 scene_id 都为空')
  }
  if (contextPropCount > 0 && shotsWithPropBindings === 0) {
    warnings.push('当前集道具目录非空，但所有镜头的 prop_ids 都为空')
  }

  for (const shot of options.output.storyboards) {
    const shotNumber = Number(shot.shot_number || 0)
    const shotText = [
      shot.action,
      shot.description,
      shot.dialogue,
      shot.video_prompt,
      shot.location,
      shot.time,
      shot.title,
    ].filter(Boolean).join('\n')
    if (!sceneBoundByShotNumber.get(shotNumber)) {
      const mentionedScenes = mentionedReferenceNames(shotText, contextSceneNames)
      if (mentionedScenes.length) {
        warnings.push(`镜头 #${shot.shot_number} 提到了场景 ${mentionedScenes.join('、')}，但 scene_id 为空`)
      }
    }
    if (!characterBoundByShotNumber.get(shotNumber)) {
      const mentioned = mentionedReferenceNames(shotText, contextCharacterNames)
      if (mentioned.length) {
        warnings.push(`镜头 #${shot.shot_number} 提到了角色 ${mentioned.join('、')}，但 character_ids 为空`)
      }
    }
    if (!propBoundByShotNumber.get(shotNumber)) {
      const mentionedProps = mentionedReferenceNames(shotText, contextPropNames)
      if (mentionedProps.length) {
        warnings.push(`镜头 #${shot.shot_number} 提到了道具 ${mentionedProps.join('、')}，但 prop_ids 为空`)
      }
    }
  }

  return {
    current_run_attempted: true as const,
    current_run_succeeded: true as const,
    persistence_owner: 'backend_structured_save' as const,
    partial_success: false as const,
    storyboard_version_id: options.storyboardVersionId,
    generated_count: options.output.storyboards.length,
    persisted_count: persistedCount,
    binding_warnings: options.bindingWarnings,
    binding_summary: {
      storyboards_total: persistedCount,
      shots_with_scene_binding: shotsWithSceneBinding,
      shots_with_character_bindings: shotsWithCharacterBindings,
      shots_with_prop_bindings: shotsWithPropBindings,
      available_scene_count: contextSceneCount,
      available_character_count: contextCharacterNames.length,
      available_prop_count: contextPropCount,
    },
    warnings,
    soft_field_warnings: options.softFieldWarnings,
  }
}

export function assertStoryboardVerificationComplete(verification: any) {
  if (!verification || verification.current_run_succeeded !== true || verification.partial_success !== false) {
    throw new Error('AI 分镜拆解没有完成结构化校验，请重试')
  }
  const generated = Number(verification.generated_count || 0)
  const persisted = Number(verification.persisted_count || 0)
  if (generated <= 0) {
    throw new Error('AI 分镜拆解没有生成任何镜头，请重试')
  }
  if (persisted !== generated) {
    throw new Error(`AI 分镜拆解保存数量不一致：生成 ${generated} 个，实际保存 ${persisted} 个`)
  }
  const summary = verification.binding_summary || {}
  const total = Number(summary.storyboards_total || 0)
  const sceneBound = Number(summary.shots_with_scene_binding || 0)
  const sceneCount = Number(summary.available_scene_count || 0)
  if (sceneCount > 0 && total >= 8 && sceneBound <= 1) {
    throw new Error(`AI 分镜拆解场景绑定明显不足：${sceneBound}/${total} 个镜头绑定场景，请重试`)
  }
}

async function requestStructuredStoryboard(options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
  attempt: number
  textConfig: AIConfig
  useJsonResponseFormat: boolean
  generateText?: GenerateStoryboardText
}) {
  let responseFormatJson = options.useJsonResponseFormat
  let rawText = ''
  try {
    try {
      rawText = compact(await (options.generateText || generateStoryboardTextWithProvider)({
        prompt: options.prompt,
        model: options.model,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        responseFormatJson,
        textConfig: options.textConfig,
      }))
    } catch (error) {
      if (!responseFormatJson || !isJsonResponseFormatUnsupportedError(error)) throw error
      responseFormatJson = false
      rawText = compact(await (options.generateText || generateStoryboardTextWithProvider)({
        prompt: options.prompt,
        model: options.model,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        responseFormatJson,
        textConfig: options.textConfig,
      }))
    }
    const structured = parseStoryboardStructuredOutput(rawText)
    assertStoryboardHardGate(structured)
    return { rawText, structured }
  } catch (error: any) {
    if (error instanceof RetryableStoryboardError) {
      error.diagnostic = error.diagnostic || buildFailureDiagnostic({
        attempt: options.attempt,
        model: options.model,
        textConfig: options.textConfig,
        responseFormatJson,
        errorMessage: error.message,
        rawText,
      })
    }
    throw error
  }
}

export async function runStoryboardStructured(options: {
  episodeId: number
  dramaId: number
  storyboardVersionId?: number | null
  sourceStoryboardVersionId?: number | null
  storyboardTargetDurationSeconds?: number | null
  instructions?: string | null
  textConfigId?: number | null
  generateText?: GenerateStoryboardText
  skillsDir?: string
}) {
  const episode = getActiveEpisode(options.episodeId)
  if (!episode || episode.dramaId !== options.dramaId) throw new Error('Episode not found')

  const contextPayload = buildStoryboardContextPayload(options.episodeId, options.dramaId, {
    storyboardVersionId: options.storyboardVersionId,
    sourceStoryboardVersionId: options.sourceStoryboardVersionId,
    storyboardTargetDurationSeconds: options.storyboardTargetDurationSeconds,
  })
  if ('error' in contextPayload) throw new Error(contextPayload.error)
  requireUnlockedEpisodeStoryboardVersion(options.episodeId, contextPayload.storyboard_version.id)

  const explicitTextConfigId = Number(options.textConfigId || 0) || null
  const textConfig = getTextConfigById(explicitTextConfigId)
  const agentConfig = getStoryboardBreakerConfig()
  const model = explicitTextConfigId ? textConfig.model : (compact(agentConfig?.model) || textConfig.model)
  const temperature = Number.isFinite(Number(agentConfig?.temperature)) ? Number(agentConfig?.temperature) : 0.2
  const maxTokens = resolveStoryboardMaxTokens(textConfig.settings, agentConfig?.maxTokens)
  const useJsonResponseFormat = shouldRequestJsonResponseFormat(textConfig)
  const instructions = buildAgentInstructions('storyboard_breaker', options.episodeId, options.dramaId, { skillsDir: options.skillsDir }) || ''
  const storyboardRagReferences = selectStoryboardRagReferences({
    contextPayload,
    userInstruction: options.instructions,
    skillsDir: options.skillsDir,
  })
  const ragReferenceBlock = buildStoryboardRagReferenceBlock(storyboardRagReferences)
  const prompt = buildStoryboardPrompt({
    instructions,
    contextPayload,
    userInstruction: options.instructions,
    ragReferenceBlock,
  })
  const promptSourceEvidence = {
    ...buildAgentPromptSourceEvidence('storyboard_breaker', options.episodeId, options.dramaId, {
      skillsDir: options.skillsDir,
      userInstruction: options.instructions,
      finalPromptLength: prompt.length,
    }),
    text_config_id: textConfig.id ?? explicitTextConfigId ?? null,
    storyboard_rag_reference_ids: storyboardRagReferences.map(item => item.id),
  }

  logTaskProgress('Storyboard', 'structured-request', {
    episodeId: options.episodeId,
    dramaId: options.dramaId,
    storyboardVersionId: contextPayload.storyboard_version.id,
    model,
    textConfigId: textConfig.id ?? explicitTextConfigId ?? null,
    maxTokens,
    storyboardRagReferenceIds: storyboardRagReferences.map(item => item.id).join(','),
  })
  logTaskPayload('Storyboard', 'structured-request-payload', {
    prompt_preview: prompt.slice(0, 500),
    script_length: contextPayload.script.length,
  })

  let requestResult: { rawText: string; structured: StoryboardStructuredOutput } | null = null
  const failureDiagnostics: StoryboardStructuredFailureDiagnostic[] = []
  let retryReason = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      requestResult = await requestStructuredStoryboard({
        prompt: attempt === 0 ? prompt : buildStoryboardPrompt({
          instructions,
          contextPayload,
          userInstruction: options.instructions,
          ragReferenceBlock,
          strictJsonOnly: true,
          retryReason,
        }),
        model,
        temperature: attempt === 0 ? temperature : 0,
        maxTokens,
        attempt: attempt + 1,
        textConfig,
        useJsonResponseFormat,
        generateText: options.generateText,
      })
      assertTargetDurationCovered(requestResult.structured, contextPayload)
      break
    } catch (error: any) {
      if (error instanceof RetryableStoryboardError && error.diagnostic) {
        failureDiagnostics.push(error.diagnostic)
      }
      if (error instanceof RetryableStoryboardError && !error.diagnostic) {
        failureDiagnostics.push(buildFailureDiagnostic({
          attempt: attempt + 1,
          model,
          textConfig,
          responseFormatJson: useJsonResponseFormat,
          errorMessage: error.message || '输出格式异常',
          rawText: requestResult?.rawText || '',
        }))
      }
      if (!(error instanceof RetryableStoryboardError) || attempt === 1) {
        throw attachFailureDiagnostics(error, failureDiagnostics)
      }
      retryReason = error.message || '输出格式异常'
    }
  }

  if (!requestResult) {
    throw new Error('AI 分镜拆解没有返回可保存结果')
  }

  const bindingWarnings = createEmptyBindingWarnings()
  const softFieldWarnings = buildSoftFieldWarnings(requestResult.structured.storyboards)
  let verification: StoryboardVerification | null = null
  const saveResult = persistStoryboardsForVersion({
    episodeId: options.episodeId,
    dramaId: options.dramaId,
    storyboardVersionId: contextPayload.storyboard_version.id,
    storyboards: requestResult.structured.storyboards,
    bindingValidationMode: 'tolerant',
    bindingWarnings,
    beforeCommit: (persistencePreview) => {
      verification = buildVerification({
        output: requestResult.structured,
        episodeId: options.episodeId,
        storyboardVersionId: contextPayload.storyboard_version.id,
        contextPayload,
        bindingWarnings,
        softFieldWarnings,
        persistencePreview,
      })
      assertStoryboardVerificationComplete(verification)
    },
  })
  mergeBindingWarnings(bindingWarnings, saveResult.binding_warnings)
  if (!verification) {
    verification = buildVerification({
      output: requestResult.structured,
      episodeId: options.episodeId,
      storyboardVersionId: contextPayload.storyboard_version.id,
      contextPayload,
      bindingWarnings,
      softFieldWarnings,
    })
    assertStoryboardVerificationComplete(verification)
  }

  return {
    type: 'done',
    text: JSON.stringify({ storyboard: requestResult.structured, verification }, null, 2),
    promptSourceEvidence,
    storyboardVerification: verification,
    toolCalls: [
      { toolName: 'read_storyboard_context' },
      { toolName: 'structured_storyboard_breakdown', args: { backend_persistence: true } },
      { toolName: 'save_storyboards', args: { backend_persistence: true, count: requestResult.structured.storyboards.length } },
    ],
    toolResults: [
      { toolName: 'structured_storyboard_breakdown', result: requestResult.rawText },
      { toolName: 'save_storyboards', result: JSON.stringify(saveResult) },
      { toolName: 'storyboard_verification', result: JSON.stringify(verification) },
    ],
    storyboardVersionId: contextPayload.storyboard_version.id,
  }
}
