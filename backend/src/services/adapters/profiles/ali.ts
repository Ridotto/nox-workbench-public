import { AliImageAdapter } from '../ali-image'
import { AliVideoAdapter } from '../ali-video'
import { joinProviderUrl } from '../url'
import { bearerHeaders } from './helpers'
import type { ProviderProfile } from './types'

export const aliProfile: ProviderProfile = {
  protocol: 'ali',
  displayName: '阿里云百炼',
  endpointPrefix: '/api/v1',
  authStyle: 'bearer',
  modelDiscoveryServiceTypes: [],
  baseUrlHints: {},
  adapters: {
    image: new AliImageAdapter(),
    video: new AliVideoAdapter(),
  },
  buildProbe: ({ serviceType, baseUrl, apiKey }) => ({
    method: 'POST',
    url: joinProviderUrl(baseUrl, '/api/v1', serviceType === 'video'
      ? '/services/aigc/video-generation/video-synthesis'
      : '/services/aigc/image-generation/generation'),
    headers: bearerHeaders(apiKey, true),
    body: {},
  }),
}
