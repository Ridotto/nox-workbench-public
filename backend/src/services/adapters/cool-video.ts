/**
 * Cool API Gateway video adapter.
 * Docs: /v1/cool/generate submits an async task, /v1/cool/task/{id} polls it.
 */
import type {
  VideoProviderAdapter,
  ProviderRequest,
  AIConfig,
  VideoGenerationRecord,
  VideoGenResponse,
  VideoPollResponse,
} from './types'
import { joinProviderUrl } from './url'
import { buildModelPromptText, parseReferenceUrls } from './video-prompt-payload'

type CoolFileType = 'image' | 'video' | 'audio'

export class CoolVideoAdapter implements VideoProviderAdapter {
  provider = 'cool'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const files: Array<{ url: string; type: CoolFileType }> = []
    this.collectReferenceFiles(files, record)
    const model = this.normalizeModel(record.model || config.model || 'seedance_2_fast')

    const body: Record<string, unknown> = {
      prompt: this.buildPrompt(record),
      model,
      ratio: record.aspectRatio || '9:16',
      duration: this.normalizeDuration(record.duration, model),
      resolution: this.normalizeResolution(record.resolution, model),
    }

    if (files.length) body.files = files

    const optimizePromptAsync = this.readBooleanSetting(config.settings, 'optimizePromptAsync', 'optimize_prompt_async')
    if (optimizePromptAsync !== undefined) body.optimizePromptAsync = optimizePromptAsync

    const timeout = this.readPositiveIntegerSetting(config.settings, 'timeout', 'timeout_seconds')
    if (timeout !== undefined) body.timeout = timeout

    return {
      url: joinProviderUrl(config.baseUrl, '/v1/cool', '/generate'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  parseGenerateResponse(result: any): VideoGenResponse {
    const taskId = result?.task_id || result?.taskId || result?.id || result?.data?.task_id || result?.data?.id
    if (taskId) return { isAsync: true, taskId: String(taskId) }

    const videoUrl = this.extractVideoUrl(result)
    if (videoUrl) return { isAsync: false, videoUrl }

    throw new Error('Cool 平台没有返回 task_id，平台可能没有创建视频任务；请重新生成，并可在 Cool 后台确认是否有任务记录。')
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/v1/cool', `/task/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  parsePollResponse(result: any): VideoPollResponse {
    const status = String(result?.status || result?.data?.status || '').trim().toLowerCase()

    if (['success', 'succeeded', 'completed', 'complete'].includes(status)) {
      const videoUrl = this.extractVideoUrl(result)
      if (!videoUrl) return { status: 'failed', error: 'Cool task succeeded but did not return a video URL' }
      return { status: 'completed', videoUrl }
    }

    if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
      return { status: 'failed', error: this.extractError(result) }
    }

    if (['pending', 'queued'].includes(status)) return { status: 'pending' }
    return { status: 'processing' }
  }

  extractVideoUrl(result: any): string | null {
    const value = result?.result?.url
      || result?.result?.video_url
      || result?.result?.videoUrl
      || result?.result?.transcoder_url
      || result?.data?.result?.url
      || result?.data?.url
      || result?.data?.video_url
      || result?.url
      || result?.video_url
      || result?.videoUrl

    return typeof value === 'string' && value.trim() ? value.trim() : null
  }

  private buildPrompt(record: VideoGenerationRecord) {
    // Cool maps files by @图片1 / @视频1 / @音频1. Keep the shared prompt text,
    // but make image mapping lines explicit so reference order is not left implicit.
    return buildModelPromptText(record).replace(/^图片(\d+)\s*=/gm, '@图片$1 =')
  }

  private collectReferenceFiles(files: Array<{ url: string; type: CoolFileType }>, record: VideoGenerationRecord) {
    if (record.referenceMode === 'single' && record.imageUrl) {
      this.addFile(files, record.imageUrl, 'image')
    } else if (record.referenceMode === 'first_last') {
      if (record.firstFrameUrl) this.addFile(files, record.firstFrameUrl, 'image')
      if (record.lastFrameUrl) this.addFile(files, record.lastFrameUrl, 'image')
    } else if (record.referenceMode === 'multiple' || record.referenceMode === 'all_in_one') {
      for (const url of parseReferenceUrls(record.referenceImageUrls)) this.addFile(files, url, 'image')
      for (const url of parseReferenceUrls(record.referenceVideoUrls)) this.addFile(files, url, 'video')
      for (const url of parseReferenceUrls(record.referenceAudioUrls)) this.addFile(files, url, 'audio')
    }
  }

  private addFile(files: Array<{ url: string; type: CoolFileType }>, rawUrl: string, type: CoolFileType) {
    const url = String(rawUrl || '').trim()
    if (!url || files.some(item => item.url === url && item.type === type)) return
    files.push({ url, type })
  }

  private normalizeModel(rawModel?: string | null): string {
    const model = String(rawModel || '').trim()
    return model || 'seedance_2_fast'
  }

  private isRsd2(model: string): boolean {
    return model.trim().toLowerCase() === 'r_sd2'
  }

  private normalizeDuration(duration?: number | null, model = ''): number {
    const min = this.isRsd2(model) ? 10 : 4
    const fallback = this.isRsd2(model) ? 10 : 5
    const parsed = Math.round(Number(duration || fallback))
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(15, Math.max(min, parsed))
  }

  private normalizeResolution(resolution?: string | null, model = ''): string {
    const value = String(resolution || '720p').trim()
    const allowed = this.isRsd2(model) ? ['480p', '720p'] : ['480p', '720p', '1080p']
    return allowed.includes(value) ? value : '720p'
  }

  private readBooleanSetting(settings: AIConfig['settings'], ...keys: string[]) {
    if (!settings || typeof settings !== 'object') return undefined
    for (const key of keys) {
      const value = (settings as Record<string, unknown>)[key]
      if (typeof value === 'boolean') return value
    }
    return undefined
  }

  private readPositiveIntegerSetting(settings: AIConfig['settings'], ...keys: string[]) {
    if (!settings || typeof settings !== 'object') return undefined
    for (const key of keys) {
      const parsed = Number((settings as Record<string, unknown>)[key])
      if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed)
    }
    return undefined
  }

  private extractError(result: any) {
    return String(
      result?.error?.message
      || result?.error
      || result?.message
      || result?.msg
      || result?.data?.error
      || 'Cool video generation failed',
    )
  }
}
