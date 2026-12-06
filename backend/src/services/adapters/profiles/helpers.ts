import { joinProviderUrl } from '../url'
import type { ModelDiscoveryParams, ModelDiscoveryQuery, ProbeParams, ProbeRequest } from './types'

export function bearerHeaders(apiKey?: string, withJson = false) {
  const headers: Record<string, string> = {}
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (withJson) headers['Content-Type'] = 'application/json'
  return headers
}

export function geminiHeaders(apiKey?: string, withJson = false) {
  const headers: Record<string, string> = {}
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`
    headers['x-goog-api-key'] = apiKey
  }
  if (withJson) headers['Content-Type'] = 'application/json'
  return headers
}

export function tokenHeaders(apiKey?: string, withJson = false) {
  const headers: Record<string, string> = {}
  if (apiKey) headers.Authorization = `Token ${apiKey}`
  if (withJson) headers['Content-Type'] = 'application/json'
  return headers
}

export function buildOpenAIModelQuery(protocol: string, endpointPrefix = '/v1') {
  return (params: ModelDiscoveryParams): ModelDiscoveryQuery => ({
    queryUrl: joinProviderUrl(params.baseUrl, endpointPrefix, '/models'),
    method: 'GET',
    headers: bearerHeaders(params.apiKey),
    protocol,
    serviceType: String(params.serviceType || '').trim().toLowerCase(),
  })
}

export function buildOpenAIModelProbe(params: ProbeParams, endpointPrefix = '/v1'): ProbeRequest {
  return {
    method: 'GET',
    url: joinProviderUrl(params.baseUrl, endpointPrefix, '/models'),
    headers: bearerHeaders(params.apiKey),
    body: undefined,
  }
}

export function normalizeOpenAIModelList(payload: unknown) {
  const data = payload as any
  const dataRows: any[] = Array.isArray(data?.data) ? data.data : []
  if (dataRows.length) {
    return dataRows.map((item: any) => String(item?.id || item?.name || '').trim()).filter(Boolean)
  }
  const modelRows: any[] = Array.isArray(data?.models) ? data.models : []
  if (modelRows.length) {
    return modelRows.map((item: any) => String(item?.id || item?.name || '').trim()).filter(Boolean)
  }
  const itemRows: any[] = Array.isArray(data?.items) ? data.items : []
  if (itemRows.length) {
    return itemRows.map((item: any) => String(item?.id || item?.name || item?.model || '').trim()).filter(Boolean)
  }
  return []
}

export function parseProbeErrorCode(text: string) {
  try {
    const parsed = JSON.parse(text)
    return String(parsed?.error?.code || parsed?.code || '')
  } catch {
    return ''
  }
}
