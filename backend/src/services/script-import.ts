import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { createOpenAI } from '@ai-sdk/openai'
import { XMLParser } from 'fast-xml-parser'
import { db, schema } from '../db/index.js'
import { getTextConfig, getTextProviderBaseUrl } from './ai.js'
import { EPISODE_STAGE_ORDER } from './pipeline-governance.js'
import { getAbsolutePath, saveUploadedFile } from '../utils/storage.js'
import { now } from '../utils/response.js'
import { logTaskError, logTaskPayload, logTaskProgress } from '../utils/task-logger.js'
import { loadAgentSkills } from '../agents/skills.js'
import { getActiveDrama } from './production-guards.js'

export type ScriptSourceType = 'txt' | 'pdf' | 'docx' | 'fdx' | 'manual'
export type SplitSourceMode = 'explicit' | 'ai'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const IMPORTED_SCRIPT_MAX_BYTES = 50 * 1024 * 1024
const IMPORTED_SCRIPT_TYPES = ['txt', 'pdf', 'docx', 'fdx'] as const
type ImportedScriptType = typeof IMPORTED_SCRIPT_TYPES[number]

const IMPORTED_SCRIPT_ALLOWED_CONTENT_TYPES: Record<ImportedScriptType, RegExp[]> = {
  txt: [/^text\/plain\b/i],
  pdf: [/^application\/pdf\b/i],
  docx: [/^application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document\b/i],
  fdx: [/^text\/xml\b/i, /^application\/xml\b/i, /^text\/plain\b/i],
}
const IMPORTED_SCRIPT_GENERIC_CONTENT_TYPES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
])

export interface EpisodeSplitPreviewItem {
  episode_number: number
  title: string
  summary: string
  raw_content: string
}

export interface EpisodeSplitPreviewPayload {
  source_mode: SplitSourceMode
  detected_episode_count: number
  episodes: EpisodeSplitPreviewItem[]
}

type ApplySplitWriteHookEvent = 'episode-updated' | 'episode-created' | 'episode-archived' | 'drama-updated'
let applySplitWriteHookForTests: ((event: ApplySplitWriteHookEvent, episodeNumber?: number) => void) | null = null

export function __setApplySplitWriteHook_FOR_TESTS(
  hook?: ((event: ApplySplitWriteHookEvent, episodeNumber?: number) => void) | null,
) {
  applySplitWriteHookForTests = hook || null
}

function runApplySplitWriteHook(event: ApplySplitWriteHookEvent, episodeNumber?: number) {
  if (applySplitWriteHookForTests) applySplitWriteHookForTests(event, episodeNumber)
}

function assertApplySplitWriteConsistency(
  tx: any,
  dramaId: number,
  preview: EpisodeSplitPreviewPayload,
) {
  const expectedEpisodes = [...preview.episodes].sort((a, b) => a.episode_number - b.episode_number)
  const rows = tx.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .all() as Array<typeof schema.episodes.$inferSelect>
  if (rows.length !== expectedEpisodes.length) {
    throw new Error('拆集应用后校验失败：剧集数量未正确写入')
  }

  const rowByNumber = new Map(rows.map((row: typeof schema.episodes.$inferSelect) => [row.episodeNumber, row]))
  for (const expected of expectedEpisodes) {
    const row = rowByNumber.get(expected.episode_number)
    if (!row) {
      throw new Error(`拆集应用后校验失败：第${expected.episode_number}集未写入`)
    }
    if (compactText(row.content) !== compactText(expected.raw_content)) {
      throw new Error(`拆集应用后校验失败：第${expected.episode_number}集正文未正确写入`)
    }
  }

  const [drama] = tx.select().from(schema.dramas)
    .where(eq(schema.dramas.id, dramaId))
    .all() as Array<typeof schema.dramas.$inferSelect>
  if (!drama || drama.deletedAt) throw new Error('拆集应用后校验失败：项目状态未正确写入')
  if (Number(drama.totalEpisodes || 0) !== expectedEpisodes.length) {
    throw new Error('拆集应用后校验失败：项目集数未正确写入')
  }
  if (drama.splitStatus !== 'completed') {
    throw new Error('拆集应用后校验失败：拆集状态未正确写入')
  }
}

const EXPLICIT_HEADING_PATTERNS = [
  /^(?:【\s*)?第\s*(\d+)\s*集(?:\s*】)?(?:\s*[-:：|·]\s*(.+))?$/i,
  /^EPISODE\s*(\d+)(?:\s*[-:：|·]\s*(.+))?$/i,
  /^EP\s+0*(\d+)(?:\s*[-:：|·]\s*(.+))?$/i,
  /^E\s*0*(\d+)(?:\s*[-:：|·]\s*(.+))?$/i,
]

const DEFAULT_EPISODE_SPLITTER_PROMPT = [
  '你是短剧编剧统筹，负责判断一整份完整剧情文本的逐集切分边界。',
  '输出必须是 JSON 对象，格式为：{"episodes":[{"episode_number":1,"title":"第1集","summary":"一句话梗概","start_quote":"该集在原文中的开头连续原文","end_quote":"该集在原文中的结尾连续原文"}]}。',
  '不要输出 markdown，不要解释，不要添加额外字段。',
  '如果用户指定目标集数，episodes 数量必须严格等于该集数，episode_number 必须从 1 开始连续递增。',
  '不要输出 raw_content，不要翻译、改写、润色、补写或摘要替代原文。',
  'start_quote 和 end_quote 必须逐字来自原文，用于后端从原文中切片。',
  'title 必须简洁可读；summary 用一句话概括本集主冲突。',
].join('\n')

const EPISODE_SPLIT_SOURCE_BOUNDARY_CONTRACT = [
  '最高优先级拆集合同：你只判断分集边界，不生成正文。',
  '禁止翻译、改写、润色、扩写、补写或压缩原文。',
  '禁止返回 raw_content；正文将由系统根据 start_quote/end_quote 从导入原文中切出。',
  'start_quote/end_quote 必须是原文中真实存在的连续片段，不能意译。',
].join('\n')

const DEFAULT_EPISODE_SPLIT_MIN_OUTPUT_TOKENS = 4000
const DEFAULT_TEXT_MODEL_MAX_OUTPUT_TOKENS = 16000
const EPISODE_SPLIT_MAX_OUTPUT_TOKENS_HARD_CAP = 32000
const EPISODE_SPLIT_OUTPUT_TOKENS_BASE = 2000
const EPISODE_SPLIT_OUTPUT_TOKENS_PER_EPISODE = 320

function compactText(value: unknown) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim()
}

function normalizeLineEndings(value: unknown) {
  return String(value ?? '').replace(/\r\n/g, '\n')
}

function trimBoundaryBlankLines(value: unknown) {
  const lines = normalizeLineEndings(value).split('\n')
  let start = 0
  let end = lines.length
  while (start < end && !compactText(lines[start])) start += 1
  while (end > start && !compactText(lines[end - 1])) end -= 1
  return lines.slice(start, end).join('\n')
}

function positiveInteger(value: unknown) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 0
  return Math.max(0, Math.floor(parsed))
}

function readNestedPositiveInteger(value: unknown, keys: string[]) {
  let current = value
  for (const key of keys) {
    if (!current || typeof current !== 'object') return 0
    current = (current as Record<string, unknown>)[key]
  }
  return positiveInteger(current)
}

