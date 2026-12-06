import { createOpenAI } from '@ai-sdk/openai'
import { z } from 'zod'
import { buildAgentInstructions, buildAgentPromptSourceEvidence, getAgentConfig } from '../agents/index.js'
import { createExtractTools } from '../agents/tools/extract-tools.js'
import { getTextConfigById, getTextProviderBaseUrl, type AIConfig } from './ai.js'
import { listCanonicalDramaAssets, listCanonicalEpisodeAssets } from './asset-library-read-bridge.js'
import { getActiveEpisode } from './production-guards.js'
import { logTaskPayload, logTaskProgress } from '../utils/task-logger.js'
import { db, schema } from '../db/index.js'
import { and, eq, isNull } from 'drizzle-orm'
import {
  extractJsonPayload,
  formatStructuredOutputError,
  normalizeNullishOptionals,
} from './structured-output-guard.js'
import { getSceneReferenceName, sceneReferenceMatches } from './scene-reference.js'
import { buildReferenceAliases } from './prompt-reference-parser.js'

const sourceQuote = z.string().trim().min(1)
const classificationReason = z.string().trim().min(1)
const assetType = z.string().trim().min(1)

const characterSchema = z.object({
  name: z.string().trim().min(1),
  role: z.string().optional().default(''),
  description: z.string().optional().default(''),
  appearance: z.string().optional().default(''),
  personality: z.string().optional().default(''),
  source_quote: sourceQuote,
  asset_type: assetType,
  classification_reason: classificationReason,
  needs_review: z.boolean().optional().default(false),
})

const sceneSchema = z.object({
  location: z.string().trim().min(1),
  time: z.string().optional().default(''),
  prompt: z.string().optional().default(''),
  source_quote: sourceQuote,
  asset_type: assetType,
  classification_reason: classificationReason,
  needs_review: z.boolean().optional().default(false),
})

const propSchema = z.object({
  name: z.string().trim().min(1),
  type: z.string().optional().default(''),
  description: z.string().optional().default(''),
  prompt: z.string().optional().default(''),
  source_quote: sourceQuote,
  asset_type: assetType,
  classification_reason: classificationReason,
  related_character_name: z.preprocess(
    value => value == null ? '' : value,
    z.string().optional().default(''),
  ),
  needs_review: z.boolean().optional().default(false),
})

export const extractorOutputSchema = z.object({
  characters: z.array(characterSchema),
  scenes: z.array(sceneSchema),
  props: z.array(propSchema),
  absent_reasons: z.object({
    characters: z.string().optional().default(''),
    scenes: z.string().optional().default(''),
    props: z.string().optional().default(''),
  }).optional().default({ characters: '', scenes: '', props: '' }),
}).superRefine((value, ctx) => {
  const total = value.characters.length + value.scenes.length + value.props.length
  if (total === 0) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: 'AI 资产提取没有保存任何角色、场景或道具，请重试',
    })
  }
  for (const key of ['characters', 'scenes', 'props'] as const) {
    if (value[key].length === 0 && !String(value.absent_reasons?.[key] || '').trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['absent_reasons', key],
        message: `${key} is empty but has no absent reason`,
      })
    }
  }
})

export type ExtractorStructuredOutput = z.infer<typeof extractorOutputSchema>

export type ExtractorVerification = {
  current_run_attempted: true
  current_run_succeeded: true
  persistence_owner: 'backend_structured_save'
  partial_success: false
  counts: { characters: number; scenes: number; props: number }
  absent_reasons: { characters: string; scenes: string; props: string }
  category_conclusions: {
    characters: 'saved' | 'absent'
    scenes: 'saved' | 'absent'
    props: 'saved' | 'absent'
  }
}

type GenerateExtractorText = (options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
  textConfig?: AIConfig
}) => Promise<string>

class RetryableExtractorError extends Error {}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function normalizeAssetName(value: unknown) {
  return compact(value).toLowerCase().replace(/[\s·・\-_/（）()【】\[\]{}]/g, '')
}

function mentionWindow(text: string, needle: string, radius = 48) {
  const index = text.indexOf(needle)
  if (index < 0) return ''
  return text.slice(Math.max(0, index - radius), Math.min(text.length, index + needle.length + radius))
}

