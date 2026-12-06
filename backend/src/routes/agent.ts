/**
 * Agent 聊天路由 — 非流式版本
 */
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { buildAgentPromptSourceEvidence, createAgent, validAgentTypes } from '../agents/index.js'
import { db, schema } from '../db/index.js'
import { success, badRequest } from '../utils/response.js'
import { logTaskError, logTaskPayload, logTaskProgress, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { markEpisodeStageStatus } from '../services/pipeline-governance.js'
import {
  ensureEpisodeStoryboardVersion,
  getEpisodeStoryboardVersion,
  getStoryboardAgentFailureMessage,
  inspectStoryboardAgentResult,
  requireActiveEpisodeStoryboardVersion,
  requireUnlockedEpisodeStoryboardVersion,
} from '../services/storyboard-versions.js'
import { requireActiveDrama } from '../services/production-guards.js'
import { listCanonicalEpisodeAssets } from '../services/asset-library-read-bridge.js'
import { runScriptRewriteDirect } from '../services/script-rewrite.js'
import { assertExtractorVerificationComplete, runExtractorStructured } from '../services/structured-extractor.js'
import {
  assertStoryboardVerificationComplete,
  getStoryboardStructuredFailureDiagnostics,
  runStoryboardStructured,
} from '../services/structured-storyboard.js'

const app = new Hono()

const AGENT_STAGE_MAP = {
  script_rewriter: 'script_rewrite',
  extractor: 'extract_assets',
  voice_assigner: 'voice_assignment',
  storyboard_breaker: 'storyboard',
  storyboard_refiner: 'storyboard',
} as const

const PROMPT_SOURCE_EVIDENCE_AGENT_TYPES = new Set([
  'script_rewriter',
  'extractor',
  'storyboard_breaker',
  'storyboard_refiner',
])
const BACKGROUND_ONLY_AGENT_TYPES = new Set(['storyboard_breaker'])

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
        if (parsedMessage) return String(parsedMessage).trim()
      } catch {
        if (candidate.trim()) return candidate.trim()
      }
    }

    const objectMessage = candidate?.message || candidate?.error?.message
    if (objectMessage) return String(objectMessage).trim()
  }

  return ''
}

function normalizeAgentErrorMessage(error: any) {
  const baseMessage = String(error?.message || 'Agent execution failed').trim()
  const providerMessage = extractProviderErrorMessage(error)
  if (providerMessage && providerMessage !== baseMessage) return providerMessage

  if (/forbidden/i.test(baseMessage) && Number(error?.statusCode || error?.cause?.statusCode || 0) === 403) {
    return '当前文本模型配置被上游拒绝（403 Forbidden），请检查该配置对应的订阅/分组权限'
  }

  return baseMessage
}

function normalizeToolName(entry: any) {
  return entry?.toolName
    || entry?.tool_name
    || entry?.tool?.toolName
    || entry?.tool?.id
    || entry?.toolCall?.toolName
    || entry?.toolCall?.tool_name
    || entry?.name
    || null
}

function normalizeToolResult(entry: any) {
  const result = entry?.result ?? entry?.output ?? entry?.data ?? null
  return typeof result === 'string' ? result : JSON.stringify(result)
}

function collectAgentToolEntries(result: any, key: 'toolCalls' | 'toolResults') {
  const topLevel = Array.isArray(result?.[key]) ? result[key] : []
  const stepLevel = Array.isArray(result?.steps)
    ? result.steps.flatMap((step: any) => Array.isArray(step?.[key]) ? step[key] : [])
    : []
  const targetType = key === 'toolCalls' ? 'tool-call' : 'tool-result'
  const messages = [
    ...(Array.isArray(result?.messages) ? result.messages : []),
    ...(Array.isArray(result?.response?.messages) ? result.response.messages : []),
    ...(Array.isArray(result?.response?.uiMessages) ? result.response.uiMessages : []),
  ]
  const messageLevel = messages.flatMap((message: any) => {
    const parts = [
      message,
      ...(Array.isArray(message?.content) ? message.content : []),
      ...(Array.isArray(message?.parts) ? message.parts : []),
    ]
    return parts.filter((part) => part?.type === targetType)
  })
  return [...topLevel, ...stepLevel, ...messageLevel]
}