function resolveTextModelMaxOutputTokens(settings: Record<string, unknown> | undefined) {
  const candidates = [
    readNestedPositiveInteger(settings, ['max_output_tokens']),
    readNestedPositiveInteger(settings, ['maxOutputTokens']),
    readNestedPositiveInteger(settings, ['output_token_limit']),
    readNestedPositiveInteger(settings, ['outputTokenLimit']),
    readNestedPositiveInteger(settings, ['text_capabilities', 'max_output_tokens']),
    readNestedPositiveInteger(settings, ['text_capabilities', 'maxOutputTokens']),
    readNestedPositiveInteger(settings, ['model_capabilities', 'max_output_tokens']),
    readNestedPositiveInteger(settings, ['model_capabilities', 'maxOutputTokens']),
    readNestedPositiveInteger(settings, ['capabilities', 'max_output_tokens']),
    readNestedPositiveInteger(settings, ['capabilities', 'maxOutputTokens']),
  ].filter((value) => value > 0)
  return Math.min(
    EPISODE_SPLIT_MAX_OUTPUT_TOKENS_HARD_CAP,
    candidates[0] || DEFAULT_TEXT_MODEL_MAX_OUTPUT_TOKENS,
  )
}

export function resolveEpisodeSplitMaxTokens(targetEpisodeCount: number, settings?: Record<string, unknown>) {
  const safeEpisodeCount = Math.max(1, positiveInteger(targetEpisodeCount))
  const modelLimit = resolveTextModelMaxOutputTokens(settings)
  const floor = Math.min(DEFAULT_EPISODE_SPLIT_MIN_OUTPUT_TOKENS, modelLimit)
  const desired = EPISODE_SPLIT_OUTPUT_TOKENS_BASE + safeEpisodeCount * EPISODE_SPLIT_OUTPUT_TOKENS_PER_EPISODE
  return Math.max(floor, Math.min(desired, modelLimit))
}

function deriveSummary(rawContent: string) {
  const text = compactText(rawContent).replace(/\s+/g, ' ')
  if (!text) return ''
  return text.length > 80 ? `${text.slice(0, 80)}...` : text
}

function normalizeArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return []
  return Array.isArray(value) ? value : [value]
}

function collectXmlText(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (Array.isArray(value)) return value.map(collectXmlText).filter(Boolean).join('')
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('#text' in record) return collectXmlText(record['#text'])
    return Object.entries(record)
      .filter(([key]) => !key.startsWith('@_') && key !== 'Style')
      .map(([, item]) => collectXmlText(item))
      .filter(Boolean)
      .join('')
  }
  return ''
}

function normalizeFdxParagraphType(paragraph: Record<string, unknown>) {
  return String(paragraph.Type || paragraph['@_Type'] || '').trim().toLowerCase()
}

function readFdxParagraphText(paragraph: Record<string, unknown>) {
  return compactText(collectXmlText(paragraph.Text))
}

export function extractFdxTextFromBuffer(data: ArrayBuffer) {
  const xml = Buffer.from(data).toString('utf8')
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    trimValues: false,
    textNodeName: '#text',
  })
  const parsed = parser.parse(xml)
  const content = parsed?.FinalDraft?.Content || parsed?.Content || parsed?.FinalDraft?.Script || parsed?.Script
  const paragraphs = normalizeArray(content?.Paragraph)
  if (!paragraphs.length) throw new Error('FDX 文件未找到可解析的剧本文段')

  const lines: string[] = []
  let currentSpeaker = ''
  let pendingParenthetical = ''

  for (const rawParagraph of paragraphs) {
    if (!rawParagraph || typeof rawParagraph !== 'object') continue
    const paragraph = rawParagraph as Record<string, unknown>
    const type = normalizeFdxParagraphType(paragraph)
    const text = readFdxParagraphText(paragraph)
    if (!text) continue

    if (type === 'character') {
      currentSpeaker = text
      pendingParenthetical = ''
      continue
    }

    if (type === 'parenthetical') {
      pendingParenthetical = text
      continue
    }

    if (type === 'dialogue') {
      const prefix = currentSpeaker ? `${currentSpeaker}：` : ''
      const suffix = pendingParenthetical ? `${pendingParenthetical} ${text}` : text
      lines.push(`${prefix}${suffix}`)
      pendingParenthetical = ''
      continue
    }

    if (type === 'scene heading' || type === 'transition') {
      if (lines.length && lines[lines.length - 1] !== '') lines.push('')
      lines.push(text)
      currentSpeaker = ''
      pendingParenthetical = ''
      continue
    }

    lines.push(text)
    currentSpeaker = ''
    pendingParenthetical = ''
  }

  return compactText(lines.join('\n'))
}

function normalizeSplitSourceMode(value: unknown): SplitSourceMode {
  return value === 'explicit' ? 'explicit' : 'ai'
}

function parseExplicitHeading(line: string) {
  const source = compactText(line)
  for (const pattern of EXPLICIT_HEADING_PATTERNS) {
    const match = source.match(pattern)
    if (match) {
      return {
        episode_number: Number(match[1]),
        title: compactText(match[2]) || source,
        marker: source,
      }
    }
  }
  return null
}

function normalizeSplitPreview(payload: EpisodeSplitPreviewPayload, expectedCount?: number | null) {
  if (!payload || !Array.isArray(payload.episodes)) {
    throw new Error('拆集结果格式不正确')
  }

  const episodes = payload.episodes.map((item, index) => ({
    episode_number: Number(item?.episode_number || index + 1),
    title: compactText(item?.title) || `第${index + 1}集`,
    summary: compactText(item?.summary),
    raw_content: compactText(item?.raw_content),
  }))

  if (!episodes.length) throw new Error('拆集结果为空')
  if (expectedCount && episodes.length !== expectedCount) {
    throw new Error(`拆集结果集数不匹配，期望 ${expectedCount} 集，实际 ${episodes.length} 集`)
  }

  episodes.forEach((item, index) => {
    if (item.episode_number !== index + 1) {
      throw new Error('拆集结果 episode_number 必须从 1 开始连续递增')
    }
    if (!item.title) throw new Error(`第 ${index + 1} 集标题为空`)
    if (!item.raw_content) throw new Error(`第 ${index + 1} 集原始内容为空`)
    if (!item.summary) item.summary = deriveSummary(item.raw_content)
  })

  return {
    source_mode: payload.source_mode,
    detected_episode_count: episodes.length,
    episodes,
  } satisfies EpisodeSplitPreviewPayload
}

function countHanChars(value: string) {
  return (value.match(/[\u3400-\u9fff]/g) || []).length
}

function normalizeHanText(value: string) {
  return (value.match(/[\u3400-\u9fff]+/g) || []).join('')
}

function isSceneHeadingLine(line: string) {
  return /^(?:INT|EXT|EST|I\/E|内景|外景|内外景|场景)[\s.。·\-—]/i.test(line)
    || /^##\s*S\d+/i.test(line)
}