function corePropEvidenceContext(script: string, propName: string) {
  const aliases = buildReferenceAliases(propName).filter(Boolean)
  for (const alias of aliases) {
    const window = mentionWindow(script, alias)
    if (!window) continue
    if (/(拿|递|交|交给|打开|藏|藏进|摔|读|戴|握|掏|取|递交|指向|争夺|解锁|确认|监控|证据|陷害|特写|删除|删掉|转移|发现|出现|等待)/.test(window)) {
      return window
    }
  }
  return ''
}

function parseMetadataJsonObject(value: unknown) {
  const raw = compact(value)
  if (!raw) return {} as Record<string, unknown>
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

function pendingConflictsForRow(row: any) {
  const conflicts = Array.isArray(row?.pendingConflicts)
    ? row.pendingConflicts
    : Array.isArray(row?.pending_conflicts)
      ? row.pending_conflicts
      : []
  return conflicts.map((item: any) => compact(item?.candidate_name || item?.candidateName)).filter(Boolean)
}

function rowDisplayName(kind: 'character' | 'scene' | 'prop', row: any) {
  if (kind === 'scene') return compact(row?.location || row?.name)
  return compact(row?.name)
}

function identityNamesForRow(kind: 'character' | 'scene' | 'prop', row: any) {
  const legacyId = Number(row?.id || 0)
  if (!legacyId) return []
  const [link] = db.select().from(schema.assetLegacyLinks)
    .where(and(
      eq(schema.assetLegacyLinks.legacyKind, kind),
      eq(schema.assetLegacyLinks.legacyId, legacyId),
    ))
    .all()
  if (!link) return []
  const [identity] = db.select().from(schema.assetIdentities)
    .where(and(
      eq(schema.assetIdentities.id, link.assetIdentityId),
      isNull(schema.assetIdentities.deletedAt),
    ))
    .all()
  if (!identity || identity.status === 'archived') return []
  const metadata = parseMetadataJsonObject(identity.metadataJson)
  const aliases = Array.isArray(metadata.aliases) ? metadata.aliases : []
  return [
    identity.canonicalName,
    identity.referenceName,
    ...aliases,
  ].map(compact).filter(Boolean)
}

function rowMatchesExtractorAsset(kind: 'character' | 'scene' | 'prop', row: any, name: string) {
  const target = normalizeAssetName(name)
  if (!target) return false
  const names = [
    rowDisplayName(kind, row),
    ...identityNamesForRow(kind, row),
    ...pendingConflictsForRow(row),
  ]
  return names.some(item => normalizeAssetName(item) === target)
}

function rowMatchesExtractorScene(row: any, scene: ExtractorStructuredOutput['scenes'][number]) {
  const target = { location: compact(scene.location), time: compact(scene.time) }
  if (sceneReferenceMatches(row, target)) return true
  const referenceName = getSceneReferenceName(target)
  const names = [
    getSceneReferenceName(row),
    ...identityNamesForRow('scene', row),
    ...pendingConflictsForRow(row),
  ]
  return names.some(item => normalizeAssetName(item) === normalizeAssetName(referenceName))
}

function assertExtractorOutputVisibleInEpisode(output: ExtractorStructuredOutput, episodeId: number) {
  const checks = [
    {
      key: 'characters' as const,
      kind: 'character' as const,
      rows: listCanonicalEpisodeAssets({ episodeId, kind: 'character' }),
      name: (item: ExtractorStructuredOutput['characters'][number]) => item.name,
      matches: (row: any, item: ExtractorStructuredOutput['characters'][number]) => rowMatchesExtractorAsset('character', row, item.name),
    },
    {
      key: 'scenes' as const,
      kind: 'scene' as const,
      rows: listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }),
      name: (item: ExtractorStructuredOutput['scenes'][number]) => item.location,
      matches: rowMatchesExtractorScene,
    },
    {
      key: 'props' as const,
      kind: 'prop' as const,
      rows: listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }),
      name: (item: ExtractorStructuredOutput['props'][number]) => item.name,
      matches: (row: any, item: ExtractorStructuredOutput['props'][number]) => rowMatchesExtractorAsset('prop', row, item.name),
    },
  ]
  for (const check of checks) {
    for (const item of output[check.key] as any[]) {
      const name = compact(check.name(item))
      if (!name) continue
      if (check.rows.some(row => check.matches(row, item as any))) continue
      throw new Error(`AI 资产提取保存断链：${check.key} "${name}" 保存后未出现在当前集资产卡，也没有待定兜底`)
    }
  }
}

