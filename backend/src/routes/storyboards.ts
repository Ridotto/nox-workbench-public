import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, created, now, badRequest } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { generateTTS } from '../services/tts-generation.js'
import { logTaskError, logTaskPayload, logTaskProgress, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { assertEpisodeMediaProductionAllowed, buildEpisodeGovernanceSnapshot, invalidateStoryboardOutputs } from '../services/pipeline-governance.js'
import {
  ensureEpisodeStoryboardVersion,
  requireActiveEpisodeStoryboardVersion,
  requireStoryboardsInActiveVersion,
  requireStoryboardsInLockedVersion,
  requireStoryboardsInUnlockedVersion,
  requireUnlockedEpisodeStoryboardVersion,
  syncEpisodeMergedVideoUrl,
} from '../services/storyboard-versions.js'
import { normalizeStoryboardDuration } from '../services/video-capabilities.js'
import {
  canonicalizeStoryboardBindings,
  episodeAllowsCanonicalAssetId,
  resolveDramaCharacterVoiceStyle,
} from '../services/asset-library-read-bridge.js'
import {
  beginAudioGenerationIntent,
  finishAudioGenerationIntent,
  isCurrentAudioGenerationIntent,
  RETAINED_AUDIO_RESULT_MESSAGE,
} from '../services/audio-generation-intent.js'
import { setCanonicalStoryboardAssets } from '../services/canonical-asset-service.js'
import { archiveEpisodeStoryboardVersionVideoMerges, archiveEpisodeVideoMerges } from '../services/video-artifacts.js'
import { requireActiveDrama } from '../services/production-guards.js'
import { markEpisodeStoryboardVersionSegmentsOutdated } from '../services/segment-arrangement-validity.js'
import { normalizeReferencesForTarget } from '../services/prompt-reference-validation.js'

const app = new Hono()

const IGNORE_TTS_SPEAKERS = /^(环境音|环境声|音效|效果音|sfx|sound ?effect|bgm|背景音|背景音乐|ambient)$/i
const IGNORE_TTS_TEXT = /^(无|无对白|无台词|无旁白|无需配音|无需对白|none|null|n\/a|na|环境音|环境声|音效|效果音|纯音效|纯环境音|只有环境音|仅环境音|背景音|背景音乐|bgm|sfx|ambient)$/i
const LOCKED_REPAIR_WRITE_FIELDS = new Set([
  'marked_for_repair',
  'repair_display_title',
  'repair_title_color',
  'repair_video_prompt',
  'repair_reference_mode',
  'repair_first_frame_url',
  'repair_last_frame_url',
  'bgm_prompt',
  'sound_effect',
])

const LOCKED_PROMPT_SAVE_FLAGS = new Set([
  'preserve_video_outputs',
  'preserveVideoOutputs',
])

const LOCKED_STORYBOARD_VIDEO_PROMPT_SAVE_FIELDS = new Set([
  'video_prompt',
  'videoPrompt',
])

const LOCKED_STORYBOARD_VIDEO_DURATION_FIELDS = new Set([
  'video_duration',
  'videoDuration',
])

function isLockedRepairOnlyUpdate(body: Record<string, any>) {
  const keys = Object.keys(body || {}).filter(key => !LOCKED_PROMPT_SAVE_FLAGS.has(key))
  return keys.length > 0 && keys.every(key => LOCKED_REPAIR_WRITE_FIELDS.has(key))
}

function isLockedStoryboardVideoPromptOnlyUpdate(body: Record<string, any>) {
  const preserveVideoOutputs = body.preserve_video_outputs === true || body.preserveVideoOutputs === true
  if (!preserveVideoOutputs) return false
  const keys = Object.keys(body || {}).filter(key => !LOCKED_PROMPT_SAVE_FLAGS.has(key))
  return keys.length > 0 && keys.every(key => LOCKED_STORYBOARD_VIDEO_PROMPT_SAVE_FIELDS.has(key))
}

function isLockedStoryboardVideoDurationOnlyUpdate(body: Record<string, any>) {
  const keys = Object.keys(body || {}).filter(key => !LOCKED_PROMPT_SAVE_FLAGS.has(key))
  return keys.length > 0 && keys.every(key => LOCKED_STORYBOARD_VIDEO_DURATION_FIELDS.has(key))
}

function isSelectedShotRepairVideo(storyboard: typeof schema.storyboards.$inferSelect) {
  const generationId = Number(storyboard.selectedVideoGenId || 0)
  if (!generationId) return false
  const [generation] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, generationId))
    .all()
  return String(generation?.targetType || '') === 'shot_repair'
}