function hasDialoguePrefix(line: string) {
  return /^(?:旁白|画外音|内心旁白|独白|voice\s*over|v\.?o\.?|o\.?s\.?|[\u3400-\u9fffA-Za-z][\u3400-\u9fffA-Za-z0-9_ .·'’\-]{0,24})(?:（[^）]{0,24}）|\([^)]{0,24}\))?[：:]/i.test(line)
}

function isLikelySpeakerCue(line: string) {
  if (isSceneHeadingLine(line)) return false
  if (/\((?:v\.?o\.?|vo|o\.?s\.?|os)\)/i.test(line)) return true

  const withoutParenthetical = line.replace(/（[^）]*）|\([^)]*\)/g, '').trim()
  if (!withoutParenthetical || withoutParenthetical.length > 24) return false
  if (/[。！？!?，,；;：:]/.test(withoutParenthetical)) return false
  return /[\u3400-\u9fffA-Za-z]/.test(withoutParenthetical)
}

function isSpokenScriptLine(line: string, previousNonEmptyLine: string) {
  if (hasDialoguePrefix(line)) return true
  if (isLikelySpeakerCue(line)) return true
  return isLikelySpeakerCue(previousNonEmptyLine)
}

function buildChineseAnchorCandidates(segment: string) {
  const normalized = normalizeHanText(segment)
  if (normalized.length < 4) return []
  if (normalized.length <= 12) return [normalized]

  const middleStart = Math.max(0, Math.floor((normalized.length - 8) / 2))
  return [
    normalized.slice(0, 8),
    normalized.slice(middleStart, middleStart + 8),
    normalized.slice(-8),
  ]
}

function collectNonSpokenChineseAnchors(source: string) {
  const anchors: string[] = []
  const seen = new Set<string>()
  let hanCount = 0
  let previousNonEmptyLine = ''

  for (const rawLine of source.split('\n')) {
    const line = compactText(rawLine)
    if (!line) continue

    const spoken = isSpokenScriptLine(line, previousNonEmptyLine)
    if (!spoken) {
      hanCount += countHanChars(line)
      for (const segment of line.match(/[\u3400-\u9fff]{4,}/g) || []) {
        for (const candidate of buildChineseAnchorCandidates(segment)) {
          if (seen.has(candidate)) continue
          seen.add(candidate)
          anchors.push(candidate)
        }
      }
    }

    previousNonEmptyLine = line
  }

  return { anchors, hanCount }
}

export function validateAiSplitLanguagePreservation(options: {
  language?: string | null
  fullScriptContent: string
  preview: EpisodeSplitPreviewPayload
}) {
  if (options.language !== 'en') return

  const { anchors, hanCount } = collectNonSpokenChineseAnchors(options.fullScriptContent)
  if (hanCount < 24 || anchors.length < 3) return

  const output = options.preview.episodes.map((item) => item.raw_content).join('\n')
  const outputHan = normalizeHanText(output)
  const matchedAnchors = anchors.filter((anchor) => outputHan.includes(anchor))
  const requiredMatches = Math.min(3, Math.max(2, Math.ceil(anchors.length * 0.12)))
  const retainedHanRatio = outputHan.length / Math.max(1, hanCount)

  if (matchedAnchors.length < requiredMatches && retainedHanRatio < 0.2) {
    throw new Error('拆集结果没有保留足够原文内容。请重试拆集；拆集阶段只能切分原文，不能翻译或改写正文。')
  }
}

function parseJsonObject(rawText: string) {
  const text = compactText(rawText)
  if (!text) throw new Error('AI 拆集返回为空')
  const fenced = text.match(/```(?:json)?\s*([\s\S]+?)```/i)
  const candidate = fenced ? fenced[1].trim() : text
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  const jsonText = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate
  try {
    return JSON.parse(jsonText)
  } catch {
    throw new Error(`AI 拆集返回内容不是合法 JSON：${previewText(candidate)}`)
  }
}

function buildNormalizedSearchIndex(source: string, offset = 0) {
  let normalized = ''
  const map: number[] = []
  let previousWhitespace = false

  for (let i = offset; i < source.length;) {
    const codePoint = source.codePointAt(i)
    if (!codePoint) break
    const rawChar = String.fromCodePoint(codePoint)
    const width = rawChar.length
    const normalizedChar = rawChar.normalize('NFKC')

    if (/^\s+$/.test(normalizedChar)) {
      if (!previousWhitespace) {
        normalized += ' '
        map.push(i)
        previousWhitespace = true
      }
      i += width
      continue
    }

    for (const char of normalizedChar) {
      normalized += char
      map.push(i)
    }
    previousWhitespace = false
    i += width
  }

  return { normalized, map }
}

function normalizeBoundaryQuote(value: unknown) {
  return compactText(value).normalize('NFKC').replace(/\s+/g, ' ')
}

function findSourceQuoteRange(source: string, quote: string, fromIndex = 0) {
  const rawQuote = compactText(quote)
  if (rawQuote.length < 4) return null

  const directIndex = source.indexOf(rawQuote, fromIndex)
  if (directIndex >= 0) {
    return { start: directIndex, end: directIndex + rawQuote.length }
  }

  const normalizedQuote = normalizeBoundaryQuote(rawQuote)
  if (normalizedQuote.length < 4) return null

  const { normalized, map } = buildNormalizedSearchIndex(source, fromIndex)
  const normalizedIndex = normalized.indexOf(normalizedQuote)
  if (normalizedIndex < 0) return null

  const start = map[normalizedIndex]
  const endCharIndex = map[normalizedIndex + normalizedQuote.length - 1]
  if (start == null || endCharIndex == null) return null

  const endCodePoint = source.codePointAt(endCharIndex)
  const end = endCharIndex + (endCodePoint && endCodePoint > 0xffff ? 2 : 1)
  return { start, end }
}

export function buildSplitPreviewFromBoundaryPayload(
  payload: { episodes?: EpisodeSplitBoundaryItem[] } | null | undefined,
  fullScriptContent: string,
  expectedCount: number,
): EpisodeSplitPreviewPayload {
  const source = normalizeLineEndings(fullScriptContent)
  if (!compactText(source)) throw new Error('整剧文本不能为空')
  const rawEpisodes = Array.isArray(payload?.episodes) ? payload.episodes : []
  if (!rawEpisodes.length) throw new Error('AI 拆集结果为空')
  if (rawEpisodes.length !== expectedCount) {
    throw new Error(`拆集结果集数不匹配，期望 ${expectedCount} 集，实际 ${rawEpisodes.length} 集`)
  }

  let searchFrom = 0
  const episodes = rawEpisodes.map((item, index) => {
    const episodeNumber = Number(item?.episode_number || index + 1)
    if (episodeNumber !== index + 1) {
      throw new Error('拆集结果 episode_number 必须从 1 开始连续递增')
    }
    if (compactText(item?.raw_content)) {
      throw new Error('AI 拆集返回了 raw_content，已拒绝使用模型生成正文；请重试拆集')
    }

    const startQuote = compactText(item?.start_quote)
    const endQuote = compactText(item?.end_quote)
    if (!startQuote || !endQuote) {
      throw new Error(`第 ${index + 1} 集缺少 start_quote 或 end_quote，无法从原文切片`)
    }

    const startRange = findSourceQuoteRange(source, startQuote, searchFrom)
    if (!startRange) {
      throw new Error(`第 ${index + 1} 集 start_quote 未在原文中找到，请补充分集标记或重试拆集`)
    }
    const endRange = findSourceQuoteRange(source, endQuote, startRange.start)
    if (!endRange || endRange.end <= startRange.start) {
      throw new Error(`第 ${index + 1} 集 end_quote 未在原文中找到，请补充分集标记或重试拆集`)
    }

    const rawContent = trimBoundaryBlankLines(source.slice(startRange.start, endRange.end))
    if (!rawContent) throw new Error(`第 ${index + 1} 集原始内容为空`)
    searchFrom = endRange.end

    return {
      episode_number: episodeNumber,
      title: compactText(item?.title) || `第${index + 1}集`,
      summary: compactText(item?.summary) || deriveSummary(rawContent),
      raw_content: rawContent,
    }
  })

  return {
    source_mode: 'ai',
    detected_episode_count: episodes.length,
    episodes,
  }
}

function previewText(value: unknown, maxLength = 240) {
  const text = compactText(String(value ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' '))
  if (!text) return '空响应'
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text
}

export function formatEpisodeSplitAIError(error: any, config?: { name?: string; provider?: string; model?: string; baseUrl?: string }) {
  const statusCode = error?.statusCode || error?.status || error?.response?.status
  const responseBody = error?.responseBody
  const causeMessage = error?.cause?.message || ''
  const rawMessage = String(error?.message || error || '')
  const label = config?.name || config?.provider || '文本 AI 服务'
  const model = config?.model ? `，模型 ${config.model}` : ''
  const status = statusCode ? `，HTTP ${statusCode}` : ''

  if (responseBody || rawMessage === 'Invalid JSON response' || causeMessage.includes('JSON')) {
    const bodyPreview = responseBody ? `：${previewText(responseBody)}` : ''
    return new Error(`AI 拆集失败：${label}${model}${status} 返回了非 JSON 响应${bodyPreview}。请检查文本 AI 配置的协议、Base URL、模型名和中转服务状态。`)
  }

  return error instanceof Error ? error : new Error(rawMessage || 'AI 拆集失败')
}

function summarizeAITextResult(result: any, text: string) {
  const content = Array.isArray(result?.content) ? result.content : []
  return {
    finishReason: result?.finishReason || result?.finish_reason || null,
    usage: result?.usage || null,
    warnings: result?.warnings || null,
    resultKeys: result && typeof result === 'object' ? Object.keys(result).slice(0, 20) : [],
    contentTypes: content.map((item: any) => item?.type || typeof item).slice(0, 20),
    textLength: text.length,
    textPreview: previewText(text, 300),
  }
}

function extractAITextResult(result: any) {
  const contentText = (Array.isArray(result?.content) ? result.content : [])
    .map((item: any) => item?.type === 'text' ? item.text : '')
    .join('\n')
  return compactText(contentText || result?.text || result?.response?.text || '')
}

export async function extractPdfTextFromBuffer(
  data: ArrayBuffer,
  loadPdfParseModule: () => Promise<any> = () => import('pdf-parse'),
) {
  const pdfParseModule = await loadPdfParseModule()
  const legacyParser = typeof pdfParseModule === 'function'
    ? pdfParseModule
    : typeof pdfParseModule?.default === 'function'
      ? pdfParseModule.default
      : null

  if (legacyParser) {
    const result = await legacyParser(Buffer.from(data))
    return compactText(result?.text)
  }

  const PDFParseCtor = pdfParseModule?.PDFParse || pdfParseModule?.default?.PDFParse
  if (typeof PDFParseCtor !== 'function') {
    throw new Error('当前 pdf-parse 导出形态不受支持')
  }

  const parser = new PDFParseCtor({ data: Buffer.from(data) })
  try {
    const result = await parser.getText()
    return compactText(result?.text)
  } finally {
    await parser.destroy?.()
  }
}

type PdfTextCandidate = {
  source: 'pdfjs' | 'pdftotext' | 'pdf-parse'
  text: string
  score: number
}

type EpisodeSplitBoundaryItem = {
  episode_number?: number
  title?: string
  summary?: string
  start_quote?: string
  end_quote?: string
  raw_content?: string
}

type PdfExtractionOptions = {
  loadPdfParseModule?: () => Promise<any>
  loadPdfJsModule?: () => Promise<any>
  runPdftotext?: (filePath: string) => Promise<string | null>
}

const PDFJS_ROOT = path.resolve(__dirname, '../../node_modules/pdfjs-dist')
const PDF_COMPAT_CHAR_MAP: Record<string, string> = {
  '⻆': '角',
  '⻓': '长',
  '⺠': '民',
  '⻔': '门',
  '⻜': '飞',
  '⻢': '马',
  '⻥': '鱼',
  '⻦': '鸟',
  '⻅': '见',
  '⻉': '贝',
  '⻋': '车',
  '⻘': '青',
}

function normalizePdfTextForQuality(value: unknown) {
  return compactText(value).normalize('NFC')
    .replace(/[⻆⻓⺠⻔⻜⻢⻥⻦⻅⻉⻋⻘]/g, char => PDF_COMPAT_CHAR_MAP[char] || char)
    .replace(/\f/g, '\n')
    .replace(/--\s*\d+\s+of\s+\d+\s*--/gi, '')
    .replace(/([\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/([\u3400-\u9fff])[ \t]+([，。！？：；、“”‘’（）《》——])/g, '$1$2')
    .replace(/([，。！？：；、“”‘’（）《》——])[ \t]+([\u3400-\u9fff])/g, '$1$2')
    .trim()
}

function scorePdfTextQuality(text: string) {
  const normalized = normalizePdfTextForQuality(text)
  const hanCount = (normalized.match(/[\u3400-\u9fff]/g) || []).length
  const latinCount = (normalized.match(/[A-Za-z]/g) || []).length
  const replacementCount = (normalized.match(/\uFFFD/g) || []).length
  const mojibakeCount = (normalized.match(/[ÃÂ�]/g) || []).length
  const warningCount = (normalized.match(/Warning:\s*TT:/gi) || []).length
  return normalized.length + hanCount * 3 + latinCount - replacementCount * 200 - mojibakeCount * 80 - warningCount * 1200
}

function isUsablePrimaryPdfText(text: string) {
  const normalized = normalizePdfTextForQuality(text)
  if (normalized.length < 20) return false
  const replacementCount = (normalized.match(/\uFFFD/g) || []).length
  const mojibakeCount = (normalized.match(/[ÃÂ�]/g) || []).length
  const warningCount = (normalized.match(/Warning:\s*TT:/gi) || []).length
  if (replacementCount > 0 || mojibakeCount > 2 || warningCount > 0) return false
  const visibleCount = (normalized.match(/[\u3400-\u9fffA-Za-z0-9]/g) || []).length
  return visibleCount >= Math.min(20, Math.ceil(normalized.length * 0.2))
}

function buildPdfCandidate(source: PdfTextCandidate['source'], rawText: unknown): PdfTextCandidate | null {
  const text = String(rawText ?? '')
  if (!compactText(text)) return null
  return {
    source,
    text,
    score: scorePdfTextQuality(text),
  }
}

async function extractPdfTextWithPdfJs(
  filePath: string,
  loadPdfJsModule: () => Promise<any> = () => import('pdfjs-dist/legacy/build/pdf.mjs'),
) {
  const pdfjs = await loadPdfJsModule()
  const loadingTask = pdfjs.getDocument({
    url: pathToFileURL(filePath).href,
    standardFontDataUrl: path.join(PDFJS_ROOT, 'standard_fonts') + '/',
    cMapUrl: path.join(PDFJS_ROOT, 'cmaps') + '/',
    cMapPacked: true,
    useSystemFonts: true,
  })

  const doc = await loadingTask.promise
  try {
    const pages: string[] = []
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent({ includeMarkedContent: false })
      pages.push(content.items.map((item: any) => item?.str || '').join(' '))
    }
    return pages.join('\n')
  } finally {
    await doc.destroy?.()
  }
}

async function runSystemPdftotext(filePath: string) {
  const candidates = [
    process.env.PDFTOTEXT_BIN,
    '/opt/homebrew/bin/pdftotext',
    '/usr/local/bin/pdftotext',
    'pdftotext',
  ].filter(Boolean) as string[]
  const seen = new Set<string>()

  for (const binary of candidates) {
    if (seen.has(binary)) continue
    seen.add(binary)
    try {
      const { stdout } = await execFileAsync(binary, ['-layout', filePath, '-'], {
        maxBuffer: 20 * 1024 * 1024,
      })
      return String(stdout || '')
    } catch (error: any) {
      if (error?.code === 'ENOENT') continue
      if (error?.stdout) return String(error.stdout)
      logTaskProgress('ScriptImport', 'pdftotext-failed', {
        binary,
        error: String(error?.message || error),
      })
    }
  }
  return null
}

export async function extractPdfTextFromFile(
  filePath: string,
  data?: ArrayBuffer,
  options: PdfExtractionOptions = {},
) {
  const candidates: PdfTextCandidate[] = []
  const errors: string[] = []

  function acceptCandidate(candidate: PdfTextCandidate | null, primary = false) {
    if (!candidate) return ''
    candidates.push(candidate)
    if (!isUsablePrimaryPdfText(candidate.text)) return ''
    logTaskProgress('ScriptImport', 'pdf-extract-selected', {
      source: candidate.source,
      score: candidate.score,
      candidates: candidates.map(item => ({ source: item.source, score: item.score, length: item.text.length })),
      primary,
    })
    return candidate.text
  }

  try {
    const pdftotext = options.runPdftotext
      ? await options.runPdftotext(filePath)
      : await runSystemPdftotext(filePath)
    const accepted = acceptCandidate(buildPdfCandidate('pdftotext', pdftotext), true)
    if (accepted) return accepted
  } catch (error: any) {
    errors.push(`pdftotext: ${error?.message || String(error)}`)
  }

  try {
    const text = await extractPdfTextWithPdfJs(filePath, options.loadPdfJsModule)
    const accepted = acceptCandidate(buildPdfCandidate('pdfjs', text))
    if (accepted) return accepted
  } catch (error: any) {
    errors.push(`pdfjs: ${error?.message || String(error)}`)
  }

  if (data) {
    try {
      const text = await extractPdfTextFromBuffer(data, options.loadPdfParseModule)
      const accepted = acceptCandidate(buildPdfCandidate('pdf-parse', text))
      if (accepted) return accepted
    } catch (error: any) {
      errors.push(`pdf-parse: ${error?.message || String(error)}`)
    }
  }

  const best = candidates.sort((a, b) => b.score - a.score)[0]
  if (!best || !isUsablePrimaryPdfText(best.text)) {
    const detail = errors.length ? `（${errors.join('；').slice(0, 300)}）` : ''
    throw new Error(`PDF 无法可靠提取文本，请改用 docx/txt 或安装 Poppler/pdftotext${detail}`)
  }
  return best.text
}

function buildSingleEpisodePreview(fullScriptContent: string, title = '第1集'): EpisodeSplitPreviewPayload {
  const rawContent = trimBoundaryBlankLines(fullScriptContent)
  if (!rawContent) throw new Error('整剧文本不能为空')
  return {
    source_mode: 'explicit',
    detected_episode_count: 1,
    episodes: [{
      episode_number: 1,
      title,
      summary: deriveSummary(rawContent),
      raw_content: rawContent,
    }],
  }
}

export function detectExplicitEpisodeSegments(fullText: string): EpisodeSplitPreviewPayload | null {
  const normalized = normalizeLineEndings(fullText)
  if (!compactText(normalized)) return null

  const lines = normalized.split('\n')
  const headings = lines
    .map((line, index) => ({ line, index, heading: parseExplicitHeading(line) }))
    .filter((item) => !!item.heading) as Array<{ line: string; index: number; heading: { episode_number: number; title: string; marker: string } }>

  if (headings.length < 1) return null
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].heading.episode_number !== i + 1) return null
  }

  const episodes: EpisodeSplitPreviewItem[] = headings.map((entry, index) => {
    const nextIndex = headings[index + 1]?.index ?? lines.length
    const rawContent = trimBoundaryBlankLines(lines.slice(entry.index + 1, nextIndex).join('\n'))
    return {
      episode_number: entry.heading.episode_number,
      title: entry.heading.title,
      summary: deriveSummary(rawContent),
      raw_content: rawContent,
    }
  })

  if (episodes.some((item) => !item.raw_content)) return null

  return {
    source_mode: 'explicit',
    detected_episode_count: episodes.length,
    episodes,
  }
}

