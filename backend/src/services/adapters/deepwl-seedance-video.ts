/**
 * DeepWL Seedance 2.0 video adapter.
 * Docs:
 * - POST /v1/video/generations submits an async task.
 * - GET /v1/video/generations/{task_id} polls the result.
 */
import type {
  AIConfig,
  ProviderRequest,
  VideoGenerationRecord,
  VideoGenResponse,
  VideoPollResponse,
  VideoProviderAdapter,
} from './types'
import { joinProviderUrl } from './url'
import { buildModelPromptText, parseReferenceUrls } from './video-prompt-payload'

type DeepWLMediaRole = 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video' | 'reference_audio'

export class DeepWLSeedanceVideoAdapter implements VideoProviderAdapter {
  provider = 'deepwl-seedance'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const content: any[] = [{ type: 'text', text: buildModelPromptText(record) }]
    this.collectReferences(content, record)

    const body: Record<string, unknown> = {
      model: this.normalizeModel(record.model || config.model),
      content,
      metadata: this.buildMetadata(config, record),
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/video/generations'),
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

    throw new Error('DeepWL Seedance 没有返回 task_id，平台可能没有创建视频任务；请检查 API Key、模型名和后台任务记录。')
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/v1', `/video/generations/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  parsePollResponse(result: any): VideoPollResponse {
    const status = String(result?.data?.status || result?.status || result?.data?.data?.status || '').trim().toLowerCase()

    if (['success', 'succeeded', 'completed', 'complete'].includes(status)) {
      const videoUrl = this.extractVideoUrl(result)
      if (!videoUrl) return { status: 'failed', error: 'DeepWL Seedance task succeeded but did not return a video URL' }
      return { status: 'completed', videoUrl }
    }

    if (['failure', 'failed', 'error', 'cancelled', 'canceled'].includes(status)) {
      return { status: 'failed', error: this.extractError(result) }
    }

    if (['submitted', 'queued', 'pending'].includes(status)) return { status: 'pending' }
    return { status: 'processing' }
  }

  extractVideoUrl(result: any): string | null {
    const value = result?.data?.data?.content?.video_url
      || result?.data?.content?.video_url
      || result?.data?.video_url
      || result?.content?.video_url
      || result?.video_url
      || result?.videoUrl
      || result?.url

    return typeof value === 'string' && value.trim() ? value.trim() : null
  }

  private collectReferences(content: any[], record: VideoGenerationRecord) {
    if (record.referenceMode === 'single' && record.imageUrl) {
      this.addImage(content, record.imageUrl, 'reference_image')
    } else if (record.referenceMode === 'first_last') {
      if (record.firstFrameUrl) this.addImage(content, record.firstFrameUrl, 'first_frame')
      if (record.lastFrameUrl) this.addImage(content, record.lastFrameUrl, 'last_frame')
    } else if (record.referenceMode === 'multiple' || record.referenceMode === 'all_in_one') {
      for (const url of parseReferenceUrls(record.referenceImageUrls)) this.addImage(content, url, 'reference_image')
      for (const url of parseReferenceUrls(record.referenceVideoUrls)) this.addVideo(content, url, 'reference_video')
      for (const url of parseReferenceUrls(record.referenceAudioUrls)) this.addAudio(content, url, 'reference_audio')
    }
  }

  private addImage(content: any[], url: string, role: DeepWLMediaRole) {
    this.addMedia(content, { type: 'image_url', image_url: { url }, role })
  }

  private addVideo(content: any[], url: string, role: DeepWLMediaRole) {
    this.addMedia(content, { type: 'video_url', video_url: { url }, role })
  }

  private addAudio(content: any[], url: string, role: DeepWLMediaRole) {
    this.addMedia(content, { type: 'audio_url', audio_url: { url }, role })
  }