function normalizeToolCalls(result: any) {
  return collectAgentToolEntries(result, 'toolCalls').map((entry: any) => ({
    toolName: normalizeToolName(entry),
    args: entry?.args ?? entry?.input ?? null,
  }))
}

function normalizeToolResults(result: any) {
  return collectAgentToolEntries(result, 'toolResults').map((entry: any) => ({
    toolName: normalizeToolName(entry),
    result: normalizeToolResult(entry),
  }))
}

function hasTool(toolNames: Set<string>, names: string[]) {
  return names.some(name => toolNames.has(name))
}

function parsePersistedToolResult(result: unknown) {
  if (result == null) return null
  if (typeof result !== 'string') return result

  const trimmed = result.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return trimmed
  }
}

function getPersistedToolResultError(result: unknown) {
  const parsed = parsePersistedToolResult(result)
  if (!parsed || typeof parsed !== 'object') return ''

  const candidates = [
    (parsed as any).error,
    (parsed as any).result?.error,
    (parsed as any).output?.error,
    (parsed as any).data?.error,
  ]

  for (const candidate of candidates) {
    if (!candidate) continue
    if (typeof candidate === 'string') return candidate.trim()
    if (candidate?.message) return String(candidate.message).trim()
  }

  return ''
}

function isSuccessfulStoryboardUpdateResult(result: unknown) {
  const parsed = parsePersistedToolResult(result)
  if (!parsed || typeof parsed !== 'object') return false
  if (getPersistedToolResultError(parsed)) return false

  const message = String((parsed as any).message || '').trim()
  return /^Storyboard \d+ updated$/.test(message)
}

function getSuccessfulToolResults(
  toolResults: Array<{ toolName?: string | null; result?: unknown }>,
  names: string[],
) {
  return toolResults.filter((toolResult) => {
    const toolName = String(toolResult.toolName || '').trim()
    return names.includes(toolName) && isSuccessfulStoryboardUpdateResult(toolResult.result)
  })
}

export function assertAgentPersistedOutput(options: {
  agentType: string
  episodeId: number
  toolCalls: Array<{ toolName?: string | null }>
  toolResults: Array<{ toolName?: string | null; result?: unknown }>
  result?: any
}) {
  const toolNames = new Set(
    [...options.toolCalls, ...options.toolResults]
      .map(item => String(item.toolName || '').trim())
      .filter(Boolean),
  )

  if (options.agentType === 'script_rewriter') {
    if (!hasTool(toolNames, ['save_script'])) {
      throw new Error('AI 改写没有调用保存剧本工具，请重试')
    }
    const [episode] = db.select().from(schema.episodes)
      .where(eq(schema.episodes.id, options.episodeId))
      .all()
    if (!String(episode?.scriptContent || '').trim()) {
      throw new Error('AI 改写没有写入格式化剧本，请重试')
    }
  }

  if (options.agentType === 'extractor') {
    if (options.result?.extractorVerification) {
      assertExtractorVerificationComplete(options.result.extractorVerification)
      return
    }
    if (!hasTool(toolNames, ['save_dedup_characters', 'save_dedup_scenes', 'save_dedup_props'])) {
      throw new Error('AI 资产提取没有调用保存角色/场景/道具工具，请重试')
    }
    const counts = {
      characters: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'character' }).length,
      scenes: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'scene' }).length,
      props: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'prop' }).length,
    }
    if (counts.characters + counts.scenes + counts.props <= 0) {
      throw new Error('AI 资产提取没有保存任何角色、场景或道具，请重试')
    }
  }

  if (options.agentType === 'storyboard_refiner') {
    if (!hasTool(toolNames, ['update_storyboard', 'updateStoryboard'])) {
      throw new Error('AI 微调没有调用更新镜头工具，请重试')
    }
    const failedUpdate = options.toolResults
      .filter(item => ['update_storyboard', 'updateStoryboard'].includes(String(item.toolName || '').trim()))
      .map(item => getPersistedToolResultError(item.result))
      .find(Boolean)
    if (failedUpdate) {
      throw new Error(`AI 微调没有完成镜头更新：${failedUpdate}`)
    }
    if (!getSuccessfulToolResults(options.toolResults, ['update_storyboard', 'updateStoryboard']).length) {
      throw new Error('AI 微调没有完成镜头更新，请重试')
    }
  }
}

