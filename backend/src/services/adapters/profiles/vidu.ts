import { ViduVideoAdapter } from '../vidu-video'
import { joinProviderUrl } from '../url'
import { tokenHeaders } from './helpers'
import type { ProviderProfile } from './types'

export const viduProfile: ProviderProfile = {
  protocol: 'vidu',
  displayName: 'Vidu',
  endpointPrefix: '/ent/v2',
  authStyle: 'token',
  modelDiscoveryServiceTypes: [],
  baseUrlHints: {},
  adapters: {
    video: new ViduVideoAdapter(),
  },
  runtimeBehavior: {
    videoCompletion: 'webhook',
  },
  buildProbe: ({ baseUrl, apiKey }) => ({
    method: 'POST',
    url: joinProviderUrl(baseUrl, '', '/ent/v2/img2video'),
    headers: tokenHeaders(apiKey, true),
    body: {},
  }),
}
