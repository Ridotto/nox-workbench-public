import { GeminiImageAdapter } from '../gemini-image'
import { joinProviderUrl } from '../url'
import { geminiHeaders } from './helpers'
import type { ModelDiscoveryQuery, ProviderProfile } from './types'

export const geminiProfile: ProviderProfile = {
  protocol: 'gemini',
  displayName: 'Gemini',
  endpointPrefix: '/v1beta',
  authStyle: 'gemini-key',
  modelDiscoveryServiceTypes: ['text', 'image', 'video'],
  baseUrlHints: {},
  adapters: {
    image: new GeminiImageAdapter(),
  },
  runtimeBehavior: {
    imageCompletionPayload: 'base64',
  },
  buildProbe: ({ baseUrl, model, apiKey }) => {
    const url = new URL(joinProviderUrl(baseUrl, '/v1beta', `/models/${model || 'gemini-2.5-flash'}:generateContent`))
    if (apiKey) url.searchParams.set('key', apiKey)
    return { method: 'POST', url: url.toString(), headers: geminiHeaders(apiKey, true), body: {} }
  },
  buildModelQuery: ({ baseUrl, apiKey, serviceType }): ModelDiscoveryQuery => {
    const url = new URL(joinProviderUrl(baseUrl, '/v1beta', '/models'))
    if (apiKey) url.searchParams.set('key', apiKey)
    return {
      queryUrl: url.toString(),
      method: 'GET',
      headers: {},
      protocol: 'gemini',
      serviceType: String(serviceType || '').trim().toLowerCase(),
    }
  },
  normalizeModelList: (payload) => {
    const rows: any[] = Array.isArray((payload as any)?.models) ? (payload as any).models : []
    return rows
      .map((item: any) => String(item?.name || '').trim())
      .filter(Boolean)
      .map((name: string) => name.replace(/^models\//, ''))
  },
}
