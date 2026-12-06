import {
  generationFailureMessage,
  isGenerationCompleted,
  isGenerationFailed,
} from './generationStatus'

type VideoGenerationRow = Record<string, any> | null | undefined

export interface VideoGenerationPollCheckOptions {
  generationId: number
  loadGeneration: (generationId: number) => Promise<VideoGenerationRow>
  refreshHistory: () => Promise<void>
  isPollingActive?: () => boolean
  onCompleted?: (generation: VideoGenerationRow) => void | Promise<void>
  onFailed?: (message: string, generation: VideoGenerationRow) => void | Promise<void>
  failureFallback?: string
}

export function createVideoGenerationPollCheck(options: VideoGenerationPollCheckOptions) {
  const generationId = Number(options.generationId || 0)
  return async function checkVideoGeneration() {
    if (!generationId) return true
    try {
      const generation = await options.loadGeneration(generationId)
      await options.refreshHistory()
      if (options.isPollingActive && !options.isPollingActive()) return true
      if (isGenerationCompleted(generation?.status)) {
        await options.onCompleted?.(generation)
        return true
      }
      if (isGenerationFailed(generation?.status)) {
        const message = generationFailureMessage(generation, options.failureFallback || '视频生成失败')
        await options.onFailed?.(message, generation)
        return true
      }
    } catch {
      // Keep polling through transient refresh or network errors.
    }
    return false
  }
}