function getSplitterSystemPrompt(language?: string | null) {
  const [row] = db.select().from(schema.agentConfigs)
    .where(eq(schema.agentConfigs.agentType, 'episode_splitter'))
    .all()
  return [
    compactText(row?.systemPrompt) || DEFAULT_EPISODE_SPLITTER_PROMPT,
    loadAgentSkills('episode_splitter'),
    buildEpisodeSplitLanguageInstruction(language),
    EPISODE_SPLIT_SOURCE_BOUNDARY_CONTRACT,
  ].filter(Boolean).join('\n\n')
}

export function __buildEpisodeSplitterSystemPrompt_FOR_TESTS(language?: string | null) {
  return getSplitterSystemPrompt(language)
}

export function buildEpisodeSplitLanguageInstruction(language?: string | null) {
  if (language === 'en') {
    return [
      '项目对白/TTS 语言：English。',
      '拆集阶段不得翻译或改写任何内容。',
      '如果原文不是英文，也必须只返回原文中的边界片段；翻译只能发生在后续 AI 改写剧本阶段。',
      'Do not translate, rewrite, polish, or generate episode body text during episode splitting.',
    ].join('\n')
  }

  return [
    '项目对白/TTS 语言：中文。',
    '拆集阶段不得翻译、改写、润色、扩写或补写任何内容。',
    '如果原文不是中文，也必须只返回原文中的边界片段；翻译只能发生在后续 AI 改写剧本阶段。',
  ].join('\n')
}

