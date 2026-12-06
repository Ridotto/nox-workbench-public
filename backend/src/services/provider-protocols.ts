import { getProviderProfile, listProviderProfiles, normalizeProviderProtocol } from './adapters/profiles'
import type { ProviderProfile } from './adapters/profiles'

export function normalizeProtocol(value: unknown) {
  return normalizeProviderProtocol(value)
}

export interface ProviderProtocolMeta {
  protocol: string
  displayName: string
  endpointPrefix: string
  authStyle: 'bearer' | 'token' | 'gemini-key'
  modelDiscoveryServiceTypes: string[]
  runtimeServiceTypes: string[]
  baseUrlHints: Record<string, string>
  supportsTextRuntime?: boolean
  runtimeBehavior?: ProviderProfile['runtimeBehavior']
  videoDefaults?: ProviderProfile['videoDefaults']
  fallbackModels?: ProviderProfile['fallbackModels']
}

function getRuntimeServiceTypes(profile: ProviderProfile) {
  const serviceTypes: string[] = []
  if (profile.supportsTextRuntime) serviceTypes.push('text')
  if (profile.adapters?.image) serviceTypes.push('image')
  if (profile.adapters?.video) serviceTypes.push('video')
  if (profile.adapters?.tts) serviceTypes.push('audio')
  return serviceTypes
}

export function getProviderProtocolMeta(protocol: unknown): ProviderProtocolMeta | null {
  const profile = getProviderProfile(protocol)
  if (!profile) return null
  const runtimeServiceTypes = getRuntimeServiceTypes(profile)
  return {
    protocol: profile.protocol,
    displayName: profile.displayName,
    endpointPrefix: profile.endpointPrefix,
    authStyle: profile.authStyle,
    modelDiscoveryServiceTypes: [...profile.modelDiscoveryServiceTypes],
    runtimeServiceTypes,
    baseUrlHints: { ...profile.baseUrlHints } as Record<string, string>,
    supportsTextRuntime: profile.supportsTextRuntime,
    runtimeBehavior: profile.runtimeBehavior ? { ...profile.runtimeBehavior } : undefined,
    videoDefaults: profile.videoDefaults ? { ...profile.videoDefaults } : undefined,
    fallbackModels: profile.fallbackModels ? { ...profile.fallbackModels } : undefined,
  }
}

export function listTextRuntimeProtocols() {
  return listProviderProfiles()
    .filter(item => item.supportsTextRuntime)
    .map(item => ({
      protocol: item.protocol,
      endpoint_prefix: item.endpointPrefix,
    }))
}

export function listProviderProtocols() {
  return listProviderProfiles().map(item => ({
    protocol: item.protocol,
    display_name: item.displayName,
    endpoint_prefix: item.endpointPrefix,
    auth_style: item.authStyle,
    model_discovery_service_types: [...item.modelDiscoveryServiceTypes],
    runtime_service_types: getRuntimeServiceTypes(item),
    base_url_hints: { ...item.baseUrlHints },
    runtime_behavior: item.runtimeBehavior ? { ...item.runtimeBehavior } : undefined,
    video_defaults: item.videoDefaults ? { ...item.videoDefaults } : undefined,
    fallback_models: item.fallbackModels ? { ...item.fallbackModels } : undefined,
  }))
}

export function supportsRuntimeService(serviceType: unknown, protocol: unknown) {
  const normalizedServiceType = String(serviceType || '').trim().toLowerCase()
  if (!normalizedServiceType) return false
  const profile = getProviderProfile(protocol)
  if (!profile) return false
  return getRuntimeServiceTypes(profile).includes(normalizedServiceType)
}

export function parseProtocolSettings(raw: unknown): Record<string, unknown> {
  if (!raw) return {}
  if (typeof raw === 'object' && !Array.isArray(raw)) return { ...raw as Record<string, unknown> }
  if (typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function resolveProtocol(input: {
  provider?: unknown
  protocol?: unknown
  settings?: unknown
}) {
  const settings = parseProtocolSettings(input.settings)
  return normalizeProtocol(settings.protocol || input.protocol || input.provider)
}
