import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, created, badRequest } from '../utils/response.js'
import { generateVoiceSample } from '../services/tts-generation.js'
import { generateImage } from '../services/image-generation.js'
import { logTaskError, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { buildProductionPrompt } from '../services/production-prompt-actions.js'
import { canonicalizeLegacyAssetId, episodeAllowsCanonicalAssetId, listCanonicalDramaAssets } from '../services/asset-library-read-bridge.js'
import {
  beginAudioGenerationIntent,
  finishAudioGenerationIntent,
  isCurrentAudioGenerationIntent,
  RETAINED_AUDIO_RESULT_MESSAGE,
} from '../services/audio-generation-intent.js'
import { invalidateCurrentDubbingForDramaCharacters } from '../services/dubbing-invalidation.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from '../services/asset-visual-invalidation.js'
import {
  buildCustomDraftReferenceName,
  isLegacyCustomPlaceholderReferenceName,
  isReferenceNameConflictError,
  wantsAutoDraftReferenceName,
} from '../services/asset-draft-names.js'
import { getActiveDrama, requireActiveDrama, requireActiveEpisode, requireActiveEpisodeForDrama } from '../services/production-guards.js'
import { assertEpisodeMediaProductionAllowed } from '../services/pipeline-governance.js'
import {
  archiveCanonicalCharacterAsset,
  createCanonicalCharacterAsset,
  setCanonicalCharacterVoiceSample,
  unlinkCanonicalCharacterFromEpisode,
  updateCanonicalCharacterAsset,
} from '../services/canonical-asset-service.js'

const app = new Hono()

function changed(updates: Record<string, any>, target: Record<string, any>, key: string) {
  return key in updates && updates[key] !== target[key]
}

function createCharacterWithDraftName(options: {
  episodeNumber?: number | null
  create: (name: string) => ReturnType<typeof createCanonicalCharacterAsset>
}) {
  let lastError: unknown
  for (let index = 1; index <= 999; index += 1) {
    const candidate = buildCustomDraftReferenceName('角色', options.episodeNumber, index)
    try {
      return options.create(candidate)
    } catch (error) {
      if (!isReferenceNameConflictError(error)) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('无法生成可用的自定义角色名称，请手动输入名称')
}

// GET /characters?drama_id=1
app.get('/', async (c) => {
  const dramaId = Number(c.req.query('drama_id') || 0)
  if (dramaId && !getActiveDrama(dramaId)) return badRequest(c, 'Drama not found')
  const rows = dramaId
    ? listCanonicalDramaAssets({ dramaId, kind: 'character' })
    : db.select().from(schema.characters).where(and(
      isNull(schema.characters.deletedAt),
    )).all()
  return success(c, rows)
})

// POST /characters
app.post('/', async (c) => {
  const body = await c.req.json()
  try {
    const dramaId = Number(body.drama_id || body.dramaId || 0)
    const episodeId = Number(body.episode_id || body.episodeId || 0)
    const requestedName = String(body.name || '').trim()
    const explicitCustom = body.is_custom !== undefined || body.isCustom !== undefined
    const isCustom = !!(body.is_custom ?? body.isCustom ?? true)
    const useDraftName = wantsAutoDraftReferenceName(body)
      || (explicitCustom && isCustom && isLegacyCustomPlaceholderReferenceName(requestedName))
    if (!dramaId) return badRequest(c, 'drama_id is required')
    if (!requestedName && !useDraftName) return badRequest(c, 'name is required')
    requireActiveDrama(dramaId)
    let episode: typeof schema.episodes.$inferSelect | null = null
    if (episodeId) {
      episode = requireActiveEpisodeForDrama(episodeId, dramaId, 'Character episode does not belong to this drama')
    }
    const create = (name: string) => createCanonicalCharacterAsset({
      dramaId,
      episodeId,
      name,
      role: body.role || '',
      description: body.description || '',
      appearance: body.appearance || '',
      personality: body.personality || '',
      imagePrompt: body.image_prompt ?? body.imagePrompt ?? '',
      voiceStyle: body.voice_style ?? body.voiceStyle ?? '',
      voiceProvider: body.voice_provider ?? body.voiceProvider ?? '',
      voiceSampleUrl: body.voice_sample_url ?? body.voiceSampleUrl ?? null,
      imageUrl: body.image_url ?? body.imageUrl ?? null,
      localPath: body.local_path ?? body.localPath ?? null,
      imageGenerationId: body.image_generation_id ?? body.imageGenerationId ?? null,
      isGlobal: !!(body.is_global ?? body.isGlobal),
      isCustom,
      source: 'manual',
    })
    const result = useDraftName
      ? createCharacterWithDraftName({ episodeNumber: episode?.episodeNumber, create })
      : create(requestedName)
    return created(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// PUT /characters/:id
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  try {
    const [current] = db.select().from(schema.characters).where(eq(schema.characters.id, id)).all()
    if (!current) return badRequest(c, 'Character not found')
    const characterId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'character', assetId: id })
    const [target] = characterId === id
      ? [current]
      : db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
    if (!target || target.deletedAt) return badRequest(c, 'Character not found')
    requireActiveDrama(target.dramaId, 'Character not found')
    const updates: Record<string, any> = {}
    for (const key of ['name', 'role', 'description', 'appearance', 'personality', 'imagePrompt', 'voiceStyle', 'voiceProvider', 'imageUrl', 'localPath', 'isGlobal', 'isCustom']) {
      const snakeKey = key.replace(/[A-Z]/g, m => '_' + m.toLowerCase())
      if (snakeKey in body) updates[key] = body[snakeKey]
      else if (key in body) updates[key] = body[key]
    }
    const voiceStyleProvided = 'voice_style' in body || 'voiceStyle' in body
    const voiceProviderProvided = 'voice_provider' in body || 'voiceProvider' in body
    const voiceChanged = voiceStyleProvided && updates.voiceStyle !== target.voiceStyle
    const voiceProviderChanged = voiceProviderProvided && updates.voiceProvider !== target.voiceProvider
    const visualChanged = ['description', 'appearance', 'personality', 'imagePrompt', 'imageUrl', 'localPath']
      .some(key => changed(updates, target as any, key))
    if (voiceStyleProvided) {
      updates.voiceSampleUrl = null
    }
    updateCanonicalCharacterAsset({
      characterId,
      fields: {
        name: updates.name,
        role: updates.role,
        description: updates.description,
        appearance: updates.appearance,
        personality: updates.personality,
        imagePrompt: updates.imagePrompt,
        voiceStyle: updates.voiceStyle,
        voiceProvider: updates.voiceProvider,
        voiceSampleUrl: updates.voiceSampleUrl,
        imageUrl: updates.imageUrl,
        localPath: updates.localPath,
        isGlobal: updates.isGlobal,
        isCustom: updates.isCustom,
        source: 'manual_update',
      },
    })
    if (visualChanged) {
      invalidateCurrentVisualOutputsForDramaAssets({
        dramaId: target.dramaId,
        kind: 'character',
        assetIds: [characterId],
        reason: `Character ${characterId} visual reference edited; downstream outputs invalidated`,
      })
    }
    if (voiceChanged || voiceProviderChanged) {
      invalidateCurrentDubbingForDramaCharacters({
        dramaId: target.dramaId,
        characterIds: [characterId],
        reason: `Character ${characterId} voice edited; dubbing outputs invalidated`,
      })
    }
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// DELETE /characters/:id/episodes/:episodeId — unlink from one episode without deleting the canonical character.
app.delete('/:id/episodes/:episodeId', async (c) => {
  const id = Number(c.req.param('id'))
  const episodeId = Number(c.req.param('episodeId'))
  const [current] = db.select().from(schema.characters).where(eq(schema.characters.id, id)).all()
  if (!current || current.deletedAt) return badRequest(c, 'Character not found')
  const characterId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'character', assetId: id })
  const [target] = characterId === id
    ? [current]
    : db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  if (!target || target.deletedAt) return badRequest(c, 'Character not found')

  try {
    requireActiveDrama(target.dramaId, 'Character not found')
    requireActiveEpisodeForDrama(episodeId, target.dramaId, 'Character episode does not belong to this drama')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (!episodeAllowsCanonicalAssetId({ episodeId, kind: 'character', assetId: characterId })) {
    return badRequest(c, 'Character does not belong to this episode')
  }

  try {
    const result = unlinkCanonicalCharacterFromEpisode({ characterId, episodeId })
    return success(c, result)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// DELETE /characters/:id
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [current] = db.select().from(schema.characters).where(eq(schema.characters.id, id)).all()
  if (!current || current.deletedAt) return badRequest(c, 'Character not found')
  const characterId = canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'character', assetId: id })
  const [target] = characterId === id
    ? [current]
    : db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  if (!target || target.deletedAt) return badRequest(c, 'Character not found')
  if (!getActiveDrama(target.dramaId)) return badRequest(c, 'Character not found')
  try {
    archiveCanonicalCharacterAsset(characterId)
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId: target.dramaId,
      kind: 'character',
      assetIds: [characterId],
      reason: `Character ${characterId} removed; visual downstream outputs invalidated`,
    })
    invalidateCurrentDubbingForDramaCharacters({
      dramaId: target.dramaId,
      characterIds: [characterId],
      reason: `Character ${characterId} removed; dubbing outputs invalidated`,
    })
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /characters/:id/generate-voice-sample — 生成角色音色试听
app.post('/:id/generate-voice-sample', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const [requestedChar] = db.select().from(schema.characters).where(eq(schema.characters.id, id)).all()
  if (!requestedChar || requestedChar.deletedAt) return badRequest(c, 'Character not found')
  const characterId = canonicalizeLegacyAssetId({ dramaId: requestedChar.dramaId, kind: 'character', assetId: id })
  const [char] = characterId === id
    ? [requestedChar]
    : db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  if (!char || char.deletedAt) return badRequest(c, 'Character not found')
  if (!char.voiceStyle) return badRequest(c, '请先分配音色')
  if (!body.episode_id) return badRequest(c, 'episode_id is required')

  let ep: typeof schema.episodes.$inferSelect
  try {
    requireActiveDrama(char.dramaId, 'Character not found')
    ep = requireActiveEpisodeForDrama(Number(body.episode_id), char.dramaId, 'Character does not belong to this episode drama')
    assertEpisodeMediaProductionAllowed(ep.id)
  } catch (err: any) {
    return badRequest(c, err.message)
  }

  const intentToken = beginAudioGenerationIntent('character_voice_sample', characterId)
  try {
    const requestedVoiceStyle = String(char.voiceStyle || '').trim()
    const requestedVoiceProvider = String(char.voiceProvider || '').trim()
    logTaskStart('VoiceSample', 'generate', { characterId, requestedCharacterId: id, characterName: char.name, episodeId: ep.id, voice: char.voiceStyle })
    const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, char.dramaId)).all()
    const audioPath = await generateVoiceSample(char.name, char.voiceStyle, ep.audioConfigId ?? undefined, drama?.language)
    try {
      requireActiveDrama(char.dramaId, 'Character not found')
      requireActiveEpisodeForDrama(ep.id, char.dramaId, 'Character does not belong to this episode drama')
      const [latestChar] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
      if (!latestChar || latestChar.deletedAt) throw new Error('Character not found')
      if (
        !isCurrentAudioGenerationIntent('character_voice_sample', characterId, intentToken)
        || String(latestChar.voiceStyle || '').trim() !== requestedVoiceStyle
        || String(latestChar.voiceProvider || '').trim() !== requestedVoiceProvider
      ) {
        logTaskSuccess('VoiceSample', 'retained-history-only', {
          characterId,
          requestedCharacterId: id,
          path: audioPath,
          reason: RETAINED_AUDIO_RESULT_MESSAGE,
        })
        return success(c, {
          voice_sample_url: audioPath,
          retained_history_only: true,
          reason: RETAINED_AUDIO_RESULT_MESSAGE,
        })
      }
    } catch {
      return badRequest(c, '音色试听目标已失效，已保留音频但不写回当前角色')
    }
    try {
      setCanonicalCharacterVoiceSample({
        characterId,
        voiceSampleUrl: audioPath,
      })
    } catch (applyErr: any) {
      logTaskError('VoiceSample', 'apply-failed', { characterId, requestedCharacterId: id, error: applyErr.message })
      return badRequest(c, `音色试听已生成，但保存到当前角色失败: ${applyErr.message}`)
    }
    logTaskSuccess('VoiceSample', 'generate', { characterId, requestedCharacterId: id, path: audioPath })
    return success(c, { voice_sample_url: audioPath })
  } catch (err: any) {
    logTaskError('VoiceSample', 'generate', { characterId, requestedCharacterId: id, error: err.message })
    return badRequest(c, `TTS 生成失败: ${err.message}`)
  } finally {
    finishAudioGenerationIntent('character_voice_sample', characterId, intentToken)
  }
})

// POST /characters/:id/generate-image
app.post('/:id/generate-image', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const [requestedChar] = db.select().from(schema.characters).where(eq(schema.characters.id, id)).all()
  if (!requestedChar || requestedChar.deletedAt) return badRequest(c, 'Character not found')
  const characterId = canonicalizeLegacyAssetId({ dramaId: requestedChar.dramaId, kind: 'character', assetId: id })
  const [char] = characterId === id
    ? [requestedChar]
    : db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  if (!char || char.deletedAt) return badRequest(c, 'Character not found')
  if (!body.episode_id) return badRequest(c, 'episode_id is required')

  let ep: typeof schema.episodes.$inferSelect
  try {
    requireActiveDrama(char.dramaId, 'Character not found')
    ep = requireActiveEpisodeForDrama(Number(body.episode_id), char.dramaId, 'Character does not belong to this episode drama')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (!episodeAllowsCanonicalAssetId({ episodeId: ep.id, kind: 'character', assetId: characterId })) {
    return badRequest(c, 'Character does not belong to this episode')
  }
  const resolvedConfigId = body.config_id != null ? Number(body.config_id) : ep.imageConfigId
  const [imageConfig] = resolvedConfigId != null
    ? db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, resolvedConfigId)).all()
    : [null]

  const promptResult = buildProductionPrompt({
    action: 'character_image',
    dramaId: char.dramaId,
    provider: imageConfig?.provider || null,
    input: { character: char },
    userOverride: body.prompt || char.imagePrompt,
  })
  try {
    logTaskStart('CharacterImage', 'generate', { characterId, requestedCharacterId: id, episodeId: ep.id, dramaId: char.dramaId })
    const genId = await generateImage({
	      characterId,
	      targetType: 'character',
	      dramaId: char.dramaId,
      episodeId: ep.id,
      prompt: promptResult.finalPrompt,
      promptSourceEvidence: promptResult.promptSourceEvidence,
      size: body.size,
      quality: body.quality,
      configId: resolvedConfigId ?? undefined,
    })
    logTaskSuccess('CharacterImage', 'generate', { characterId, requestedCharacterId: id, generationId: genId })
    return success(c, { image_generation_id: genId })
  } catch (err: any) {
    logTaskError('CharacterImage', 'generate', { characterId, requestedCharacterId: id, error: err.message })
    return badRequest(c, err.message)
  }
})