function assertCoreExistingPropsIncluded(
  output: ExtractorStructuredOutput,
  script: string,
  existingProps: any[],
) {
  const outputPropNames = new Set(output.props.flatMap(prop => (
    buildReferenceAliases(prop.name).map(normalizeAssetName)
  )).filter(Boolean))
  const missing: string[] = []
  for (const prop of existingProps) {
    const propName = compact(prop?.name)
    if (!propName) continue
    const aliases = buildReferenceAliases(propName).map(normalizeAssetName).filter(Boolean)
    if (aliases.some(alias => outputPropNames.has(alias))) continue
    const evidence = corePropEvidenceContext(script, propName)
    if (!evidence) continue
    missing.push(`${propName}（证据：${evidence.slice(0, 80)}）`)
  }
  if (missing.length) {
    throw new RetryableExtractorError(`当前集明确使用了已有核心道具，但 AI 未输出复用：${missing.join('；')}`)
  }
}

function readPositiveInteger(value: unknown) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.floor(parsed)
}

function resolveExtractorMaxTokens(settings?: Record<string, unknown>) {
  const candidates = [
    readPositiveInteger(settings?.max_output_tokens),
    readPositiveInteger(settings?.maxOutputTokens),
    readPositiveInteger(settings?.output_token_limit),
    readPositiveInteger(settings?.outputTokenLimit),
  ].filter(Boolean)
  return Math.min(candidates[0] || 12000, 32000)
}

function extractAITextResult(result: any) {
  const contentText = (Array.isArray(result?.content) ? result.content : [])
    .map((item: any) => item?.type === 'text' ? item.text : '')
    .join('\n')
  return compact(contentText || result?.text || result?.response?.text || '')
}

async function generateExtractorTextWithProvider(options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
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
  } as any)
  return extractAITextResult(result)
}

export function parseExtractorStructuredOutput(text: string): ExtractorStructuredOutput {
  let payload: any
  try {
    payload = normalizeNullishOptionals(extractJsonPayload(text, {
      recoverArrayKeys: ['characters', 'scenes', 'props'],
    }))
  } catch (error) {
    throw new RetryableExtractorError(formatStructuredOutputError(error))
  }
  try {
    return extractorOutputSchema.parse(payload)
  } catch (error) {
    throw new RetryableExtractorError(formatStructuredOutputError(error))
  }
}

function summarizeAssets(items: any[], fields: string[]) {
  return items.slice(0, 80).map(item => {
    const out: Record<string, unknown> = {}
    for (const field of fields) out[field] = item[field] || ''
    return out
  })
}

function buildExtractorPrompt(options: {
  instructions: string
  script: string
  userInstruction?: string | null
  existingCharacters: any[]
  existingScenes: any[]
  existingProps: any[]
  strictJsonOnly?: boolean
  retryReason?: string
}) {
  return [
    options.instructions,
    '',
    '本次执行必须只输出一个 JSON 对象，不要输出 markdown，不要输出解释文字，不要调用保存工具。',
    'JSON 结构必须为：',
    '{"characters":[...],"scenes":[...],"props":[...],"absent_reasons":{"characters":"","scenes":"","props":""}}',
    'characters/scenes/props 三类都必须给出结论：有内容就填数组；没有内容就保持空数组，并在 absent_reasons 对应字段写明为什么没有。',
    '复用项目已有资产也必须写进对应数组，并使用已有资产正式名称；不要因为“已存在”“无需新增”就返回空数组，后端会根据数组负责复用并关联到当前集。',
    '每个资产必须包含 source_quote、asset_type、classification_reason。道具允许 related_character_name；例如 Wing 的围巾仍然可以是道具，不要因为名字关联角色就过滤掉。',
    '可选字段没有内容时请省略该键，不要写 null。',
    options.strictJsonOnly ? '只输出 JSON。不要输出任何解释、前言、后记、markdown、代码围栏。' : '',
    options.retryReason ? `【上次失败原因】\n${options.retryReason}` : '',
    options.userInstruction ? `【本次用户指令】\n${options.userInstruction}` : '',
    '',
    '【当前集剧本】',
    options.script,
    '',
    '【项目已有角色】',
    JSON.stringify(summarizeAssets(options.existingCharacters, ['id', 'name', 'role', 'description', 'appearance']), null, 2),
    '',
    '【项目已有场景】',
    JSON.stringify(summarizeAssets(options.existingScenes, ['id', 'location', 'time', 'prompt']), null, 2),
    '',
    '【项目已有道具】',
    JSON.stringify(summarizeAssets(options.existingProps, ['id', 'name', 'type', 'description', 'prompt']), null, 2),
  ].join('\n')
}

