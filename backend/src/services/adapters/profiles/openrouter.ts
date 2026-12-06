import { buildOpenAIModelProbe, buildOpenAIModelQuery, normalizeOpenAIModelList } from './helpers'
import type { ProviderProfile } from './types'

export const openrouterProfile: ProviderProfile = {
  protocol: 'openrouter',
  displayName: 'OpenRouter',
  endpointPrefix: '/v1',
  authStyle: 'bearer',
  modelDiscoveryServiceTypes: ['text', 'image', 'video'],
  baseUrlHints: {},
  supportsTextRuntime: true,
  buildProbe: (params) => buildOpenAIModelProbe(params, '/v1'),
  buildModelQuery: buildOpenAIModelQuery('openrouter', '/v1'),
  normalizeModelList: normalizeOpenAIModelList,
}
