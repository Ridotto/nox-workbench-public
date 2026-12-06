import { createOpenAI } from '@ai-sdk/openai'
import { eq, and, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { buildScriptRewriteInstruction, SCRIPT_REWRITER_DEFAULT_PROMPT } from '../agents/script-rewriter-guidance.js'
import { buildAgentPromptSourceEvidence, buildAgentRuntimeInstructions } from '../agents/index.js'
import { loadAgentSkills } from '../agents/skills.js'
import { getTextConfig, getTextProviderBaseUrl } from './ai.js'
import { getActiveEpisode } from './production-guards.js'
import { now } from '../utils/response.js'
import { logTaskPayload, logTaskProgress } from '../utils/task-logger.js'

type ScriptRewriteResult = {
  type: 'done'
  text: string
  promptSourceEvidence: ReturnType<typeof buildAgentPromptSourceEvidence>
  toolCalls: Array<{ toolName: string; args?: Record<string, unknown> }>
  toolResults: Array<{ toolName: string; result: string }>
}

type GenerateScriptRewriteText = (options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
}) => Promise<string>

function compactText(value: unknown) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim()
}

function readPositiveInteger(value: unknown) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.floor(parsed)
}

function resolveScriptRewriteMaxTokens(settings?: Record<string, unknown>, agentMaxTokens?: number | null) {
  const candidates = [
    readPositiveInteger(agentMaxTokens),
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
  return compactText(contentText || result?.text || result?.response?.text || '')
}

function getScriptRewriterConfig() {
  const rows = db.select().from(schema.agentConfigs)
    .where(and(
      eq(schema.agentConfigs.agentType, 'script_rewriter'),
      isNull(schema.agentConfigs.deletedAt),
    ))
    .all()
  return rows.find(row => row.isActive) || rows[0] || null
}

async function generateScriptRewriteTextWithProvider(options: {
  prompt: string
  model: string
  temperature: number
  maxTokens: number
}) {
  const config = getTextConfig()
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

export async function runScriptRewriteDirect(options: {
  episodeId: number
  dramaId: number
  instructions?: string | null
  generateText?: GenerateScriptRewriteText
  skillsDir?: string
}): Promise<ScriptRewriteResult> {
  const episode = getActiveEpisode(options.episodeId)
  if (!episode || episode.dramaId !== options.dramaId) throw new Error('Episode not found')

  const source = compactText(episode.content || episode.scriptContent)
  if (!source) throw new Error('Episode has no content to rewrite')

  const textConfig = getTextConfig()
  const agentConfig = getScriptRewriterConfig()
  const model = compactText(agentConfig?.model) || textConfig.model
  const temperature = Number.isFinite(Number(agentConfig?.temperature)) ? Number(agentConfig?.temperature) : 0.2
  const maxTokens = resolveScriptRewriteMaxTokens(textConfig.settings, agentConfig?.maxTokens)
  const baseInstructions = compactText(agentConfig?.systemPrompt) || SCRIPT_REWRITER_DEFAULT_PROMPT
  const skillInstructions = loadAgentSkills('script_rewriter', options.skillsDir)
  const runtimeInstructions = buildAgentRuntimeInstructions('script_rewriter', options.episodeId, options.dramaId)
  const prompt = [
    baseInstructions,
    skillInstructions,
    runtimeInstructions,
    buildScriptRewriteInstruction(source, options.instructions || ''),
    '',
    '请只输出改写后的完整格式化剧本正文，不要输出解释、计划或 markdown 代码块。',
  ].filter(Boolean).join('\n\n')
  const promptSourceEvidence = buildAgentPromptSourceEvidence('script_rewriter', options.episodeId, options.dramaId, {
    skillsDir: options.skillsDir,
    userInstruction: options.instructions,
    finalPromptLength: prompt.length,
  })

  logTaskProgress('ScriptRewrite', 'direct-request', {
    episodeId: options.episodeId,
    dramaId: options.dramaId,
    model,
    maxTokens,
  })
  logTaskPayload('ScriptRewrite', 'direct-request-payload', {
    prompt_preview: prompt.slice(0, 500),
    source_length: source.length,
  })

  const text = compactText(await (options.generateText || generateScriptRewriteTextWithProvider)({
    prompt,
    model,
    temperature,
    maxTokens,
  }))
  if (!text) throw new Error('AI 改写返回为空，请重试')

  db.update(schema.episodes)
    .set({ scriptContent: text, updatedAt: now() })
    .where(eq(schema.episodes.id, options.episodeId))
    .run()

  return {
    type: 'done',
    text,
    promptSourceEvidence,
    toolCalls: [
      { toolName: 'read_episode_script' },
      { toolName: 'rewrite_to_screenplay', args: { direct: true } },
      { toolName: 'save_script', args: { direct: true } },
    ],
    toolResults: [
      { toolName: 'read_episode_script', result: JSON.stringify({ episode_id: options.episodeId, word_count: source.length }) },
      { toolName: 'rewrite_to_screenplay', result: JSON.stringify({ mode: 'direct_non_streaming' }) },
      { toolName: 'save_script', result: JSON.stringify({ message: 'Script saved', word_count: text.length }) },
    ],
  }
}