function parseDialogueForTTS(dialogue?: string | null) {
  const raw = dialogue?.trim() || ''
  if (!raw) return { speaker: '', pureText: '', ignorable: true }
  const speakerMatch = raw.match(/^(.+?)[:：]/)
  const speaker = speakerMatch ? speakerMatch[1].replace(/[（(].+?[)）]/g, '').trim() : ''
  const pureText = raw.replace(/^.+?[:：]\s*/, '').replace(/[（(].+?[)）]/g, '').trim()
  const ignorable = (!!speaker && IGNORE_TTS_SPEAKERS.test(speaker)) || !pureText || IGNORE_TTS_TEXT.test(pureText)
  return { speaker, pureText, ignorable }
}

function resolveTTSVoiceId(parsedDialogue: ReturnType<typeof parseDialogueForTTS>, dramaId?: number | null) {
  const speaker = parsedDialogue.speaker
  let voiceId = 'alloy'
  if (speaker && !/^(旁白|画外音|narrator)$/i.test(speaker) && dramaId) {
    const resolvedVoiceStyle = resolveDramaCharacterVoiceStyle({
      dramaId,
      speaker,
    })
    if (resolvedVoiceStyle) voiceId = resolvedVoiceStyle
  }
  return voiceId
}

function getStoryboardCharacterIds(storyboardId: number) {
  return db.select().from(schema.storyboardCharacters)
    .where(eq(schema.storyboardCharacters.storyboardId, storyboardId)).all()
    .map(link => link.characterId)
}

function getStoryboardPropIds(storyboardId: number) {
  return db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, storyboardId)).all()
    .map(link => link.propId)
}

function renumberEpisodeStoryboards(episodeId: number, storyboardVersionId?: number | null) {
  const conditions = [
    eq(schema.storyboards.episodeId, episodeId),
    isNull(schema.storyboards.deletedAt),
  ]
  if (storyboardVersionId != null) {
    conditions.push(eq(schema.storyboards.storyboardVersionId, storyboardVersionId))
  }
  const rows = db.select().from(schema.storyboards)
    .where(and(...conditions))
    .all()
    .sort((a, b) => (a.storyboardNumber - b.storyboardNumber) || (a.id - b.id))
  const ts = now()
  rows.forEach((row, index) => {
    const nextNumber = index + 1
    if (row.storyboardNumber === nextNumber) return
    db.update(schema.storyboards).set({
      storyboardNumber: nextNumber,
      updatedAt: ts,
    }).where(eq(schema.storyboards.id, row.id)).run()
  })
}

function validateStoryboardBindings(
  episodeId: number,
  sceneId: number | null | undefined,
  characterIds: number[] | undefined,
  propIds: number[] | undefined,
) {
  if (sceneId != null && !episodeAllowsCanonicalAssetId({
    episodeId,
    kind: 'scene',
    assetId: sceneId,
  })) {
    throw new Error('scene_id 必须来自当前集已关联场景')
  }

  const invalidCharacterIds = (characterIds || []).filter(id => !episodeAllowsCanonicalAssetId({
    episodeId,
    kind: 'character',
    assetId: id,
  }))
  if (invalidCharacterIds.length) {
    throw new Error('character_ids 必须来自当前集已关联角色')
  }

  const invalidPropIds = (propIds || []).filter(id => !episodeAllowsCanonicalAssetId({
    episodeId,
    kind: 'prop',
    assetId: id,
  }))
  if (invalidPropIds.length) {
    throw new Error('prop_ids 必须来自当前集已关联道具')
  }
}

