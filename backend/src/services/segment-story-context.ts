import { createOpenAI } from '@ai-sdk/openai'
import { getTextConfigById, getTextProviderBaseUrl, type AIConfig } from './ai.js'

export type SegmentStoryContextShot = {
  storyboardNumber: number
  title: string
  description: string
  action: string
  result: string
  dialogue: string
  atmosphere: string
  location: string
  time: string
  duration: number
}

export type SegmentStoryContextDraft = {
  id?: number | null
  segmentNumber: number
  title: string
  description: string
  duration: number
  shots: SegmentStoryContextShot[]
}

type GenerateSegmentStoryContextText = (options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
  textConfig?: AIConfig
}) => Promise<string>

let generateTextOverride: GenerateSegmentStoryContextText | null = null

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function extractProviderErrorMessage(error: any) {
  const candidates = [
    error?.responseBody,
    error?.cause?.responseBody,
    error?.data,
    error?.cause?.data,
  ]

  for (const candidate of candidates) {
    if (!candidate) continue
    if (typeof candidate === 'string') {
      try {
        const parsed = JSON.parse(candidate)
        const parsedMessage = parsed?.message || parsed?.error?.message
        if (parsedMessage) return compact(parsedMessage)
      } catch {
        if (compact(candidate)) return compact(candidate)
      }
      continue
    }

    const objectMessage = candidate?.message || candidate?.error?.message
    if (objectMessage) return compact(objectMessage)
  }

  return ''
}

function formatTextModelError(error: any, config: AIConfig) {
  const label = compact(config.name || config.provider || config.model) || '文本模型'
  const status = Number(error?.statusCode || error?.status || 0)
  const providerMessage = extractProviderErrorMessage(error)
  const fallback = compact(error?.message) || '调用失败'
  const detail = providerMessage || fallback
  return `文本模型「${label}」调用失败${status ? `（HTTP ${status}）` : ''}：${detail}`
}

function normalizeDuration(value: unknown, fallback = 5) {
  const raw = Number(value ?? fallback)
  if (!Number.isFinite(raw) || raw <= 0) return fallback
  return Math.max(1, Math.round(raw))
}

function summarizeSegmentBoundary(segment?: SegmentStoryContextDraft | null) {
  if (!segment) return '无'
  const title = compact(segment.title) || `片段 #${String(segment.segmentNumber || 0).padStart(2, '0')}`
  const description = compact(segment.description)
  const keyShots = segment.shots
    .slice(0, 2)
    .map((shot) => compact(shot.title || shot.description || shot.action))
    .filter(Boolean)
    .join(' / ')
  return [title, description, keyShots].filter(Boolean).join('｜') || title
}

function renderSegmentShots(segment: SegmentStoryContextDraft) {
  return segment.shots.map((shot) => {
    const title = compact(shot.title) || `镜头 #${String(shot.storyboardNumber || 0).padStart(2, '0')}`
    const duration = normalizeDuration(shot.duration, 5)
    const location = compact(shot.location)
    const time = compact(shot.time)
    const facts = [
      compact(shot.description),
      compact(shot.action),
      compact(shot.result) ? `结果：${compact(shot.result)}` : '',
      compact(shot.dialogue) ? `台词：${compact(shot.dialogue)}` : '',
      compact(shot.atmosphere) ? `情绪：${compact(shot.atmosphere)}` : '',
    ].filter(Boolean).join('；')
    return [
      `镜头 #${String(shot.storyboardNumber || 0).padStart(2, '0')}`,
      `${duration}秒`,
      title,
      [location, time].filter(Boolean).join(' / '),
      facts,
    ].filter(Boolean).join('｜')
  }).join('\n')
}