function buildVerification(
  output: ExtractorStructuredOutput,
  episodeId: number,
  saveResults: Record<string, unknown>,
): ExtractorVerification {
  const processed = {
    characters: Number((saveResults.characters as any)?.created || 0) + Number((saveResults.characters as any)?.merged || 0) + Number((saveResults.characters as any)?.pending || 0),
    scenes: Number((saveResults.scenes as any)?.created || 0) + Number((saveResults.scenes as any)?.reused || 0) + Number((saveResults.scenes as any)?.pending || 0),
    props: Number((saveResults.props as any)?.created || 0) + Number((saveResults.props as any)?.merged || 0) + Number((saveResults.props as any)?.pending || 0),
  }
  for (const key of ['characters', 'scenes', 'props'] as const) {
    if (output[key].length > 0 && processed[key] < output[key].length) {
      throw new Error(`AI 资产提取保存不完整：${key} 仅处理 ${processed[key]}/${output[key].length}`)
    }
  }
  assertExtractorOutputVisibleInEpisode(output, episodeId)
  const counts = {
    characters: listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).length,
    scenes: listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }).length,
    props: listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }).length,
  }
  const absentReasons = {
    characters: compact(output.absent_reasons?.characters),
    scenes: compact(output.absent_reasons?.scenes),
    props: compact(output.absent_reasons?.props),
  }

  return {
    current_run_attempted: true,
    current_run_succeeded: true,
    persistence_owner: 'backend_structured_save',
    partial_success: false,
    counts,
    absent_reasons: absentReasons,
    category_conclusions: {
      characters: output.characters.length > 0 ? 'saved' : 'absent',
      scenes: output.scenes.length > 0 ? 'saved' : 'absent',
      props: output.props.length > 0 ? 'saved' : 'absent',
    },
  }
}

export function assertExtractorVerificationComplete(verification: any) {
  if (!verification || verification.current_run_succeeded !== true || verification.partial_success !== false) {
    throw new Error('AI 资产提取没有完成结构化校验，请重试')
  }
  const total = Number(verification.counts?.characters || 0)
    + Number(verification.counts?.scenes || 0)
    + Number(verification.counts?.props || 0)
  if (total <= 0) {
    throw new Error('AI 资产提取没有保存任何角色、场景或道具，请重试')
  }
  for (const key of ['characters', 'scenes', 'props'] as const) {
    const conclusion = verification.category_conclusions?.[key]
    if (conclusion !== 'saved' && conclusion !== 'absent') {
      throw new Error(`AI 资产提取缺少 ${key} 结论，请重试`)
    }
    if (conclusion === 'absent' && !compact(verification.absent_reasons?.[key])) {
      throw new Error(`AI 资产提取声明 ${key} 为空，但没有说明原因`)
    }
  }
}