// POST /storyboards
app.post('/', async (c) => {
  const body = await c.req.json()
  const ts = now()
  const episodeId = Number(body.episode_id)
  if (!Number.isFinite(episodeId) || episodeId <= 0) return badRequest(c, 'episode_id required')
  logTaskStart('StoryboardAPI', 'create', {
    episodeId,
    shotNumber: body.storyboard_number || 1,
    sceneId: body.scene_id,
    characterIds: body.character_ids,
  })
  logTaskPayload('StoryboardAPI', 'create body', body)
  const [episode] = db.select().from(schema.episodes)
    .where(and(eq(schema.episodes.id, episodeId), isNull(schema.episodes.deletedAt)))
    .all()
  if (!episode) return badRequest(c, '剧集不存在')
  try {
    requireActiveDrama(episode.dramaId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  const normalizedBindings = canonicalizeStoryboardBindings({
    dramaId: episode.dramaId,
    sceneId: body.scene_id,
    characterIds: body.character_ids || [],
    propIds: body.prop_ids || [],
  })
  validateStoryboardBindings(episodeId, normalizedBindings.sceneId, normalizedBindings.characterIds, normalizedBindings.propIds)
  let storyboardVersion
  try {
    storyboardVersion = body.storyboard_version_id != null
      ? requireActiveEpisodeStoryboardVersion(episodeId, Number(body.storyboard_version_id))
      : ensureEpisodeStoryboardVersion(episodeId)
    requireUnlockedEpisodeStoryboardVersion(episodeId, storyboardVersion.id)
  } catch (error: any) {
    return badRequest(c, error?.message || '当前镜头拆解版本不能编辑')
  }
  let duration: number
  try {
    duration = normalizeStoryboardDuration(episodeId, body.duration, 10)
  } catch (error: any) {
    return badRequest(c, error?.message || '镜头时长不合法')
  }
  const storyboardId = db.transaction((tx) => {
    const res = tx.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId: storyboardVersion.id,
      storyboardNumber: body.storyboard_number || 1,
      title: body.title,
      description: body.description,
      action: body.action,
      dialogue: body.dialogue,
      sceneId: normalizedBindings.sceneId,
      duration,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    const id = Number(res.lastInsertRowid)
    setCanonicalStoryboardAssets({
      executor: tx,
      storyboardId: id,
      sceneId: normalizedBindings.sceneId,
      characterIds: normalizedBindings.characterIds,
      propIds: normalizedBindings.propIds,
      source: 'manual_storyboard_assets',
    })
    return id
  })
  const [result] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  logTaskSuccess('StoryboardAPI', 'create', {
    storyboardId: result.id,
    episodeId: result.episodeId,
    shotNumber: result.storyboardNumber,
  })
  return created(c, {
    ...toSnakeCase(result),
    character_ids: getStoryboardCharacterIds(result.id),
    prop_ids: getStoryboardPropIds(result.id),
  })
})

// POST /storyboards/reorder
app.post('/reorder', async (c) => {
  const body = await c.req.json<{ storyboard_ids?: Array<number | string> }>()
  const rawStoryboardIds = Array.isArray(body.storyboard_ids) ? body.storyboard_ids : []
  const storyboardIds = [...new Set(
    rawStoryboardIds
      .map(item => Number(item))
      .filter(item => Number.isFinite(item) && item > 0),
  )]
  if (!storyboardIds.length) return badRequest(c, 'storyboard_ids 不能为空')

  let storyboards
  try {
    storyboards = requireStoryboardsInUnlockedVersion(storyboardIds)
  } catch (error: any) {
    return badRequest(c, error?.message || '存在无效镜头，无法重排')
  }
  if (storyboards.some(item => !item || item.deletedAt)) {
    return badRequest(c, '存在无效镜头，无法重排')
  }

  const validStoryboards = storyboards.filter(Boolean) as Array<typeof schema.storyboards.$inferSelect>
  const firstStoryboard = validStoryboards[0]
  const episodeId = firstStoryboard.episodeId
  const storyboardVersionId = firstStoryboard.storyboardVersionId
  if (!storyboardVersionId) return badRequest(c, '当前镜头未绑定分镜版本，无法重排')
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId)).all()
  try {
    requireActiveDrama(episode?.dramaId || 0)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }

  const mixedScope = validStoryboards.some(item => item.episodeId !== episodeId || item.storyboardVersionId !== storyboardVersionId)
  if (mixedScope) return badRequest(c, '只能重排同一集同一分镜版本下的镜头')

  const versionStoryboards = db.select().from(schema.storyboards)
    .where(and(
      eq(schema.storyboards.episodeId, episodeId),
      eq(schema.storyboards.storyboardVersionId, storyboardVersionId),
      isNull(schema.storyboards.deletedAt),
    ))
    .all()

  if (versionStoryboards.length !== storyboardIds.length) {
    return badRequest(c, '请提交当前分镜版本的完整镜头顺序')
  }

  const versionStoryboardIds = new Set(versionStoryboards.map(item => item.id))
  if (storyboardIds.some(id => !versionStoryboardIds.has(id))) {
    return badRequest(c, '镜头顺序与当前分镜版本不匹配')
  }

  const ts = now()
  storyboardIds.forEach((storyboardId, index) => {
    db.update(schema.storyboards).set({
      storyboardNumber: index + 1,
      updatedAt: ts,
    }).where(eq(schema.storyboards.id, storyboardId)).run()
  })

  archiveEpisodeStoryboardVersionVideoMerges(episodeId, storyboardVersionId)
  syncEpisodeMergedVideoUrl(episodeId)

  logTaskSuccess('StoryboardAPI', 'reorder', {
    episodeId,
    storyboardVersionId,
    storyboardIds,
  })

  return success(c, {
    storyboard_ids: storyboardIds,
    governance: buildEpisodeGovernanceSnapshot(episodeId, storyboardVersionId),
  })
})

