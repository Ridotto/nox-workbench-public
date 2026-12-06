/**
 * 角色音色分配 Agent 工具
 */
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { db, schema } from '../../db/index.js'
import { and, eq, inArray } from 'drizzle-orm'
import { logTaskProgress, logTaskSuccess } from '../../utils/task-logger.js'
import {
  canonicalizeStoryboardBindings,
  episodeAllowsCanonicalAssetId,
  listCanonicalDramaAssets,
  listCanonicalEpisodeAssets,
} from '../../services/asset-library-read-bridge.js'
import { invalidateCurrentDubbingForDramaCharacters } from '../../services/dubbing-invalidation.js'
import { getActiveEpisode } from '../../services/production-guards.js'
import { setCanonicalCharacterVoice } from '../../services/canonical-asset-service.js'

export function createVoiceTools(episodeId: number, dramaId: number) {
  function getActiveScopedEpisode() {
    const episode = getActiveEpisode(episodeId)
    return episode && episode.dramaId === dramaId ? episode : null
  }

  function listAssignableCharacters() {
    const episodeCharacters = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
    return episodeCharacters.length
      ? episodeCharacters
      : listCanonicalDramaAssets({ dramaId, kind: 'character' })
  }

  function resolveCanonicalCharacterId(characterId: number) {
    const inputId = Number(characterId || 0)
    if (!inputId) throw new Error('character_id 不能为空')
    const hasEpisodeCharacters = listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).length > 0
    if (hasEpisodeCharacters && !episodeAllowsCanonicalAssetId({ episodeId, kind: 'character', assetId: inputId })) {
      throw new Error(`character_id ${inputId} 不属于当前集`)
    }
    return canonicalizeStoryboardBindings({ dramaId, characterIds: [inputId] }).characterIds[0] || inputId
  }

  function linkedCharacterIdsForCanonicalCharacter(characterId: number) {
    const linkRows = db.select().from(schema.assetLegacyLinks)
      .where(and(
        eq(schema.assetLegacyLinks.legacyKind, 'character'),
        eq(schema.assetLegacyLinks.legacyId, characterId),
      ))
      .all()
    const identityIds = [...new Set(linkRows.map(link => link.assetIdentityId))]
    if (!identityIds.length) return [characterId]

    const linkedRows = db.select().from(schema.assetLegacyLinks)
      .where(and(
        eq(schema.assetLegacyLinks.legacyKind, 'character'),
        inArray(schema.assetLegacyLinks.assetIdentityId, identityIds),
      ))
      .all()
    const linkedIds = [...new Set(linkedRows.map(link => link.legacyId))]
    return linkedIds.length ? linkedIds : [characterId]
  }

  function getProjectLanguage() {
    if (!getActiveScopedEpisode()) return 'zh'
    const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
    return drama?.language === 'en' ? 'en' : 'zh'
  }

  function getEpisodeAudioProvider() {
    const episode = getActiveScopedEpisode()
    if (!episode?.audioConfigId) return null
    const [config] = db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, episode.audioConfigId)).all()
    return config?.provider || null
  }

  const getCharacters = createTool({
    id: 'get_characters',
    description: 'Get all characters for the current drama with their current voice assignments.',
    inputSchema: z.object({}),
    execute: async () => {
      if (!getActiveScopedEpisode()) return { error: 'Episode not found' }
      const chars = listAssignableCharacters().filter(c => !c.deletedAt)
      const payload = {
        characters: chars.map(c => ({
          id: c.id,
          name: c.name,
          role: c.role,
          personality: c.personality,
          description: c.description,
          current_voice: c.voiceStyle || '未分配',
        })),
      }
      logTaskSuccess('VoiceTool', 'get-characters', { episodeId, dramaId, count: payload.characters.length })
      return payload
    },
  })

  const listVoices = createTool({
    id: 'list_voices',
    description: 'List all available voice options for TTS.',
    inputSchema: z.object({}),
    execute: async () => {
      if (!getActiveScopedEpisode()) return { error: 'Episode not found' }
      const provider = getEpisodeAudioProvider()
      if (!provider) {
        return {
          error: '当前集未选择音频配置，不能自动使用默认音频服务',
          voices: [],
        }
      }
      const projectLanguage = getProjectLanguage()
      const rows = db.select().from(schema.aiVoices).where(eq(schema.aiVoices.provider, provider)).all()
      const languageMatchedRows = rows.filter(v => {
        const language = String(v.language || '')
        if (projectLanguage === 'en') return language === '英语' || language === '多语言'
        return language === '中文' || language === '粤语' || language === '多语言'
      })
      const sourceRows = languageMatchedRows.length ? languageMatchedRows : rows
      const voices = sourceRows.map(v => {
        const desc = v.description ? JSON.parse(v.description) : []
        return {
          id: v.voiceId,
          name: v.voiceName,
          gender: inferGender(v.voiceName, desc),
          traits: Array.isArray(desc) && desc.length ? desc.slice(0, 2).join('、') : `${v.language || '多语言'}音色`,
          suitable_for: Array.isArray(desc) && desc.length > 2 ? desc.slice(2).join('、') : `${v.language || '通用'}角色`,
          language: v.language,
          provider,
        }
      })

      const payload = {
        provider,
        project_language: projectLanguage,
        voices,
        instruction: voices.length
          ? (projectLanguage === 'en'
              ? '根据角色的性别、性格、年龄来匹配最合适的音色；优先使用英语或多语言音色，并且只能从当前集音频配置可用的音色列表中选择。'
              : '根据角色的性别、性格、年龄来匹配最合适的音色；优先使用中文或多语言音色，并且只能从当前集音频配置可用的音色列表中选择。')
          : '当前集音频配置没有可用音色，请先同步或配置该音频服务的真实音色；不能自动使用默认音色。',
      }
      logTaskSuccess('VoiceTool', 'list-voices', { episodeId, provider, count: payload.voices.length })
      return payload
    },
  })

  const assignVoice = createTool({
    id: 'assign_voice',
    description: 'Assign a voice to a character.',
    inputSchema: z.object({
      character_id: z.number().describe('Character ID'),
      voice_id: z.string().describe('Voice ID from list_voices'),
      reason: z.string().optional().describe('Why this voice fits'),
    }),
    execute: async ({ character_id, voice_id, reason }) => {
      if (!getActiveScopedEpisode()) return { error: 'Episode not found' }
      const provider = getEpisodeAudioProvider()
      if (!provider) return { error: '当前集未选择音频配置，不能自动保存默认音频服务音色' }
      const canonicalCharacterId = resolveCanonicalCharacterId(character_id)
      const linkedCharacterIds = linkedCharacterIdsForCanonicalCharacter(canonicalCharacterId)
      logTaskProgress('VoiceTool', 'assign-begin', {
        episodeId,
        dramaId,
        characterId: character_id,
        canonicalCharacterId,
        voiceId: voice_id,
        provider,
        reason,
      })
      setCanonicalCharacterVoice({
        characterId: canonicalCharacterId,
        voiceStyle: voice_id,
        voiceProvider: provider,
        voiceSampleUrl: null,
      })
      invalidateCurrentDubbingForDramaCharacters({
        dramaId,
        episodeId,
        characterIds: linkedCharacterIds,
        reason: `Character voice changed in episode ${episodeId}; dubbing outputs invalidated`,
      })
      logTaskSuccess('VoiceTool', 'assign-complete', {
        episodeId,
        characterId: character_id,
        canonicalCharacterId,
        linkedCharacterIds: linkedCharacterIds.join(','),
        voiceId: voice_id,
        provider,
      })
      return { message: `Assigned voice "${voice_id}" to character ${canonicalCharacterId}`, reason }
    },
  })

  return { getCharacters, listVoices, assignVoice }
}

function inferGender(name: string, desc: unknown) {
  const description = Array.isArray(desc) ? desc.join(' ') : ''
  const text = `${name} ${description}`
  if (/[男|青年|大爷|学长|boy|man|male]/i.test(text)) return '男声'
  if (/[女|少女|御姐|奶奶|girl|woman|female]/i.test(text)) return '女声'
  return '中性'
}
