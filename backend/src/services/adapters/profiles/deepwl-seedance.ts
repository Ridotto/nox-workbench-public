import { DeepWLSeedanceVideoAdapter } from '../deepwl-seedance-video'
import { joinProviderUrl } from '../url'
import { bearerHeaders } from './helpers'
import type { ProviderProfile } from './types'

const DEEPWL_SEEDANCE_MODELS = [
  'doubao-seedance-2-0-260128',
  'doubao-seedance-2-0-fast-260128',
]

export const deepwlSeedanceProfile: ProviderProfile = {
  protocol: 'deepwl-seedance',
  displayName: 'DeepWL / 多元探索 Seedance',
  endpointPrefix: '/v1',
  authStyle: 'bearer',
  modelDiscoveryServiceTypes: [],
  baseUrlHints: {
    video: 'DeepWL / 多元探索 Base URL 通常填：https://zx1.deepwl.net；模型手动填 doubao-seedance-2-0-260128 或 doubao-seedance-2-0-fast-260128。',
  },
  adapters: {
    video: new DeepWLSeedanceVideoAdapter(),
  },
  runtimeBehavior: {
    videoCompletion: 'poll',
  },
  videoDefaults: {
    referenceMode: 'all_in_one',
  },
  fallbackModels: {
    video: DEEPWL_SEEDANCE_MODELS,
  },
  buildProbe: ({ baseUrl, apiKey }) => ({
    method: 'GET',
    url: joinProviderUrl(baseUrl, '/v1', '/video/generations/__huobao_probe__'),
    headers: bearerHeaders(apiKey),
    body: undefined,
  }),
}
