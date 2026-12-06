import { VolcEngineImageAdapter } from '../volcengine-image'
import { VolcEngineVideoAdapter } from '../volcengine-video'
import { joinProviderUrl } from '../url'
import { bearerHeaders, parseProbeErrorCode } from './helpers'
import type { ModelDiscoveryQuery, ProviderProfile } from './types'

const VOLCENGINE_MEDIA_MODEL_PATTERNS = [
  /seedream/i,
  /seedance/i,
  /embedding/i,
  /seed3d/i,
  /hyper3d/i,
  /hitem3d/i,
  /audio/i,
  /speech/i,
  /voice/i,
  /tts/i,
  /music/i,
]
const VOLCENGINE_SEEDANCE_MODELS = [
  'doubao-seedance-2-0-260128',
  'doubao-seedance-2-0-fast-260128',
  'doubao-seedance-1-5-pro-251215',
  'doubao-seedance-1-0-pro-250528',
  'doubao-seedance-1-0-pro-fast-251015',
]

function isVolcengineAvailable(row: any) {
  const status = String(row?.status || '').trim().toLowerCase()
  return !status || ['available', 'online', 'active', 'running'].includes(status)
}

export function normalizeVolcengineModelList(payload: unknown, serviceType: string) {
  const rows: any[] = Array.isArray((payload as any)?.data) ? (payload as any).data : []
  const filtered = rows.filter(isVolcengineAvailable).filter((item: any) => {
    const id = String(item?.id || item?.name || '').trim()
    if (!id) return false
    if (serviceType === 'image') return /seedream/i.test(id)
    if (serviceType === 'video') return /seedance/i.test(id)
    if (serviceType === 'text') {
      return !VOLCENGINE_MEDIA_MODEL_PATTERNS.some(pattern => pattern.test(id))
    }
    return true
  })

  return filtered
    .sort((a: any, b: any) => Number(b?.created || 0) - Number(a?.created || 0))
    .map((item: any) => String(item?.id || item?.name || '').trim())
    .filter(Boolean)
}

export const volcengineProfile: ProviderProfile = {
  protocol: 'volcengine',
  displayName: '火山方舟 / 即梦',
  endpointPrefix: '/api/v3',
  authStyle: 'bearer',
  modelDiscoveryServiceTypes: ['text', 'image', 'video'],
  baseUrlHints: {
    text: '火山方舟文本模型官方 Base URL 通常填：https://ark.cn-beijing.volces.com',
    image: 'Seedream / 即梦生图官方 Base URL 通常填：https://ark.cn-beijing.volces.com',
    video: 'Seedance 官方 Base URL 通常填：https://ark.cn-beijing.volces.com',
  },
  supportsTextRuntime: true,
  adapters: {
    image: new VolcEngineImageAdapter(),
    video: new VolcEngineVideoAdapter(),
  },
  videoDefaults: {
    referenceMode: 'all_in_one',
  },
  fallbackModels: {
    video: VOLCENGINE_SEEDANCE_MODELS,
  },
  buildProbe: ({ serviceType, baseUrl, model, apiKey }) => {
    const path = serviceType === 'video'
      ? '/contents/generations/tasks'
      : '/images/generations'
    return {
      method: 'POST',
      url: joinProviderUrl(baseUrl, '/api/v3', path),
      headers: bearerHeaders(apiKey, true),
      body: serviceType === 'video'
        // Do not include content here: this validates endpoint/auth/model shape
        // without creating a paid Seedance generation task.
        ? { model: model || 'doubao-seedance-2-0-260128' }
        : {},
    }
  },
  buildModelQuery: ({ baseUrl, apiKey, serviceType }): ModelDiscoveryQuery => ({
    queryUrl: joinProviderUrl(baseUrl, '/api/v3', '/models'),
    method: 'GET',
    headers: bearerHeaders(apiKey),
    protocol: 'volcengine',
    serviceType: String(serviceType || '').trim().toLowerCase(),
  }),
  normalizeModelList: normalizeVolcengineModelList,
  expectedSafeProbeFailure: (serviceType, responseText) => {
    return serviceType === 'video' && parseProbeErrorCode(responseText) === 'MissingParameter'
  },
}