async function requestEpisodeSplitFromAI(options: {
  dramaId: number
  title: string
  description?: string | null
  style?: string | null
  language?: string | null
  fullScriptContent: string
  targetEpisodeCount: number
}) {
  const config = getTextConfig()
  const provider = createOpenAI({
    baseURL: getTextProviderBaseUrl(config),
    apiKey: config.apiKey,
  } as any)
  const model = provider.chat(config.model)
  const system = getSplitterSystemPrompt(options.language)
  const maxTokens = resolveEpisodeSplitMaxTokens(options.targetEpisodeCount, config.settings)
  const prompt = [
    `项目标题：${options.title}`,
    options.description ? `项目描述：${options.description}` : '',
    options.style ? `项目风格：${options.style}` : '',
    `目标集数：${options.targetEpisodeCount}`,
    '请只判断下面整剧原稿的逐集切分边界。',
    '只能返回每集 title、summary、start_quote、end_quote；不要返回 raw_content。',
    'start_quote/end_quote 必须逐字来自原文，系统会用它们从原文切出正文。',
    '整剧原稿如下：',
    options.fullScriptContent,
  ].filter(Boolean).join('\n\n')

  logTaskProgress('EpisodeSplit', 'ai-request', {
    dramaId: options.dramaId,
    model: config.model,
    targetEpisodeCount: options.targetEpisodeCount,
    maxTokens,
  })
  logTaskPayload('EpisodeSplit', 'ai-request-payload', {
    system,
    prompt_preview: prompt.slice(0, 500),
  })

  try {
    const result = await model.doGenerate({
      inputFormat: 'messages',
      mode: { type: 'regular' },
      prompt: [
        { role: 'system', content: [{ type: 'text', text: system }] },
        { role: 'user', content: [{ type: 'text', text: prompt }] },
      ],
      providerOptions: {},
      temperature: 0.2,
      maxTokens,
    } as any)

    const text = extractAITextResult(result)
    logTaskPayload('EpisodeSplit', 'ai-response-shape', summarizeAITextResult(result, text))
    return parseJsonObject(text)
  } catch (error: any) {
    throw formatEpisodeSplitAIError(error, config)
  }
}

