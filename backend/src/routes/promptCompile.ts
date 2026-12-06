import { Hono } from 'hono'
import {
  cancelVideoPromptCompile,
  compileVideoPrompt,
  getLatestVideoPromptCompile,
} from '../services/video-prompt-compiler.js'
import { success } from '../utils/response.js'

const app = new Hono()

function normalizeCompileRequest(input: Record<string, any>) {
  return {
    drama_id: Number(input.drama_id ?? input.dramaId ?? 0) || undefined,
    target_type: input.target_type ?? input.targetType,
    storyboard_id: Number(input.storyboard_id ?? input.storyboardId ?? 0) || undefined,
    segment_id: Number(input.segment_id ?? input.segmentId ?? 0) || undefined,
    custom_repair_shot_id: Number(input.custom_repair_shot_id ?? input.customRepairShotId ?? 0) || undefined,
    duration: Number(input.duration ?? 0) || undefined,
    reference_mode: input.reference_mode ?? input.referenceMode,
    mode: input.mode,
    current_prompt: input.current_prompt ?? input.currentPrompt,
    text_config_id: Number(input.text_config_id ?? input.textConfigId ?? 0) || undefined,
  }
}

function compileErrorResponse(c: any, error: any) {
  const errorCode = String(error?.code || error?.message || 'llm_call_failed')
  return c.json({
    code: 400,
    message: error?.message || errorCode,
    error_code: errorCode,
  }, 400)
}

app.post('/compile', async (c) => {
  try {
    const body = await c.req.json()
    const result = await compileVideoPrompt(normalizeCompileRequest(body))
    return success(c, result)
  } catch (error: any) {
    return compileErrorResponse(c, error)
  }
})

app.get('/compile/latest', (c) => {
  try {
    const result = getLatestVideoPromptCompile(normalizeCompileRequest({
      drama_id: c.req.query('drama_id'),
      target_type: c.req.query('target_type'),
      storyboard_id: c.req.query('storyboard_id'),
      segment_id: c.req.query('segment_id'),
      custom_repair_shot_id: c.req.query('custom_repair_shot_id'),
      duration: c.req.query('duration'),
      reference_mode: c.req.query('reference_mode'),
      mode: c.req.query('mode'),
      current_prompt: c.req.query('current_prompt'),
      text_config_id: c.req.query('text_config_id') ?? c.req.query('textConfigId'),
    }))
    return success(c, result)
  } catch (error: any) {
    return compileErrorResponse(c, error)
  }
})

app.delete('/compile', (c) => {
  try {
    const result = cancelVideoPromptCompile(normalizeCompileRequest({
      drama_id: c.req.query('drama_id'),
      target_type: c.req.query('target_type'),
      storyboard_id: c.req.query('storyboard_id'),
      segment_id: c.req.query('segment_id'),
      custom_repair_shot_id: c.req.query('custom_repair_shot_id'),
      duration: c.req.query('duration'),
      reference_mode: c.req.query('reference_mode'),
      mode: c.req.query('mode'),
      current_prompt: c.req.query('current_prompt'),
      text_config_id: c.req.query('text_config_id') ?? c.req.query('textConfigId'),
    }))
    return success(c, result)
  } catch (error: any) {
    return compileErrorResponse(c, error)
  }
})

export default app
