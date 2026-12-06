import { randomUUID } from 'node:crypto'

export const RETAINED_AUDIO_RESULT_MESSAGE = '声音生成结果已晚于当前最新生成意图，已保留文件但未启用'

type AudioIntentScope = 'character_voice_sample' | 'storyboard_tts'

const activeAudioGenerationIntents = new Map<string, string>()

function intentKey(scope: AudioIntentScope, targetId: number) {
  return `${scope}:${targetId}`
}

export function beginAudioGenerationIntent(scope: AudioIntentScope, targetId: number) {
  const token = randomUUID()
  activeAudioGenerationIntents.set(intentKey(scope, targetId), token)
  return token
}

export function isCurrentAudioGenerationIntent(scope: AudioIntentScope, targetId: number, token: string) {
  return activeAudioGenerationIntents.get(intentKey(scope, targetId)) === token
}

export function finishAudioGenerationIntent(scope: AudioIntentScope, targetId: number, token: string) {
  const key = intentKey(scope, targetId)
  if (activeAudioGenerationIntents.get(key) === token) {
    activeAudioGenerationIntents.delete(key)
  }
}