export async function generateSplitPreview(options: {
  dramaId: number
  fullScriptContent: string
  targetEpisodeCount?: number | null
}) {
  const drama = getActiveDrama(options.dramaId)
  if (!drama) throw new Error('剧本不存在')

  const fullScriptContent = compactText(options.fullScriptContent)
  if (!fullScriptContent) throw new Error('整剧文本不能为空')

  const explicit = detectExplicitEpisodeSegments(fullScriptContent)
  if (explicit) {
    return {
      preview: explicit,
      source_mode: 'explicit' as const,
      detected_episode_count: explicit.detected_episode_count,
      can_customize_episode_count: false,
      requires_target_episode_count: false,
    }
  }

  if (!options.targetEpisodeCount || Number(options.targetEpisodeCount) < 1) {
    return {
      preview: null,
      source_mode: null,
      detected_episode_count: 0,
      can_customize_episode_count: true,
      requires_target_episode_count: true,
    }
  }

  if (Number(options.targetEpisodeCount) === 1) {
    const preview = buildSingleEpisodePreview(fullScriptContent)
    return {
      preview,
      source_mode: 'explicit' as const,
      detected_episode_count: 1,
      can_customize_episode_count: false,
      requires_target_episode_count: false,
    }
  }

  const payload = await requestEpisodeSplitFromAI({
    dramaId: options.dramaId,
    title: drama.title,
    description: drama.description,
    style: drama.style,
    language: drama.language,
    fullScriptContent,
    targetEpisodeCount: Number(options.targetEpisodeCount),
  })

  const normalized = normalizeSplitPreview(
    buildSplitPreviewFromBoundaryPayload(payload, fullScriptContent, Number(options.targetEpisodeCount)),
    Number(options.targetEpisodeCount),
  )

  return {
    preview: normalized,
    source_mode: 'ai' as const,
    detected_episode_count: normalized.detected_episode_count,
    can_customize_episode_count: true,
    requires_target_episode_count: false,
  }
}

function serializeSplitPreview(preview: EpisodeSplitPreviewPayload | null) {
  return preview ? JSON.stringify(preview) : null
}

function selectFallbackConfigId(serviceType: 'image' | 'video' | 'audio') {
  const [config] = db.select().from(schema.aiServiceConfigs)
    .where(and(
      eq(schema.aiServiceConfigs.serviceType, serviceType),
      eq(schema.aiServiceConfigs.isActive, true),
      isNull(schema.aiServiceConfigs.deletedAt),
    ))
    .all()
    .sort((a, b) => (b.priority || 0) - (a.priority || 0))
  return config?.id ?? null
}

function selectInheritedEpisodeConfigs(dramaId: number) {
  const existingEpisodes = db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .all()
    .sort((a, b) => a.episodeNumber - b.episodeNumber)

  const preferred = existingEpisodes.find((item) => item.imageConfigId && item.videoConfigId && item.audioConfigId)
  return {
    image_config_id: preferred?.imageConfigId ?? selectFallbackConfigId('image'),
    video_config_id: preferred?.videoConfigId ?? selectFallbackConfigId('video'),
    audio_config_id: preferred?.audioConfigId ?? selectFallbackConfigId('audio'),
  }
}

function buildApplySplitChangedRawContentSet(
  existingEpisodes: Array<typeof schema.episodes.$inferSelect>,
  nextEpisodes: EpisodeSplitPreviewItem[],
) {
  const existingByNumber = new Map(existingEpisodes.map((item) => [item.episodeNumber, item]))
  const changed = new Set<number>()
  for (const preview of nextEpisodes) {
    const existing = existingByNumber.get(preview.episode_number)
    if (!existing) continue
    if (compactText(existing.content) !== compactText(preview.raw_content)) {
      changed.add(preview.episode_number)
    }
  }
  return changed
}

function episodeHasProgress(episodeId: number) {
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  if (!episode) return false
  if (compactText(episode.scriptContent)) return true
  if (compactText(episode.videoUrl)) return true

  const hasQueue = db.select().from(schema.episodeQueueTasks)
    .where(eq(schema.episodeQueueTasks.episodeId, episodeId))
    .all()
    .some((item) => item.status === 'waiting' || item.status === 'running')
  if (hasQueue) return true

  if (db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, episodeId)).all().length) return true
  if (db.select().from(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, episodeId)).all().length) return true
  if (db.select().from(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, episodeId)).all().length) return true
  if (db.select().from(schema.episodeProps).where(eq(schema.episodeProps.episodeId, episodeId)).all().length) return true

  const storyboardIds = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .all()
    .map((item) => item.id)

  if (storyboardIds.length) {
    if (db.select().from(schema.imageGenerations)
      .where(inArray(schema.imageGenerations.storyboardId, storyboardIds)).all().length) return true
    if (db.select().from(schema.videoGenerations)
      .where(inArray(schema.videoGenerations.storyboardId, storyboardIds)).all().length) return true
  }

  const scopedCustomReferenceConditions = [
    and(
      eq(schema.assets.dramaId, episode.dramaId),
      eq(schema.assets.category, 'custom_reference'),
      eq(schema.assets.episodeId, episodeId),
      isNull(schema.assets.deletedAt),
    ),
  ]
  if (storyboardIds.length) {
    scopedCustomReferenceConditions.push(and(
      eq(schema.assets.dramaId, episode.dramaId),
      eq(schema.assets.category, 'custom_reference'),
      inArray(schema.assets.storyboardId, storyboardIds),
      isNull(schema.assets.deletedAt),
    ))
  }
  const segmentIds = db.select().from(schema.segments)
    .where(eq(schema.segments.episodeId, episodeId))
    .all()
    .map((item) => item.id)
  if (segmentIds.length) {
    scopedCustomReferenceConditions.push(and(
      eq(schema.assets.dramaId, episode.dramaId),
      eq(schema.assets.category, 'custom_reference'),
      inArray(schema.assets.segmentId, segmentIds),
      isNull(schema.assets.deletedAt),
    ))
  }
  if (db.select().from(schema.assets).where(or(...scopedCustomReferenceConditions)!).all().length) return true

  const customRepairShotIds = db.select().from(schema.customRepairShots)
    .where(and(
      eq(schema.customRepairShots.episodeId, episodeId),
      isNull(schema.customRepairShots.deletedAt),
    ))
    .all()
    .map((item) => item.id)

  const scopedPromptReferenceConditions = [
    and(
      eq(schema.promptReferences.dramaId, episode.dramaId),
      eq(schema.promptReferences.episodeId, episodeId),
      isNull(schema.promptReferences.deletedAt),
    ),
  ]
  if (storyboardIds.length) {
    scopedPromptReferenceConditions.push(and(
      eq(schema.promptReferences.dramaId, episode.dramaId),
      inArray(schema.promptReferences.storyboardId, storyboardIds),
      isNull(schema.promptReferences.deletedAt),
    ))
  }
  if (segmentIds.length) {
    scopedPromptReferenceConditions.push(and(
      eq(schema.promptReferences.dramaId, episode.dramaId),
      inArray(schema.promptReferences.segmentId, segmentIds),
      isNull(schema.promptReferences.deletedAt),
    ))
  }
  if (customRepairShotIds.length) {
    scopedPromptReferenceConditions.push(and(
      eq(schema.promptReferences.dramaId, episode.dramaId),
      inArray(schema.promptReferences.customRepairShotId, customRepairShotIds),
      isNull(schema.promptReferences.deletedAt),
    ))
  }
  if (db.select().from(schema.promptReferences).where(or(...scopedPromptReferenceConditions)!).all().length) return true

  if (db.select().from(schema.videoComposes).where(and(
    eq(schema.videoComposes.episodeId, episodeId),
    or(isNull(schema.videoComposes.dramaId), eq(schema.videoComposes.dramaId, episode.dramaId))!,
  )).all().length) return true
  if (db.select().from(schema.videoMerges).where(and(
    eq(schema.videoMerges.episodeId, episodeId),
    or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, episode.dramaId))!,
  )).all().length) return true

  return false
}