// PUT /storyboards/:id
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, id)).all()
  if (!storyboard) return badRequest(c, '镜头不存在')
  try {
    if (isLockedStoryboardVideoPromptOnlyUpdate(body)) {
      requireStoryboardsInActiveVersion([id])
    } else if (isLockedStoryboardVideoDurationOnlyUpdate(body)) {
      requireStoryboardsInLockedVersion([id])
    } else if (isLockedRepairOnlyUpdate(body)) {
      requireStoryboardsInLockedVersion([id])
    } else {
      requireStoryboardsInUnlockedVersion([id])
    }
  } catch (error: any) {
    return badRequest(c, error?.message || '当前镜头拆解版本不能编辑')
  }
  logTaskStart('StoryboardAPI', 'update', {
    storyboardId: id,
    episodeId: storyboard.episodeId,
    fields: Object.keys(body),
  })
  logTaskPayload('StoryboardAPI', 'update body', body)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
  try {
    requireActiveDrama(episode?.dramaId || 0)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  const normalizedBindings = canonicalizeStoryboardBindings({
    dramaId: episode?.dramaId || 0,
    sceneId: 'scene_id' in body ? body.scene_id : storyboard.sceneId,
    characterIds: 'character_ids' in body ? body.character_ids : getStoryboardCharacterIds(id),
    propIds: 'prop_ids' in body ? body.prop_ids : getStoryboardPropIds(id),
  })

  const fieldMap: Record<string, string> = {
    title: 'title', description: 'description', shot_type: 'shotType',
    angle: 'angle', movement: 'movement', action: 'action',
    dialogue: 'dialogue', duration: 'duration', video_prompt: 'videoPrompt',
    video_duration: 'videoDuration', videoDuration: 'videoDuration',
    image_prompt: 'imagePrompt', scene_id: 'sceneId', location: 'location',
    time: 'time', atmosphere: 'atmosphere', result: 'result',
    bgm_prompt: 'bgmPrompt', sound_effect: 'soundEffect',
    marked_for_repair: 'markedForRepair',
    repair_display_title: 'repairDisplayTitle',
    repair_title_color: 'repairTitleColor',
    repair_video_prompt: 'repairVideoPrompt',
    repair_reference_mode: 'repairReferenceMode',
    repair_first_frame_url: 'repairFirstFrameUrl',
    repair_last_frame_url: 'repairLastFrameUrl',
  }

  const updates: Record<string, any> = { updatedAt: now() }
  for (const [snakeKey, camelKey] of Object.entries(fieldMap)) {
    if (snakeKey in body) updates[camelKey] = body[snakeKey]
  }
  if ('videoPrompt' in updates) {
    updates.videoPrompt = normalizeReferencesForTarget(String(updates.videoPrompt || ''), { type: 'storyboard', storyboardId: id })
  }
  if ('repairVideoPrompt' in updates) {
    updates.repairVideoPrompt = normalizeReferencesForTarget(String(updates.repairVideoPrompt || ''), { type: 'storyboard', storyboardId: id })
  }
  if ('duration' in body) {
    try {
      updates.duration = normalizeStoryboardDuration(storyboard.episodeId, body.duration, storyboard.duration || 10)
    } catch (error: any) {
      return badRequest(c, error?.message || '镜头时长不合法')
    }
  }
  if ('video_duration' in body || 'videoDuration' in body) {
    const rawVideoDuration = body.video_duration ?? body.videoDuration
    try {
      updates.videoDuration = normalizeStoryboardDuration(
        storyboard.episodeId,
        rawVideoDuration,
        storyboard.videoDuration || storyboard.duration || 5,
      )
    } catch (error: any) {
      return badRequest(c, error?.message || '单镜头视频时长不合法')
    }
  }

  if ('dialogue' in body) {
    updates.ttsAudioUrl = null
    updates.subtitleUrl = null
  }

  validateStoryboardBindings(
    storyboard.episodeId,
    normalizedBindings.sceneId,
    normalizedBindings.characterIds,
    normalizedBindings.propIds,
  )
  if ('scene_id' in body) updates.sceneId = normalizedBindings.sceneId

  db.transaction((tx) => {
    tx.update(schema.storyboards).set(updates).where(eq(schema.storyboards.id, id)).run()
    setCanonicalStoryboardAssets({
      executor: tx,
      storyboardId: id,
      sceneId: 'scene_id' in body ? normalizedBindings.sceneId : undefined,
      characterIds: 'character_ids' in body ? normalizedBindings.characterIds : undefined,
      propIds: 'prop_ids' in body ? normalizedBindings.propIds : undefined,
      source: 'manual_storyboard_assets',
    })
  })

  const changedFields = new Set(Object.keys(body).filter(field => !LOCKED_PROMPT_SAVE_FLAGS.has(field)))
  const preserveVideoPromptOutputs = body.preserve_video_outputs === true || body.preserveVideoOutputs === true
  const dialogueChanged = changedFields.has('dialogue')
  const frameInvalidatingFields = ['image_prompt', 'description', 'action', 'atmosphere', 'shot_type', 'angle', 'movement', 'location', 'time', 'scene_id', 'character_ids', 'prop_ids']
  const protectedVideoPromptSave = preserveVideoPromptOutputs
    && changedFields.has('video_prompt')
    && ![...changedFields].some(field => field !== 'video_prompt' && (field === 'duration' || frameInvalidatingFields.includes(field)))
  const videoInvalidatingFields = ['duration', 'video_duration', 'videoDuration']
  const protectedRepairVideoPromptSave = preserveVideoPromptOutputs
    && changedFields.has('repair_video_prompt')
    && ![...changedFields].some(field => field !== 'repair_video_prompt')
  const repairVideoInvalidatingFields = ['repair_reference_mode', 'repair_first_frame_url', 'repair_last_frame_url']
  const resetFrames = frameInvalidatingFields.some(field => changedFields.has(field))
  const videoPromptInvalidates = changedFields.has('video_prompt') && !protectedVideoPromptSave
  const repairVideoInvalidates = ((changedFields.has('repair_video_prompt') && !protectedRepairVideoPromptSave)
    || repairVideoInvalidatingFields.some(field => changedFields.has(field)))
    && isSelectedShotRepairVideo(storyboard)
  const resetVideos = resetFrames || videoPromptInvalidates || videoInvalidatingFields.some(field => changedFields.has(field)) || repairVideoInvalidates

  if (dialogueChanged || resetFrames || resetVideos) {
    invalidateStoryboardOutputs(id, {
      resetDubbing: dialogueChanged,
      resetFrames,
      resetVideos,
      reason: `Storyboard ${id} updated; downstream outputs invalidated`,
    })
  }
  logTaskSuccess('StoryboardAPI', 'update', {
    storyboardId: id,
    updatedFields: Object.keys(updates),
    characterIds: body.character_ids,
    propIds: body.prop_ids,
  })
  return success(c)
})