// POST /agent/:type/chat — 非流式 Agent 对话
app.post('/:type/chat', async (c) => {
  const agentType = c.req.param('type')
  if (!validAgentTypes.includes(agentType)) {
    return badRequest(c, `Invalid agent type: ${agentType}`)
  }

  const body = await c.req.json()
  const { message, drama_id, episode_id } = body
  const forcedBackground = BACKGROUND_ONLY_AGENT_TYPES.has(agentType) && !body.async
  const runAsync = !!body.async || forcedBackground
  const storyboardVersionId = body.storyboard_version_id != null ? Number(body.storyboard_version_id) : null
  const sourceStoryboardVersionId = body.source_storyboard_version_id != null ? Number(body.source_storyboard_version_id) : null
  const storyboardTargetDurationSeconds = Number(
    body.storyboard_target_duration_seconds
    ?? body.storyboardTargetDurationSeconds
    ?? body.storyboard_target_duration
    ?? body.storyboardTargetDuration
    ?? 0,
  ) || undefined
  const textConfigId = Number(body.text_config_id ?? body.textConfigId ?? 0) || undefined
  const stageType = AGENT_STAGE_MAP[agentType as keyof typeof AGENT_STAGE_MAP]

  logTaskStart('Agent', agentType, {
    dramaId: drama_id,
    episodeId: episode_id,
    message,
  })
  logTaskPayload('Agent', `${agentType} input`, body)

  const episodeId = Number(episode_id || 0)
  const dramaId = Number(drama_id || 0)

  if (!episodeId || !dramaId || !Number.isFinite(episodeId) || !Number.isFinite(dramaId)) {
    logTaskError('Agent', agentType, { reason: 'missing drama_id or episode_id' })
    return badRequest(c, 'drama_id and episode_id are required')
  }

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId)).all()
  if (!episode || episode.deletedAt) {
    logTaskError('Agent', agentType, { reason: 'episode not found', episodeId })
    return badRequest(c, '剧集不存在')
  }
  if (episode.dramaId !== dramaId) {
    logTaskError('Agent', agentType, {
      reason: 'episode drama mismatch',
      episodeId,
      requestedDramaId: dramaId,
      episodeDramaId: episode.dramaId,
    })
    return badRequest(c, '剧集不属于当前项目')
  }
  try {
    requireActiveDrama(dramaId)
  } catch (error: any) {
    logTaskError('Agent', agentType, { reason: 'drama not found', dramaId })
    return badRequest(c, error?.message || 'Drama not found')
  }

  const startTime = performance.now()
  let guardedStoryboardVersionId = storyboardVersionId

  try {
    if (sourceStoryboardVersionId != null) {
      getEpisodeStoryboardVersion(episodeId, sourceStoryboardVersionId)
    }
    if (agentType === 'storyboard_breaker') {
      const targetVersion = storyboardVersionId
        ? requireActiveEpisodeStoryboardVersion(episodeId, storyboardVersionId)
        : ensureEpisodeStoryboardVersion(episodeId)
      requireUnlockedEpisodeStoryboardVersion(episodeId, targetVersion.id)
      guardedStoryboardVersionId = targetVersion.id
    } else if (agentType === 'storyboard_refiner') {
      guardedStoryboardVersionId = requireActiveEpisodeStoryboardVersion(episodeId, storyboardVersionId || null).id
    }
  } catch (err: any) {
    return badRequest(c, err?.message || '历史分镜版本为只读')
  }

  try {
    const getAgent = () => {
      const agent = createAgent(agentType, episodeId, dramaId, {
        storyboardVersionId: guardedStoryboardVersionId,
        sourceStoryboardVersionId,
      })
      if (!agent) {
        logTaskError('Agent', agentType, { reason: 'agent not found' })
        throw new Error('Agent not found')
      }
      return agent
    }
    const shouldRecordPromptSourceEvidence = PROMPT_SOURCE_EVIDENCE_AGENT_TYPES.has(agentType)
    const promptSourceEvidence = shouldRecordPromptSourceEvidence
      ? buildAgentPromptSourceEvidence(agentType, episodeId, dramaId, { userInstruction: message })
      : null
    if (stageType) {
      markEpisodeStageStatus(episodeId, stageType, 'processing', {
        inputSnapshot: {
          message,
          drama_id: dramaId,
          episode_id: episodeId,
          agent_type: agentType,
          storyboard_version_id: guardedStoryboardVersionId,
          source_storyboard_version_id: sourceStoryboardVersionId,
          storyboard_target_duration_seconds: storyboardTargetDurationSeconds || null,
          text_config_id: textConfigId,
          ...(promptSourceEvidence ? { prompt_source_evidence: promptSourceEvidence } : {}),
        },
      })
    }

    const finalizeSuccess = (result: any) => {
      const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
      logTaskSuccess('Agent', agentType, { elapsedSeconds: elapsed })

      const isStructuredStoryboardResult = agentType === 'storyboard_breaker' && !!result?.storyboardVerification
      const storyboardInspection = agentType === 'storyboard_breaker' && !isStructuredStoryboardResult
        ? inspectStoryboardAgentResult(episodeId, guardedStoryboardVersionId, result)
        : null
      const normalizedToolCalls = isStructuredStoryboardResult
        ? (result.toolCalls || [])
        : (storyboardInspection?.toolCalls || normalizeToolCalls(result))
      const normalizedToolResults = isStructuredStoryboardResult
        ? (result.toolResults || [])
        : (storyboardInspection?.toolResults || normalizeToolResults(result))

      logTaskProgress('Agent', 'tool-summary', {
        agentType,
        toolCalls: normalizedToolCalls.map((tc: any) => tc.toolName),
        toolResults: normalizedToolResults.map((tr: any) => tr.toolName),
      })
      logTaskPayload('Agent', `${agentType} tool-results`, normalizedToolResults)

      if (storyboardInspection && !storyboardInspection.saved) {
        throw new Error(getStoryboardAgentFailureMessage(storyboardInspection))
      }
      if (isStructuredStoryboardResult) {
        assertStoryboardVerificationComplete(result.storyboardVerification)
      } else {
        assertAgentPersistedOutput({
          agentType,
          episodeId,
          toolCalls: normalizedToolCalls,
          toolResults: normalizedToolResults,
          result,
        })
      }

      if (stageType) {
        const completedPromptSourceEvidence = result.promptSourceEvidence || promptSourceEvidence
        markEpisodeStageStatus(episodeId, stageType, 'completed', {
          ...(completedPromptSourceEvidence ? {
            verificationStatus: 'passed',
            verificationReport: {
              prompt_source_evidence: completedPromptSourceEvidence,
              current_run_attempted: true,
              current_run_succeeded: true,
              storyboard_verification: result.storyboardVerification || undefined,
            },
          } : {}),
          outputSnapshot: {
            text: result.text || '',
            tool_calls: normalizedToolCalls,
            tool_results: normalizedToolResults,
            ...(completedPromptSourceEvidence ? { prompt_source_evidence: completedPromptSourceEvidence } : {}),
            agent_execution: {
              agent_type: agentType,
              current_run_attempted: true,
              current_run_succeeded: true,
              artifact_readiness_source: 'current_agent_run',
            },
            extractor_verification: result.extractorVerification || undefined,
            storyboard_version_id: result.storyboardVersionId || guardedStoryboardVersionId || undefined,
            storyboard_verification: result.storyboardVerification || undefined,
          },
        })
      }

      return {
        type: 'done',
        text: result.text || '',
        toolCalls: normalizedToolCalls,
        toolResults: normalizedToolResults,
      }
    }

    const finalizeFailure = (err: any) => {
      const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
      const normalizedErrorMessage = normalizeAgentErrorMessage(err)
      logTaskError('Agent', agentType, { elapsedSeconds: elapsed, error: normalizedErrorMessage })
      if (stageType) {
        const storyboardDiagnostics = agentType === 'storyboard_breaker'
          ? getStoryboardStructuredFailureDiagnostics(err)
          : []
        markEpisodeStageStatus(episodeId, stageType, 'failed', {
          errorMessage: normalizedErrorMessage,
          outputSnapshot: {
            message: normalizedErrorMessage,
            ...(storyboardDiagnostics.length ? { storyboard_structured_failures: storyboardDiagnostics } : {}),
          },
        })
      }
      console.error(err.stack || err)
      return normalizedErrorMessage
    }

    if (agentType === 'script_rewriter') {
      const runDirectRewrite = () => runScriptRewriteDirect({
        episodeId,
        dramaId,
        instructions: message,
      })

      if (runAsync) {
        void runDirectRewrite().then((result) => {
          finalizeSuccess(result)
        }).catch((err) => {
          finalizeFailure(err)
        })

        return success(c, {
          type: 'queued',
          queued: true,
          forced_background: forcedBackground,
          stage_type: stageType || null,
          storyboard_version_id: guardedStoryboardVersionId || undefined,
        })
      }

      const result = await runDirectRewrite()
      return success(c, finalizeSuccess(result))
    }

    if (agentType === 'extractor') {
      const runStructuredExtraction = () => runExtractorStructured({
        episodeId,
        dramaId,
        instructions: message,
        textConfigId,
      })

      if (runAsync) {
        void runStructuredExtraction().then((result) => {
          finalizeSuccess(result)
        }).catch((err) => {
          finalizeFailure(err)
        })

        return success(c, {
          type: 'queued',
          queued: true,
          forced_background: forcedBackground,
          stage_type: stageType || null,
          storyboard_version_id: guardedStoryboardVersionId || undefined,
        })
      }

      const result = await runStructuredExtraction()
      return success(c, finalizeSuccess(result))
    }

    if (agentType === 'storyboard_breaker') {
      const runStructuredStoryboard = () => runStoryboardStructured({
        episodeId,
        dramaId,
        storyboardVersionId: guardedStoryboardVersionId,
        sourceStoryboardVersionId,
        storyboardTargetDurationSeconds,
        instructions: message,
        textConfigId,
      })

      if (runAsync) {
        void runStructuredStoryboard().then((result) => {
          finalizeSuccess(result)
        }).catch((err) => {
          finalizeFailure(err)
        })

        return success(c, {
          type: 'queued',
          queued: true,
          forced_background: forcedBackground,
          stage_type: stageType || null,
          storyboard_version_id: guardedStoryboardVersionId || undefined,
        })
      }

      const result = await runStructuredStoryboard()
      return success(c, finalizeSuccess(result))
    }

    const agent = getAgent()

    if (runAsync) {
      void agent.generate(
        [{ role: 'user', content: message }],
        { maxSteps: 20 },
      ).then((result) => {
        finalizeSuccess(result)
      }).catch((err) => {
        finalizeFailure(err)
      })

      return success(c, {
        type: 'queued',
        queued: true,
        forced_background: forcedBackground,
        stage_type: stageType || null,
        storyboard_version_id: guardedStoryboardVersionId || undefined,
      })
    }

    const result = await agent.generate(
      [{ role: 'user', content: message }],
      { maxSteps: 20 },
    )
    return success(c, finalizeSuccess(result))
  } catch (err: any) {
    const normalizedErrorMessage = normalizeAgentErrorMessage(err)
    const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
    logTaskError('Agent', agentType, { elapsedSeconds: elapsed, error: normalizedErrorMessage })
    if (stageType) {
      markEpisodeStageStatus(episodeId, stageType, 'failed', {
        errorMessage: normalizedErrorMessage,
        outputSnapshot: { message: normalizedErrorMessage },
      })
    }
    console.error(err.stack || err)
    return badRequest(c, normalizedErrorMessage)
  }
})

// GET /agent/:type/debug
app.get('/:type/debug', async (c) => {
  const agentType = c.req.param('type')
  if (!validAgentTypes.includes(agentType)) return badRequest(c, 'Invalid agent type')
  return success(c, { agent_type: agentType, valid: true })
})

export default app