export async function runExtractorStructured(options: {
  episodeId: number
  dramaId: number
  instructions?: string | null
  textConfigId?: number | null
  generateText?: GenerateExtractorText
  skillsDir?: string
}) {
  const episode = getActiveEpisode(options.episodeId)
  if (!episode || episode.dramaId !== options.dramaId) throw new Error('Episode not found')

  const script = compact(episode.scriptContent || episode.content)
  if (!script) throw new Error('Episode has no script content')

  const explicitTextConfigId = Number(options.textConfigId || 0) || null
  const textConfig = getTextConfigById(explicitTextConfigId)
  const agentConfig = getAgentConfig('extractor')
  const model = explicitTextConfigId ? textConfig.model : (compact(agentConfig?.model) || textConfig.model)
  const maxTokens = resolveExtractorMaxTokens(textConfig.settings)
  const instructions = buildAgentInstructions('extractor', options.episodeId, options.dramaId, { skillsDir: options.skillsDir }) || ''
  const existingCharacters = listCanonicalDramaAssets({ dramaId: options.dramaId, kind: 'character' }).filter(item => !item.deletedAt)
  const existingScenes = listCanonicalDramaAssets({ dramaId: options.dramaId, kind: 'scene' }).filter(item => !item.deletedAt)
  const existingProps = listCanonicalDramaAssets({ dramaId: options.dramaId, kind: 'prop' }).filter(item => !item.deletedAt)
  const prompt = buildExtractorPrompt({
    instructions,
    script,
    userInstruction: options.instructions,
    existingCharacters,
    existingScenes,
    existingProps,
  })
  const promptSourceEvidence = {
    ...buildAgentPromptSourceEvidence('extractor', options.episodeId, options.dramaId, {
      skillsDir: options.skillsDir,
      userInstruction: options.instructions,
      finalPromptLength: prompt.length,
    }),
    text_config_id: textConfig.id ?? explicitTextConfigId ?? null,
  }

  logTaskProgress('Extractor', 'structured-request', {
    episodeId: options.episodeId,
    dramaId: options.dramaId,
    model,
    textConfigId: textConfig.id ?? explicitTextConfigId ?? null,
    maxTokens,
  })
  logTaskPayload('Extractor', 'structured-request-payload', {
    prompt_preview: prompt.slice(0, 500),
    script_length: script.length,
  })

  let rawText = ''
  let structured: ExtractorStructuredOutput | null = null
  let retryReason = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      rawText = compact(await (options.generateText || generateExtractorTextWithProvider)({
        prompt: attempt === 0 ? prompt : buildExtractorPrompt({
          instructions,
          script,
          userInstruction: options.instructions,
          existingCharacters,
          existingScenes,
          existingProps,
          strictJsonOnly: true,
          retryReason,
        }),
        model,
        temperature: attempt === 0 ? 0.2 : 0,
        maxTokens,
        textConfig,
      }))
      structured = parseExtractorStructuredOutput(rawText)
      assertCoreExistingPropsIncluded(structured, script, existingProps)
      break
    } catch (error: any) {
      if (!(error instanceof RetryableExtractorError) || attempt === 1) throw error
      retryReason = error.message || '输出格式异常'
    }
  }

  if (!structured) throw new Error('AI 资产提取没有返回可保存结果')

  const tools = createExtractTools(options.episodeId, options.dramaId)
  const saveResults = (tools as any).saveStructuredAssetsAtomically({
    characters: structured.characters,
    scenes: structured.scenes,
    props: structured.props,
  }) as Record<string, unknown>
  if (saveResults && typeof saveResults === 'object' && 'error' in saveResults) {
    throw new Error(String((saveResults as any).error || 'Extractor save tool failed'))
  }

  const verification = buildVerification(structured, options.episodeId, saveResults)
  assertExtractorVerificationComplete(verification)

  const summaryText = JSON.stringify({ extraction: structured, verification }, null, 2)
  return {
    type: 'done',
    text: summaryText,
    extractorVerification: verification,
    promptSourceEvidence,
    toolCalls: [
      { toolName: 'read_script_for_extraction' },
      { toolName: 'read_existing_characters' },
      { toolName: 'read_existing_scenes' },
      { toolName: 'read_existing_props' },
      { toolName: 'structured_extract_assets', args: { backend_persistence: true } },
    ],
    toolResults: [
      { toolName: 'structured_extract_assets', result: rawText },
      { toolName: 'extractor_save_results', result: JSON.stringify(saveResults) },
      { toolName: 'extractor_verification', result: JSON.stringify(verification) },
    ],
  }
}