// POST /storyboards/:id/generate-tts
app.post('/:id/generate-tts', async (c) => {
  const id = Number(c.req.param('id'))
  const [sb] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, id)).all()
  if (!sb) return badRequest(c, '镜头不存在')
  try {
    requireStoryboardsInLockedVersion([id])
  } catch (error: any) {
    return badRequest(c, error?.message || '请先锁定镜头拆解版本，再生成配音')
  }
  const [ep] = db.select().from(schema.episodes).where(eq(schema.episodes.id, sb.episodeId)).all()
  try {
    requireActiveDrama(ep?.dramaId || 0)
    assertEpisodeMediaProductionAllowed(sb.episodeId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  const parsedDialogue = parseDialogueForTTS(sb.dialogue)
  if (parsedDialogue.ignorable) return badRequest(c, '该镜头没有可生成的对白或旁白')
  logTaskStart('StoryboardAPI', 'generate-tts', {
    storyboardId: id,
    episodeId: sb.episodeId,
    dialoguePreview: (sb.dialogue || '').slice(0, 40),
  })
  logTaskPayload('StoryboardAPI', 'generate-tts input', {
    storyboardId: id,
    episodeId: sb.episodeId,
    dialogue: sb.dialogue,
  })

  const pureDialogue = parsedDialogue.pureText
  if (!pureDialogue) return badRequest(c, '未提取到可合成的文本')

  const voiceId = resolveTTSVoiceId(parsedDialogue, ep?.dramaId)
  const intentToken = beginAudioGenerationIntent('storyboard_tts', id)
  try {
    const audioPath = await generateTTS({ text: pureDialogue, voice: voiceId, configId: ep?.audioConfigId || null })
    try {
      requireStoryboardsInLockedVersion([id])
      const [latestStoryboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, id)).all()
      if (!latestStoryboard || latestStoryboard.deletedAt) throw new Error('Storyboard not found')
      const latestParsedDialogue = parseDialogueForTTS(latestStoryboard.dialogue)
      const latestVoiceId = resolveTTSVoiceId(latestParsedDialogue, ep?.dramaId)
      if (
        !isCurrentAudioGenerationIntent('storyboard_tts', id, intentToken)
        || latestParsedDialogue.pureText !== pureDialogue
        || latestVoiceId !== voiceId
      ) {
        logTaskSuccess('StoryboardAPI', 'generate-tts-retained-history-only', {
          storyboardId: id,
          voiceId,
          path: audioPath,
          reason: RETAINED_AUDIO_RESULT_MESSAGE,
        })
        return success(c, {
          tts_audio_url: audioPath,
          voice_id: voiceId,
          text: pureDialogue,
          retained_history_only: true,
          reason: RETAINED_AUDIO_RESULT_MESSAGE,
        })
      }
    } catch {
      return badRequest(c, '配音目标镜头已不再是当前分镜版本，已保留音频但不写回当前镜头')
    }
    db.update(schema.storyboards)
      .set({ ttsAudioUrl: audioPath, updatedAt: now() })
      .where(eq(schema.storyboards.id, id))
      .run()
    invalidateStoryboardOutputs(id, {
      resetCompose: true,
      reason: `Storyboard ${id} TTS regenerated; composed and merged outputs invalidated`,
    })

    logTaskSuccess('StoryboardAPI', 'generate-tts', {
      storyboardId: id,
      voiceId,
      path: audioPath,
      textLength: pureDialogue.length,
    })
    return success(c, { tts_audio_url: audioPath, voice_id: voiceId, text: pureDialogue })
  } catch (err: any) {
    logTaskError('StoryboardAPI', 'generate-tts', { storyboardId: id, voiceId, error: err.message })
    return badRequest(c, err.message)
  } finally {
    finishAudioGenerationIntent('storyboard_tts', id, intentToken)
  }
})

