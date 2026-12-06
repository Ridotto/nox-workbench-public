import { CoolVideoAdapter } from '../cool-video'
import { joinProviderUrl } from '../url'
import { bearerHeaders } from './helpers'
import type { ModelDiscoveryQuery, ProviderProfile } from './types'

const COOL_SEEDANCE_VIDEO_MODELS = [
  'seedance_2_fast',
  'seedance_2',
  'r_sd2',
  'seedance_1_5_pro_audio',
  'seedance_1_5_pro_silent',
]

function collectModelRows(value: unknown, rows: any[] = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectModelRows(item, rows)
    return rows
  }
  if (!value || typeof value !== 'object') return rows

  const row = value as Record<string, unknown>
  if (row.key || row.id || row.model || row.name) rows.push(row)
  for (const child of Object.values(row)) {
    if (Array.isArray(child)) collectModelRows(child, rows)
  }
  return rows
}

function modelName(row: any) {
  return String(row?.key || row?.id || row?.model || row?.name || '').trim()
}

function rowMediaType(row: any) {
  return String(row?.media_type || row?.mediaType || row?.service_type || row?.type || row?.category || '').trim().toLowerCase()
}

function isCoolVideoModel(row: any) {
  const id = modelName(row)
  if (!id) return false
  if (rowMediaType(row).includes('image')) return false
  return COOL_SEEDANCE_VIDEO_MODELS.includes(id) || /seedance/i.test(id)
}

export function normalizeCoolModelList(payload: unknown, serviceType: string) {
  if (serviceType !== 'video') return []
  return collectModelRows(payload)
    .filter(isCoolVideoModel)
    .map(modelName)
    .filter(Boolean)
}

export const coolProfile: ProviderProfile = {
  protocol: 'cool',
  displayName: 'Cool API 网关',
  endpointPrefix: '/v1/cool',
  authStyle: 'bearer',
  modelDiscoveryServiceTypes: ['video'],
  baseUrlHints: {
    video: 'Cool API Base URL 通常填：https://api.mjapi.cc.cd；不要把 /v1/cool 写进模型名。',
  },
  adapters: {
    video: new CoolVideoAdapter(),
  },
  runtimeBehavior: {
    videoCompletion: 'poll',
  },
  fallbackModels: {
    video: COOL_SEEDANCE_VIDEO_MODELS,
  },
  buildProbe: ({ baseUrl, apiKey }) => ({
    method: 'GET',
    url: joinProviderUrl(baseUrl, '/v1/cool', '/models'),
    headers: bearerHeaders(apiKey),
    body: undefined,
  }),
  buildModelQuery: ({ baseUrl, apiKey, serviceType }): ModelDiscoveryQuery => ({
    queryUrl: joinProviderUrl(baseUrl, '/v1/cool', '/models'),
    method: 'GET',
    headers: bearerHeaders(apiKey),
    protocol: 'cool',
    serviceType: String(serviceType || '').trim().toLowerCase(),
  }),
  normalizeModelList: normalizeCoolModelList,
}
