import { aliProfile } from './ali'
import { chatfireProfile } from './chatfire'
import { coolProfile } from './cool'
import { deepwlSeedanceProfile } from './deepwl-seedance'
import { geminiProfile } from './gemini'
import { minimaxProfile } from './minimax'
import { openaiProfile } from './openai'
import { openrouterProfile } from './openrouter'
import { viduProfile } from './vidu'
import { volcengineProfile } from './volcengine'
import type { ProviderProfile } from './types'

const PROVIDER_PROFILES: ProviderProfile[] = [
  aliProfile,
  chatfireProfile,
  coolProfile,
  deepwlSeedanceProfile,
  geminiProfile,
  minimaxProfile,
  openaiProfile,
  openrouterProfile,
  viduProfile,
  volcengineProfile,
]

export function normalizeProviderProtocol(value: unknown) {
  return String(value || '').trim().toLowerCase()
}

export function listProviderProfiles() {
  return PROVIDER_PROFILES
}

export function getProviderProfile(protocol: unknown) {
  const normalized = normalizeProviderProtocol(protocol)
  return PROVIDER_PROFILES.find(item => item.protocol === normalized) || null
}

export type { ProviderProfile } from './types'