// DELETE /storyboards/:id
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  try {
    requireStoryboardsInUnlockedVersion([id])
  } catch (error: any) {
    return badRequest(c, error?.message || '当前镜头拆解版本不能删除')
  }
  logTaskStart('StoryboardAPI', 'delete', { storyboardId: id })
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, id)).all()
  const [episode] = storyboard
    ? db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
    : [null]
  try {
    requireActiveDrama(episode?.dramaId || 0)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  db.transaction((tx) => {
    setCanonicalStoryboardAssets({
      executor: tx,
      storyboardId: id,
      sceneId: null,
      characterIds: [],
      propIds: [],
      source: 'storyboard_delete',
    })
    if (storyboard.storyboardVersionId) {
      markEpisodeStoryboardVersionSegmentsOutdated({
        executor: tx,
        episodeId: storyboard.episodeId,
        storyboardVersionId: storyboard.storyboardVersionId,
      })
    }
    tx.delete(schema.storyboards).where(eq(schema.storyboards.id, id)).run()
  })
  if (episode) {
    renumberEpisodeStoryboards(episode.id, storyboard.storyboardVersionId)
    if (storyboard.storyboardVersionId) {
      archiveEpisodeStoryboardVersionVideoMerges(episode.id, storyboard.storyboardVersionId)
    } else {
      archiveEpisodeVideoMerges(episode.id)
    }
    syncEpisodeMergedVideoUrl(episode.id)
  }
  logTaskSuccess('StoryboardAPI', 'delete', { storyboardId: id })
  return success(c, {
    governance: episode ? buildEpisodeGovernanceSnapshot(episode.id, storyboard.storyboardVersionId) : null,
  })
})

export default app