// POST /characters/batch-generate-images
app.post('/batch-generate-images', async (c) => {
  const body = await c.req.json()
  const ids: number[] = body.character_ids || []
  if (!body.episode_id) return badRequest(c, 'episode_id is required')
  let ep: typeof schema.episodes.$inferSelect
  try {
    ep = requireActiveEpisode(Number(body.episode_id))
    requireActiveDrama(ep.dramaId, 'Episode not found')
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  const resolvedConfigId = body.config_id != null ? Number(body.config_id) : ep.imageConfigId
  const [imageConfig] = resolvedConfigId != null
    ? db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, resolvedConfigId)).all()
    : [null]
  const results: number[] = []
  const skipped: Array<{ id: number; reason: string }> = []
  const seenCharacterIds = new Set<number>()
  for (const cid of ids) {
    const [requestedChar] = db.select().from(schema.characters).where(eq(schema.characters.id, cid)).all()
    if (!requestedChar || requestedChar.deletedAt) {
      skipped.push({ id: cid, reason: 'not_found' })
      continue
    }
    const characterId = canonicalizeLegacyAssetId({ dramaId: requestedChar.dramaId, kind: 'character', assetId: cid })
    if (seenCharacterIds.has(characterId)) continue
    seenCharacterIds.add(characterId)
    const [char] = characterId === cid
      ? [requestedChar]
      : db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
    if (!char || char.deletedAt) {
      skipped.push({ id: cid, reason: 'not_found' })
      continue
    }
    if (char.dramaId !== ep.dramaId) {
      skipped.push({ id: cid, reason: 'wrong_drama' })
      continue
    }
    if (!episodeAllowsCanonicalAssetId({ episodeId: ep.id, kind: 'character', assetId: characterId })) {
      skipped.push({ id: cid, reason: 'not_in_episode' })
      continue
    }
    const promptResult = buildProductionPrompt({
      action: 'character_image',
      dramaId: char.dramaId,
      provider: imageConfig?.provider || null,
      input: { character: char },
      userOverride: char.imagePrompt,
    })
    try {
      const genId = await generateImage({
	        characterId,
	        targetType: 'character',
	        dramaId: char.dramaId,
        episodeId: ep.id,
        prompt: promptResult.finalPrompt,
        promptSourceEvidence: promptResult.promptSourceEvidence,
        size: body.size,
        quality: body.quality,
        configId: resolvedConfigId ?? undefined,
      })
      results.push(genId)
    } catch {}
  }
  logTaskSuccess('CharacterImage', 'batch-generate', { episodeId: ep.id, requested: ids.length, started: results.length })
  return success(c, { count: results.length, ids: results, skipped })
})

export default app
