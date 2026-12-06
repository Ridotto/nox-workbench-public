import { OpenAIImageAdapter } from '../openai-image'
import { buildOpenAIModelProbe, buildOpenAIModelQuery, normalizeOpenAIModelList } from './helpers'
import type { ProviderProfile } from './types'

export const chatfireProfile: ProviderProfile = {
  protocol: 'chatfire',
  displayName: 'ChatFire / OpenAI 兼容',
  endpointPrefix: '/v1',
  authStyle: 'bearer',
  modelDiscoveryServiceTypes: ['text', 'image', 'video'],
  baseUrlHints: {},
  supportsTextRuntime: true,
  adapters: {
    image: new OpenAIImageAdapter(),
  },
  buildProbe: (params) => buildOpenAIModelProbe(params, '/v1'),
  buildModelQuery: buildOpenAIModelQuery('chatfire', '/v1'),
  normalizeModelList: normalizeOpenAIModelList,
}