function buildSegmentStoryContextPrompt(options: {
  script: string
  segment: SegmentStoryContextDraft
  previousSegment?: SegmentStoryContextDraft | null
  nextSegment?: SegmentStoryContextDraft | null
}) {
  const currentTitle = compact(options.segment.title) || `片段 #${String(options.segment.segmentNumber || 0).padStart(2, '0')}`
  const currentDescription = compact(options.segment.description)
  return [
    '你是火豹短剧的片段剧情说明生成器。',
    '任务：根据整集剧本原文和当前片段镜头清单，写一段 80-220 字的中文剧情说明，帮助后续视频 Prompt 理解上下文。',
    '必须严格基于剧本原文和当前片段事实，不得编造未出现的事件、人物关系、心理转折或结局。',
    '说明必须覆盖：前面刚发生了什么、当前片段为什么重要、当前人物此刻的心理或冲突、这一段结束后马上接到哪里。',
    '只输出正文，不要标题、不要列表、不要 Markdown、不要 JSON。',
    '',
    '【整集剧本】',
    options.script,
    '',
    '【上一片段】',
    summarizeSegmentBoundary(options.previousSegment),
    '',
    '【当前片段】',
    [currentTitle, currentDescription, `总时长：${normalizeDuration(options.segment.duration, 10)}秒`].filter(Boolean).join('｜'),
    renderSegmentShots(options.segment),
    '',
    '【下一片段】',
    summarizeSegmentBoundary(options.nextSegment),
  ].join('\n')
}

async function generateSegmentStoryContextTextWithProvider(options: {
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
  const contentText = (Array.isArray(result?.content) ? result.content : [])
    .map((item: any) => item?.type === 'text' ? item.text : '')
    .join('\n')
  const fallback = (result as any)?.text || (result as any)?.response?.text || ''
  return compact(contentText || fallback || '')
}

function assertStoryContext(text: string, segment: SegmentStoryContextDraft) {
  const value = compact(text)
  if (!value) throw new Error(`片段 #${String(segment.segmentNumber || 0).padStart(2, '0')} 剧情说明返回为空`)
  if (value.length > 800) throw new Error(`片段 #${String(segment.segmentNumber || 0).padStart(2, '0')} 剧情说明过长`)
  if (/^(\{|\[|```|片段 #\d+)/.test(value)) {
    throw new Error(`片段 #${String(segment.segmentNumber || 0).padStart(2, '0')} 剧情说明格式异常`)
  }
  return value
}

export async function generateSegmentStoryContext(options: {
  script: string
  segment: SegmentStoryContextDraft
  previousSegment?: SegmentStoryContextDraft | null
  nextSegment?: SegmentStoryContextDraft | null
  textConfigId?: number | null
  generateText?: GenerateSegmentStoryContextText
}) {
  const script = compact(options.script)
  if (!script) throw new Error('缺少整集剧本，无法生成片段剧情说明')
  const textConfig = getTextConfigById(options.textConfigId)
  const model = compact(textConfig.model)
  const temperature = Number.isFinite(Number(textConfig.settings?.temperature))
    ? Number(textConfig.settings?.temperature)
    : 0.2
  const maxTokens = 1200
  const generateText = options.generateText || generateTextOverride || generateSegmentStoryContextTextWithProvider
  const prompt = buildSegmentStoryContextPrompt({
    script,
    segment: options.segment,
    previousSegment: options.previousSegment || null,
    nextSegment: options.nextSegment || null,
  })
  try {
    return assertStoryContext(await generateText({
      prompt,
      model,
      temperature,
      maxTokens,
      textConfig,
    }), options.segment)
  } catch (error: any) {
    throw new Error(formatTextModelError(error, textConfig))
  }
}

export async function generateSegmentStoryContexts(options: {
  script: string
  segments: SegmentStoryContextDraft[]
  textConfigId?: number | null
  generateText?: GenerateSegmentStoryContextText
}) {
  const script = compact(options.script)
  if (!script) throw new Error('缺少整集剧本，无法生成片段剧情说明')

  const results: Array<SegmentStoryContextDraft & { storyContext: string }> = []
  for (let index = 0; index < options.segments.length; index += 1) {
    const segment = options.segments[index]
    const storyContext = await generateSegmentStoryContext({
      script,
      segment,
      previousSegment: options.segments[index - 1] || null,
      nextSegment: options.segments[index + 1] || null,
      textConfigId: options.textConfigId,
      generateText: options.generateText,
    })
    results.push({
      ...segment,
      storyContext,
    })
  }
  return results
}

export function __setSegmentStoryContextGenerateText_FOR_TESTS(generate?: GenerateSegmentStoryContextText) {
  generateTextOverride = generate || null
}