function ensureEpisodeStageRunsForSplitTransaction(tx: any, episodeId: number, ts: string) {
  const existing = tx.select().from(schema.episodeStageRuns)
    .where(eq(schema.episodeStageRuns.episodeId, episodeId))
    .all()
  const existingStageTypes = new Set(existing.map((item: typeof schema.episodeStageRuns.$inferSelect) => item.stageType))
  for (const stageType of EPISODE_STAGE_ORDER) {
    if (existingStageTypes.has(stageType)) continue
    tx.insert(schema.episodeStageRuns).values({
      episodeId,
      stageType,
      status: 'pending',
      verificationStatus: 'pending',
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }
}

function resetEpisodeStageRunsForContentRewrite(tx: any, episodeId: number, ts: string) {
  const resetFromIndex = EPISODE_STAGE_ORDER.indexOf('script_rewrite')
  for (const stageType of EPISODE_STAGE_ORDER.slice(resetFromIndex)) {
    tx.update(schema.episodeStageRuns)
      .set({
        status: 'pending',
        retryCount: 0,
        errorMessage: null,
        verificationStatus: 'pending',
        verificationReport: null,
        inputSnapshot: null,
        outputSnapshot: null,
        startedAt: null,
        completedAt: null,
        updatedAt: ts,
      })
      .where(and(
        eq(schema.episodeStageRuns.episodeId, episodeId),
        eq(schema.episodeStageRuns.stageType, stageType),
      ))
      .run()
  }
}

export function applySplitPreviewToDrama(
  dramaId: number,
  episodes: EpisodeSplitPreviewItem[],
  options?: { sourceMode?: SplitSourceMode | string | null },
) {
  const drama = getActiveDrama(dramaId)
  if (!drama) throw new Error('剧本不存在')
  const storedPreview = parseStoredSplitPreview(drama.splitPreview)
  const normalized = normalizeSplitPreview({
    source_mode: normalizeSplitSourceMode(options?.sourceMode || storedPreview?.source_mode),
    detected_episode_count: episodes.length,
    episodes,
  })

  const ts = now()
  const existingEpisodes = db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .all()
    .sort((a, b) => a.episodeNumber - b.episodeNumber)

  const existingEpisodeCount = existingEpisodes.length
  const targetEpisodeCount = normalized.episodes.length
  const allowsInitialExpand = existingEpisodeCount === 1
    && targetEpisodeCount !== existingEpisodeCount
    && !episodeHasProgress(existingEpisodes[0]?.id || 0)

  if (targetEpisodeCount !== existingEpisodeCount && !allowsInitialExpand) {
    throw new Error('检测到目标集数变化，请新建项目导入，不在当前项目内直接改总集数')
  }

  const changedRawContentEpisodeNumbers = buildApplySplitChangedRawContentSet(existingEpisodes, normalized.episodes)
  const changedRawContentWithProgress = existingEpisodes
    .filter((item) => changedRawContentEpisodeNumbers.has(item.episodeNumber))
    .filter((item) => episodeHasProgress(item.id))
    .map((item) => item.episodeNumber)

  if (changedRawContentWithProgress.length) {
    throw new Error(`第${changedRawContentWithProgress.join('、第')}集原始内容已变更，请先导出当前所有资产，再决定是否覆盖当前项目`)
  }

  const targetNumbers = new Set(normalized.episodes.map((item) => item.episode_number))
  const blockedEpisodeNumbers = existingEpisodes
    .filter((item) => targetNumbers.has(item.episodeNumber))
    .filter((item) => !changedRawContentEpisodeNumbers.has(item.episodeNumber))
    .filter((item) => episodeHasProgress(item.id))
    .map((item) => item.episodeNumber)

  if (blockedEpisodeNumbers.length) {
    throw new Error(`以下剧集已有制作进度，不能覆盖：第${blockedEpisodeNumbers.join('、第')}集`)
  }

  const inheritedConfigIds = selectInheritedEpisodeConfigs(dramaId)
  let videoOutputDefaults = { aspect_ratio: '9:16', resolution: '720p', fps: 24 }
  try {
    const metadata = drama.metadata ? JSON.parse(drama.metadata) : {}
    videoOutputDefaults = {
      aspect_ratio: metadata?.video_output_defaults?.aspect_ratio || '9:16',
      resolution: metadata?.video_output_defaults?.resolution || '720p',
      fps: Number(metadata?.video_output_defaults?.fps || 24),
    }
  } catch {}
  const createdEpisodeNumbers: number[] = []
  const updatedEpisodeNumbers: number[] = []
  const deletedEpisodeNumbers: number[] = []

  const episodeMap = new Map(existingEpisodes.map((item) => [item.episodeNumber, item]))
  db.transaction((tx) => {
    for (const preview of normalized.episodes) {
      const existing = episodeMap.get(preview.episode_number)
      if (existing) {
        const rawContentChanged = changedRawContentEpisodeNumbers.has(preview.episode_number)
        tx.update(schema.episodes).set({
          title: preview.title,
          content: preview.raw_content,
          scriptContent: rawContentChanged ? null : existing.scriptContent,
          status: rawContentChanged ? 'draft' : existing.status,
          updatedAt: ts,
        }).where(eq(schema.episodes.id, existing.id)).run()
        runApplySplitWriteHook('episode-updated', preview.episode_number)
        ensureEpisodeStageRunsForSplitTransaction(tx, existing.id, ts)
        if (rawContentChanged) {
          resetEpisodeStageRunsForContentRewrite(tx, existing.id, ts)
        }
        updatedEpisodeNumbers.push(preview.episode_number)
        continue
      }

      const episodeRes = tx.insert(schema.episodes).values({
        dramaId,
        episodeNumber: preview.episode_number,
        title: preview.title,
        content: preview.raw_content,
        scriptContent: null,
        status: 'draft',
        imageConfigId: inheritedConfigIds.image_config_id,
        videoConfigId: inheritedConfigIds.video_config_id,
        audioConfigId: inheritedConfigIds.audio_config_id,
        videoAspectRatio: videoOutputDefaults.aspect_ratio,
        videoResolution: videoOutputDefaults.resolution,
        videoFps: videoOutputDefaults.fps,
        createdAt: ts,
        updatedAt: ts,
      }).run()
      runApplySplitWriteHook('episode-created', preview.episode_number)
      ensureEpisodeStageRunsForSplitTransaction(tx, Number(episodeRes.lastInsertRowid), ts)
      createdEpisodeNumbers.push(preview.episode_number)
    }

    tx.update(schema.dramas).set({
      totalEpisodes: normalized.episodes.length,
      splitPreview: serializeSplitPreview(normalized),
      splitStatus: 'completed',
      splitErrorMessage: null,
      updatedAt: ts,
    }).where(eq(schema.dramas.id, dramaId)).run()
    runApplySplitWriteHook('drama-updated')
    assertApplySplitWriteConsistency(tx, dramaId, normalized)
  })

  return {
    preview: normalized,
    created_episode_numbers: createdEpisodeNumbers,
    updated_episode_numbers: updatedEpisodeNumbers,
    deleted_episode_numbers: deletedEpisodeNumbers,
    blocked_episode_numbers: [],
  }
}

export async function persistImportedScriptFile(options: {
  dramaId: number
  fileName: string
  data: ArrayBuffer
  contentType?: string | null
  size?: number | null
}) {
  const drama = getActiveDrama(options.dramaId)
  if (!drama) throw new Error('剧本不存在')
  const ext = options.fileName.split('.').pop()?.toLowerCase()
  const sourceType = IMPORTED_SCRIPT_TYPES.includes(ext as ImportedScriptType)
    ? ext as ImportedScriptType
    : null
  if (!sourceType) throw new Error('仅支持 txt、pdf、docx、fdx 文件')
  const size = Number(options.size ?? options.data.byteLength ?? 0)
  if (!Number.isFinite(size) || size <= 0) throw new Error('上传文件为空，请选择有效剧本文件')
  if (size > IMPORTED_SCRIPT_MAX_BYTES) throw new Error('剧本文件不能超过 50MB')
  const contentType = String(options.contentType || '').split(';')[0]?.trim().toLowerCase() || ''
  const allowedTypes = IMPORTED_SCRIPT_ALLOWED_CONTENT_TYPES[sourceType]
  if (!IMPORTED_SCRIPT_GENERIC_CONTENT_TYPES.has(contentType) && !allowedTypes.some(pattern => pattern.test(contentType))) {
    throw new Error(`文件类型与扩展名不匹配，请上传真实的 ${sourceType} 文件`)
  }

  const sourcePath = await saveUploadedFile(options.data, 'uploads', options.fileName)
  const absolutePath = getAbsolutePath(sourcePath)

  let fullScriptContent = ''
  if (sourceType === 'txt') {
    fullScriptContent = Buffer.from(options.data).toString('utf8')
  } else if (sourceType === 'docx') {
    const mammoth = await import('mammoth')
    const result = await mammoth.extractRawText({ path: absolutePath })
    fullScriptContent = result.value
  } else if (sourceType === 'pdf') {
    fullScriptContent = await extractPdfTextFromFile(absolutePath, options.data)
  } else if (sourceType === 'fdx') {
    fullScriptContent = extractFdxTextFromBuffer(options.data)
  }

  const validationText = compactText(fullScriptContent)
  if (!validationText || validationText.length < 20) {
    throw new Error(sourceType === 'pdf'
      ? 'PDF 无法提取足够文本，请改用 docx/txt 或手动粘贴'
      : '文件正文提取失败，请检查文件内容')
  }

  const preview = detectExplicitEpisodeSegments(fullScriptContent)
    || (Number(drama.totalEpisodes || 1) === 1 ? buildSingleEpisodePreview(fullScriptContent) : null)
  const ts = now()
  db.update(schema.dramas).set({
    fullScriptContent,
    fullScriptSourceName: options.fileName,
    fullScriptSourcePath: sourcePath,
    fullScriptSourceType: sourceType,
    splitPreview: serializeSplitPreview(preview),
    splitStatus: preview ? 'completed' : 'pending',
    splitErrorMessage: null,
    updatedAt: ts,
  }).where(eq(schema.dramas.id, options.dramaId)).run()

  return {
    full_script_content: fullScriptContent,
    full_script_source_name: options.fileName,
    full_script_source_path: sourcePath,
    full_script_source_type: sourceType,
    split_mode: preview ? 'explicit' : 'undetermined',
    detected_episode_count: preview?.detected_episode_count || 0,
    can_customize_episode_count: !preview,
    requires_target_episode_count: !preview,
    preview,
  }
}

export async function analyzeAndPersistSplitPreview(options: {
  dramaId: number
  fullScriptContent?: string | null
  targetEpisodeCount?: number | null
  sourceType?: ScriptSourceType
}) {
  const drama = getActiveDrama(options.dramaId)
  if (!drama) throw new Error('剧本不存在')

  const fullScriptContent = compactText(options.fullScriptContent || drama.fullScriptContent)
  if (!fullScriptContent) throw new Error('整剧文本不能为空')

  const ts = now()
  if (options.fullScriptContent !== undefined) {
    db.update(schema.dramas).set({
      fullScriptContent,
      fullScriptSourceType: options.sourceType || drama.fullScriptSourceType || 'manual',
      splitStatus: 'processing',
      splitErrorMessage: null,
      updatedAt: ts,
    }).where(eq(schema.dramas.id, options.dramaId)).run()
  }

  try {
    const result = await generateSplitPreview({
      dramaId: options.dramaId,
      fullScriptContent,
      targetEpisodeCount: options.targetEpisodeCount,
    })

    db.update(schema.dramas).set({
      fullScriptContent,
      splitPreview: serializeSplitPreview(result.preview),
      splitStatus: result.preview ? 'completed' : 'pending',
      splitErrorMessage: null,
      updatedAt: now(),
    }).where(eq(schema.dramas.id, options.dramaId)).run()

    return result
  } catch (error: any) {
    logTaskError('EpisodeSplit', 'preview', { dramaId: options.dramaId, error: error.message })
    db.update(schema.dramas).set({
      fullScriptContent,
      splitStatus: 'failed',
      splitErrorMessage: error.message || '拆集失败',
      updatedAt: now(),
    }).where(eq(schema.dramas.id, options.dramaId)).run()
    throw error
  }
}

export function parseStoredSplitPreview(value?: string | null): EpisodeSplitPreviewPayload | null {
  if (!value) return null
  try {
    return normalizeSplitPreview(JSON.parse(value))
  } catch {
    return null
  }
}