  private addMedia(content: any[], item: any) {
    const url = String(item.image_url?.url || item.video_url?.url || item.audio_url?.url || '').trim()
    if (!url) return
    const alreadyExists = content.some(row => (
      row?.role === item.role
      && String(row?.image_url?.url || row?.video_url?.url || row?.audio_url?.url || '').trim() === url
    ))
    if (!alreadyExists) content.push(item)
  }

  private buildMetadata(config: AIConfig, record: VideoGenerationRecord) {
    const settings = config.settings || {}
    const metadata: Record<string, unknown> = {
      duration: this.normalizeDuration(record.duration),
      resolution: this.normalizeResolution(record.resolution),
      ratio: this.normalizeRatio(record.aspectRatio),
      watermark: this.readBooleanSetting(settings, false, 'watermark'),
      generate_audio: this.readBooleanSetting(
        settings,
        true,
        'generate_audio',
        'generateAudio',
      ),
    }

    this.copyOptionalBoolean(metadata, settings, 'camera_fixed', 'camera_fixed', 'cameraFixed')
    this.copyOptionalBoolean(metadata, settings, 'return_last_frame', 'return_last_frame', 'returnLastFrame')
    this.copyOptionalBoolean(metadata, settings, 'draft', 'draft')
    this.copyOptionalNumber(metadata, settings, 'seed', 'seed')
    this.copyOptionalNumber(metadata, settings, 'frames', 'frames')
    this.copyOptionalNumber(metadata, settings, 'execution_expires_after', 'execution_expires_after', 'executionExpiresAfter')
    this.copyOptionalString(metadata, settings, 'service_tier', 'service_tier', 'serviceTier')
    this.copyOptionalString(metadata, settings, 'callback_url', 'callback_url', 'callbackUrl')

    return metadata
  }

  private normalizeModel(rawModel?: string | null): string {
    const model = String(rawModel || '').trim()
    return model || 'doubao-seedance-2-0-260128'
  }

  private normalizeDuration(duration?: number | null): number {
    const parsed = Math.round(Number(duration || 5))
    if (!Number.isFinite(parsed)) return 5
    return Math.min(15, Math.max(4, parsed))
  }

  private normalizeResolution(resolution?: string | null): string {
    const value = String(resolution || '720p').trim()
    return ['480p', '720p', '1080p'].includes(value) ? value : '720p'
  }

  private normalizeRatio(aspectRatio?: string | null): string {
    const value = String(aspectRatio || '9:16').trim()
    return ['16:9', '9:16', '1:1', '4:3', 'adaptive'].includes(value) ? value : '9:16'
  }

  private readBooleanSetting(settings: Record<string, unknown>, fallback: boolean, ...keys: string[]) {
    for (const key of keys) {
      const value = settings[key]
      if (typeof value === 'boolean') return value
    }
    return fallback
  }

  private copyOptionalBoolean(target: Record<string, unknown>, settings: Record<string, unknown>, targetKey: string, ...sourceKeys: string[]) {
    for (const key of sourceKeys) {
      const value = settings[key]
      if (typeof value === 'boolean') {
        target[targetKey] = value
        return
      }
    }
  }

  private copyOptionalNumber(target: Record<string, unknown>, settings: Record<string, unknown>, targetKey: string, ...sourceKeys: string[]) {
    for (const key of sourceKeys) {
      const value = Number(settings[key])
      if (Number.isFinite(value)) {
        target[targetKey] = Math.round(value)
        return
      }
    }
  }

  private copyOptionalString(target: Record<string, unknown>, settings: Record<string, unknown>, targetKey: string, ...sourceKeys: string[]) {
    for (const key of sourceKeys) {
      const value = String(settings[key] || '').trim()
      if (value) {
        target[targetKey] = value
        return
      }
    }
  }

  private extractError(result: any) {
    return String(
      result?.data?.fail_reason
      || result?.fail_reason
      || result?.error?.message
      || result?.error
      || result?.message
      || result?.msg
      || 'DeepWL Seedance video generation failed',
    )
  }
}
