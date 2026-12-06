import type { ImageProviderAdapter, TTSProviderAdapter, VideoProviderAdapter } from '../types'

export type ServiceType = 'text' | 'image' | 'video' | 'audio'
export type AuthStyle = 'bearer' | 'token' | 'gemini-key'

export interface ProbeRequest {
  method: string
  url: string
  headers: Record<string, string>
  body?: unknown
}

export interface ProbeParams {
  serviceType: ServiceType | string
  baseUrl: string
  model?: string
  apiKey?: string
}

export interface ModelDiscoveryQuery {
  queryUrl: string
  method: string
  headers: Record<string, string>
  protocol: string
  serviceType: string
}

export interface ModelDiscoveryParams {
  serviceType: ServiceType | string
  baseUrl: string
  apiKey?: string
}

export interface ProviderProfile {
  protocol: string
  displayName: string
  endpointPrefix: string
  authStyle: AuthStyle
  modelDiscoveryServiceTypes: ServiceType[]
  baseUrlHints: Partial<Record<ServiceType, string>>
  supportsTextRuntime?: boolean
  runtimeBehavior?: {
    videoCompletion?: 'poll' | 'webhook'
    imageCompletionPayload?: 'url' | 'base64'
  }
  videoDefaults?: {
    referenceMode?: 'all_in_one'
  }
  fallbackModels?: Partial<Record<ServiceType, string[]>>
  adapters?: {
    image?: ImageProviderAdapter
    video?: VideoProviderAdapter
    tts?: TTSProviderAdapter
  }
  buildProbe: (params: ProbeParams) => ProbeRequest
  buildModelQuery?: (params: ModelDiscoveryParams) => ModelDiscoveryQuery
  normalizeModelList?: (payload: unknown, serviceType: string) => string[]
  expectedSafeProbeFailure?: (serviceType: string, responseText: string) => boolean
}
