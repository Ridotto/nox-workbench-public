import { MiniMaxImageAdapter } from '../minimax-image'
import { MiniMaxTTSAdapter } from '../minimax-tts'
import { MiniMaxVideoAdapter } from '../minimax-video'
import { joinProviderUrl } from '../url'
import { bearerHeaders } from './helpers'
import type { ProviderProfile } from './types'

export const minimaxProfile: ProviderProfile = {
  protocol: 'minimax',
  displayName: 'MiniMax',
  endpointPrefix: '/v1',
  authStyle: 'bearer',
  modelDiscoveryServiceTypes: [],
  baseUrlHints: {},
  supportsTextRuntime: true,
  adapters: {
    image: new MiniMaxImageAdapter(),
    video: new MiniMaxVideoAdapter(),
    tts: new MiniMaxTTSAdapter(),
  },
  buildProbe: ({ serviceType, baseUrl, apiKey }) => {
    const path = serviceType === 'audio'
      ? '/t2a_v2'
      : serviceType === 'video'
        ? '/video_generation'
        : '/image_generation'
    return {
      method: 'POST',
      url: joinProviderUrl(baseUrl, '/v1', path),
      headers: bearerHeaders(apiKey, true),
      body: {},
    }
  },
}
