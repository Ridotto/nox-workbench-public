import { Hono } from 'hono'
import { and, eq, inArray, isNull, like, desc, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, badRequest, notFound, created, now } from '../utils/response.js'
import { toSnakeCase, toSnakeCaseArray } from '../utils/transform.js'
import { buildEpisodeGovernanceSnapshot, buildEpisodeGovernanceSummary, enqueueEpisodePipeline, ensureEpisodeStageRuns, stopDramaPipeline } from '../services/pipeline-governance.js'
import { kickDramaQueueProcessor } from '../services/episode-pipeline-runner.js'
import {
  analyzeAndPersistSplitPreview,
  applySplitPreviewToDrama,
  parseStoredSplitPreview,
  persistImportedScriptFile,
} from '../services/script-import.js'
import { canonicalizeLegacyAssetId, listCanonicalDramaAssets } from '../services/asset-library-read-bridge.js'
import { invalidateCurrentDubbingForDramaCharacters } from '../services/dubbing-invalidation.js'
import { invalidateCurrentVisualOutputsForDramaAssets } from '../services/asset-visual-invalidation.js'
import {
  buildEpisodeStoryboardVersionSummaries,
  getEpisodeStoryboardVersionByNumber,
  resolveActiveEpisodeStoryboardVersion,
} from '../services/storyboard-versions.js'
import { createCanonicalCharacterAsset, updateCanonicalCharacterAsset } from '../services/canonical-asset-service.js'

const app = new Hono()

function hasImportedRawContent(episode: any) {
  return !!String(episode.content || '').trim()
}

function hasFormattedScript(episode: any) {
  return !!String(episode.scriptContent || '').trim()
}

function normalizeProjectLanguage(value: unknown) {
  return value === 'en' ? 'en' : 'zh'
}

function normalizeOptionalNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function getActiveDrama(dramaId: number) {
  const [drama] = db.select().from(schema.dramas)
    .where(eq(schema.dramas.id, dramaId))
    .all()
  return drama && !drama.deletedAt ? drama : null
}

function selectDefaultConfigId(serviceType: 'image' | 'video' | 'audio', requested: unknown) {
  const explicit = normalizeOptionalNumber(requested)
  if (explicit) return explicit
  const [config] = db.select().from(schema.aiServiceConfigs)
    .where(and(
      eq(schema.aiServiceConfigs.serviceType, serviceType),
      eq(schema.aiServiceConfigs.isActive, true),
      isNull(schema.aiServiceConfigs.deletedAt),
    ))
    .all()
    .sort((a, b) => (b.priority || 0) - (a.priority || 0))
  return config?.id ?? null
}

function stripImmutableCharacterFields(char: Record<string, any>) {
  const { id: _id, dramaId: _dramaId, drama_id: _drama_id, createdAt: _createdAt, created_at: _created_at, ...updates } = char
  return updates
}

const CHARACTER_MUTABLE_FIELDS = [
  'name',
  'role',
  'description',
  'appearance',
  'personality',
  'voiceStyle',
  'voiceProvider',
  'imageUrl',
  'localPath',
  'isGlobal',
]

function snakeCaseKey(key: string) {
  return key.replace(/[A-Z]/g, m => '_' + m.toLowerCase())
}

function buildCharacterUpdates(char: Record<string, any>) {
  const updates: Record<string, any> = {}
  for (const key of CHARACTER_MUTABLE_FIELDS) {
    const snakeKey = snakeCaseKey(key)
    if (hasOwn(char, snakeKey)) updates[key] = char[snakeKey]
    else if (hasOwn(char, key)) updates[key] = char[key]
  }
  return updates
}

function hasOwn(record: Record<string, any>, key: string) {
  return Object.prototype.hasOwnProperty.call(record, key)
}

function inputChanged(
  input: Record<string, any>,
  target: Record<string, any>,
  fields: Array<{ inputKey: string; targetKey: string }>,
) {
  return fields.some(({ inputKey, targetKey }) => hasOwn(input, inputKey) && input[inputKey] !== target[targetKey])
}

function hasActivePipelineQueue(snapshot: any) {
  const status = String(snapshot?.queue?.status || '')
  return status === 'waiting' || status === 'running'
}

function buildDramaProgressOverview(
  dramaId: number,
  options: { includeQueueSummary?: boolean } = {},
) {
  const episodes = db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .all()
    .sort((a, b) => a.episodeNumber - b.episodeNumber)

  const episodeIds = episodes.map((item) => item.id)
  const activeVersionByEpisodeId = new Map(episodes.map((episode) => [
    episode.id,
    resolveActiveEpisodeStoryboardVersion(episode.id),
  ]))
  const allStoryboards = episodeIds.length
    ? db.select().from(schema.storyboards)
      .where(and(
        inArray(schema.storyboards.episodeId, episodeIds),
        isNull(schema.storyboards.deletedAt),
      ))
      .all()
    : []
  const storyboards = allStoryboards.filter((storyboard) => {
    const activeVersion = activeVersionByEpisodeId.get(storyboard.episodeId)
    return activeVersion
      ? storyboard.storyboardVersionId === activeVersion.id
      : !storyboard.storyboardVersionId
  })
  const merges = episodeIds.length
    ? db.select().from(schema.videoMerges)
      .where(and(
        inArray(schema.videoMerges.episodeId, episodeIds),
        isNull(schema.videoMerges.deletedAt),
        or(isNull(schema.videoMerges.dramaId), eq(schema.videoMerges.dramaId, dramaId))!,
      ))
      .all()
    : []

  let runningEpisode: { id: number; episode_number: number; title: string } | null = null
  const failedEpisodes: Array<{ id: number; episode_number: number; title: string; stage: string | null }> = []

  const importedCount = episodes.filter((item) => hasImportedRawContent(item)).length
  const scriptedCount = episodes.filter((item) => hasFormattedScript(item)).length
  const storyboardedCount = episodes.filter((episode) =>
    storyboards.some((sb) => sb.episodeId === episode.id),
  ).length
  const videoReadyCount = episodes.filter((episode) => {
    const items = storyboards.filter((sb) => sb.episodeId === episode.id)
    return items.length > 0 && items.every((sb) => !!sb.videoUrl)
  }).length
  const composedCount = episodes.filter((episode) => {
    const items = storyboards.filter((sb) => sb.episodeId === episode.id)
    return items.length > 0 && items.every((sb) => !!sb.composedVideoUrl)
  }).length
  const mergedCount = episodes.filter((episode) => {
    const activeVersion = activeVersionByEpisodeId.get(episode.id)
    const episodeMerges = merges.filter((item) => {
      if (item.episodeId !== episode.id) return false
      return activeVersion
        ? item.storyboardVersionId === activeVersion.id
        : !item.storyboardVersionId
    })
    const latest = episodeMerges[episodeMerges.length - 1]
    return latest?.status === 'completed'
  }).length

  if (options.includeQueueSummary !== false) {
    for (const episode of episodes) {
      const governance = buildEpisodeGovernanceSnapshot(episode.id)
      if (!governance) continue
      if (!runningEpisode && governance.episode_status === 'processing') {
        runningEpisode = {
          id: episode.id,
          episode_number: episode.episodeNumber,
          title: episode.title,
        }
      }
      if (governance.episode_status === 'failed') {
        failedEpisodes.push({
          id: episode.id,
          episode_number: episode.episodeNumber,
          title: episode.title,
          stage: governance.current_stage_label,
        })
      }
    }
  }

  return {
    total_episodes: episodes.length,
    imported_count: importedCount,
    scripted_count: scriptedCount,
    storyboarded_count: storyboardedCount,
    video_ready_count: videoReadyCount,
    composed_count: composedCount,
    merged_count: mergedCount,
    running_episode: runningEpisode,
    failed_episodes: failedEpisodes,
  }
}

// GET /dramas - List dramas
app.get('/', async (c) => {
  const page = Number(c.req.query('page') || 1)
  const pageSize = Number(c.req.query('page_size') || 20)
  const status = c.req.query('status')
  const keyword = c.req.query('keyword')

  let query = db.select().from(schema.dramas).where(isNull(schema.dramas.deletedAt))

  const allRows = await query.orderBy(desc(schema.dramas.updatedAt))
  let filtered = allRows

  if (status) filtered = filtered.filter(d => d.status === status)
  if (keyword) filtered = filtered.filter(d => d.title.includes(keyword))

  const total = filtered.length
  const items = filtered.slice((page - 1) * pageSize, page * pageSize)

  // Attach episode/character/scene counts
  const enriched = await Promise.all(items.map(async (drama) => {
    const eps = await db.select().from(schema.episodes)
      .where(eq(schema.episodes.dramaId, drama.id))
    const activeEpisodes = eps.filter((ep) => !ep.deletedAt)
    const chars = listCanonicalDramaAssets({ dramaId: drama.id, kind: 'character' })
    const scns = listCanonicalDramaAssets({ dramaId: drama.id, kind: 'scene' })
    return {
      ...toSnakeCase(drama),
      tags: drama.tags ? JSON.parse(drama.tags) : [],
      split_preview: parseStoredSplitPreview(drama.splitPreview),
      total_episodes: activeEpisodes.length,
      progress_overview: buildDramaProgressOverview(drama.id, { includeQueueSummary: false }),
      episodes: activeEpisodes.map((ep) => toSnakeCase(ep)),
      characters: toSnakeCaseArray(chars),
      scenes: toSnakeCaseArray(scns),
    }
  }))

  return success(c, {
    items: enriched,
    pagination: { page, page_size: pageSize, total, total_pages: Math.ceil(total / pageSize) },
  })
})

// POST /dramas - Create drama
app.post('/', async (c) => {
  const body = await c.req.json()
  const ts = now()
  const language = normalizeProjectLanguage(body.language)
  const imageConfigId = selectDefaultConfigId('image', body.image_config_id)
  const videoConfigId = selectDefaultConfigId('video', body.video_config_id)
  const audioConfigId = selectDefaultConfigId('audio', body.audio_config_id)
  const videoFps = normalizeOptionalNumber(body.video_fps) ?? 24
  const res = db.insert(schema.dramas).values({
    title: body.title,
    description: body.description,
    genre: body.genre,
    style: body.style,
    totalEpisodes: body.total_episodes || 1,
    language,
    tags: body.tags ? JSON.stringify(body.tags) : null,
    metadata: JSON.stringify({
      ...(body.metadata && typeof body.metadata === 'object' ? body.metadata : {}),
      language,
      default_config_ids: {
        image_config_id: imageConfigId,
        video_config_id: videoConfigId,
        audio_config_id: audioConfigId,
      },
      video_output_defaults: {
        aspect_ratio: body.video_aspect_ratio || '9:16',
        resolution: body.video_resolution || '720p',
        fps: videoFps,
      },
    }),
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const [result] = db.select().from(schema.dramas)
    .where(eq(schema.dramas.id, Number(res.lastInsertRowid))).all()

  // Create default episodes
  const totalEpisodes = body.total_episodes || 1
  for (let i = 1; i <= totalEpisodes; i++) {
    const episodeRes = db.insert(schema.episodes).values({
      dramaId: result.id,
      episodeNumber: i,
      title: `第${i}集`,
      status: 'draft',
      imageConfigId,
      videoConfigId,
      audioConfigId,
      videoAspectRatio: body.video_aspect_ratio || '9:16',
      videoResolution: body.video_resolution || '720p',
      videoFps,
      createdAt: ts,
      updatedAt: ts,
    }).run()
    ensureEpisodeStageRuns(Number(episodeRes.lastInsertRowid))
  }

  return created(c, toSnakeCase(result))
})


// GET /dramas/stats — must be before /:id
app.get('/stats', async (c) => {
  const all = db.select().from(schema.dramas).where(isNull(schema.dramas.deletedAt)).all()
  const byStatus = Object.entries(
    all.reduce((acc, d) => {
      acc[d.status || 'draft'] = (acc[d.status || 'draft'] || 0) + 1
      return acc
    }, {} as Record<string, number>)
  ).map(([status, count]) => ({ status, count }))
  return success(c, { total: all.length, by_status: byStatus })
})

// GET /dramas/:id/workbench-context — lightweight current-episode payload for the workbench.
app.get('/:id/workbench-context', async (c) => {
  const id = Number(c.req.param('id'))
  const drama = getActiveDrama(id)
  if (!drama) return notFound(c, '剧本不存在')

  const episodeNumber = Number(c.req.query('episode_number') || c.req.query('episodeNumber') || 0)
  const episodeId = Number(c.req.query('episode_id') || c.req.query('episodeId') || 0)
  if (!episodeNumber && !episodeId) return badRequest(c, 'episode_number is required')

  const episodes = db.select().from(schema.episodes)
    .where(eq(schema.episodes.dramaId, id))
    .all()
    .filter((ep) => !ep.deletedAt)
  const episode = episodes.find((ep) => episodeId ? ep.id === episodeId : ep.episodeNumber === episodeNumber)
  if (!episode) return notFound(c, '剧集不存在')

  const versionNumber = Number(c.req.query('sv') || c.req.query('storyboard_version_number') || 0)
  let requestedVersion: ReturnType<typeof resolveActiveEpisodeStoryboardVersion>
  try {
    requestedVersion = versionNumber
      ? getEpisodeStoryboardVersionByNumber(episode.id, versionNumber)
      : resolveActiveEpisodeStoryboardVersion(episode.id)
  } catch (error: any) {
    return badRequest(c, error.message || '分镜版本不存在')
  }

  return success(c, {
    drama: {
      ...toSnakeCase(drama),
      tags: drama.tags ? JSON.parse(drama.tags) : [],
      split_preview: parseStoredSplitPreview(drama.splitPreview),
    },
    episode: {
      ...toSnakeCase(episode),
      governance: buildEpisodeGovernanceSnapshot(episode.id, requestedVersion?.id || null),
    },
    storyboard_versions: buildEpisodeStoryboardVersionSummaries(episode.id).map(item => toSnakeCase(item)),
  })
})

// POST /dramas/:id/import-script-file
app.post('/:id/import-script-file', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const drama = getActiveDrama(dramaId)
  if (!drama) return notFound(c, '剧本不存在')

  const body = await c.req.parseBody()
  const file = body.file
  if (!(file instanceof File)) return badRequest(c, 'file is required')

  try {
    const result = await persistImportedScriptFile({
      dramaId,
      fileName: file.name,
      contentType: file.type,
      size: file.size,
      data: await file.arrayBuffer(),
    })
    return success(c, result)
  } catch (error: any) {
    return badRequest(c, error.message || '整剧文件导入失败')
  }
})

// POST /dramas/:id/split-preview
app.post('/:id/split-preview', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const drama = getActiveDrama(dramaId)
  if (!drama) return notFound(c, '剧本不存在')

  const body = await c.req.json().catch(() => ({}))
  try {
    const result = await analyzeAndPersistSplitPreview({
      dramaId,
      fullScriptContent: body.full_script_content,
      targetEpisodeCount: body.target_episode_count,
      sourceType: body.source_type,
    })
    return success(c, result)
  } catch (error: any) {
    return badRequest(c, error.message || '拆集预览生成失败')
  }
})

// POST /dramas/:id/apply-split
app.post('/:id/apply-split', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const drama = getActiveDrama(dramaId)
  if (!drama) return notFound(c, '剧本不存在')

  const body = await c.req.json().catch(() => ({}))
  if (!Array.isArray(body.episodes) || !body.episodes.length) {
    return badRequest(c, 'episodes is required')
  }

  try {
    const result = applySplitPreviewToDrama(dramaId, body.episodes, { sourceMode: body.source_mode })
    return success(c, result)
  } catch (error: any) {
    return badRequest(c, error.message || '应用拆集结果失败')
  }
})

// GET /dramas/:id - Get drama detail
app.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const drama = getActiveDrama(id)
  if (!drama) return notFound(c, '剧本不存在')
  const governanceMode = c.req.query('governance') || 'full'
  if (!['none', 'summary', 'full'].includes(governanceMode)) {
    return badRequest(c, 'governance must be one of none, summary, full')
  }

  const eps = await db.select().from(schema.episodes)
    .where(eq(schema.episodes.dramaId, id))
  const activeEpisodes = eps.filter((ep) => !ep.deletedAt).sort((a, b) => a.episodeNumber - b.episodeNumber)
  const chars = listCanonicalDramaAssets({ dramaId: id, kind: 'character' })
  const scns = listCanonicalDramaAssets({ dramaId: id, kind: 'scene' })
  const prps = listCanonicalDramaAssets({ dramaId: id, kind: 'prop' })

  const enrichedEpisodes = activeEpisodes.map((ep) => {
    const base = toSnakeCase(ep)
    if (governanceMode === 'none') return base
    return {
      ...base,
      governance: governanceMode === 'summary'
        ? buildEpisodeGovernanceSummary(ep.id)
        : buildEpisodeGovernanceSnapshot(ep.id),
    }
  })

  return success(c, {
    ...toSnakeCase(drama),
    tags: drama.tags ? JSON.parse(drama.tags) : [],
    split_preview: parseStoredSplitPreview(drama.splitPreview),
    progress_overview: buildDramaProgressOverview(id, { includeQueueSummary: governanceMode === 'full' }),
    episodes: enrichedEpisodes,
    characters: toSnakeCaseArray(chars),
    scenes: toSnakeCaseArray(scns),
    props: toSnakeCaseArray(prps),
  })
})

// POST /dramas/:id/run-pipeline - enqueue all non-completed episodes for ordered execution
app.post('/:id/run-pipeline', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const drama = getActiveDrama(dramaId)
  if (!drama) return notFound(c, '剧本不存在')

  const episodes = db.select().from(schema.episodes)
    .where(and(
      eq(schema.episodes.dramaId, dramaId),
      isNull(schema.episodes.deletedAt),
    ))
    .orderBy(schema.episodes.episodeNumber)
    .all()

  if (!episodes.length) return badRequest(c, '当前项目没有可执行的剧集')

  const snapshots = episodes
    .filter((episode) => episode.status !== 'completed' && (hasImportedRawContent(episode) || hasFormattedScript(episode)))
    .map((episode) => enqueueEpisodePipeline(episode.id))
    .filter(hasActivePipelineQueue)

  if (!snapshots.length) return badRequest(c, '当前项目没有可执行的已导入剧集')

  kickDramaQueueProcessor(dramaId)

  return success(c, {
    drama_id: dramaId,
    enqueued_count: snapshots.length,
    episodes: snapshots,
  })
})

// POST /dramas/:id/stop-pipeline - cancel current drama queue
app.post('/:id/stop-pipeline', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const drama = getActiveDrama(dramaId)
  if (!drama) return notFound(c, '剧本不存在')

  const result = stopDramaPipeline(dramaId, 'Stopped from drama detail')
  if (!result.cancelled_count) return badRequest(c, '当前项目没有正在排队或执行的任务')
  return success(c, result)
})

// PUT /dramas/:id - Update drama
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const drama = getActiveDrama(id)
  if (!drama) return notFound(c, '剧本不存在')
  const updates: Record<string, any> = { updatedAt: now() }
  if (body.title !== undefined) updates.title = body.title
  if (body.description !== undefined) updates.description = body.description
  if (body.genre !== undefined) updates.genre = body.genre
  if (body.style !== undefined) updates.style = body.style
  if (body.status !== undefined) updates.status = body.status
  if (body.language !== undefined) updates.language = normalizeProjectLanguage(body.language)
  if (body.tags !== undefined) updates.tags = JSON.stringify(body.tags)
  if (body.metadata !== undefined) updates.metadata = body.metadata
  if (body.full_script_content !== undefined) updates.fullScriptContent = body.full_script_content
  if (body.full_script_source_name !== undefined) updates.fullScriptSourceName = body.full_script_source_name
  if (body.full_script_source_path !== undefined) updates.fullScriptSourcePath = body.full_script_source_path
  if (body.full_script_source_type !== undefined) updates.fullScriptSourceType = body.full_script_source_type
  if (body.split_status !== undefined) updates.splitStatus = body.split_status
  if (body.split_error_message !== undefined) updates.splitErrorMessage = body.split_error_message
  db.update(schema.dramas).set(updates).where(eq(schema.dramas.id, id)).run()
  return success(c)
})

// DELETE /dramas/:id - Soft delete
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const drama = getActiveDrama(id)
  if (!drama) return notFound(c, '剧本不存在')
  stopDramaPipeline(id, 'Project deleted')
  db.update(schema.dramas).set({ deletedAt: now(), updatedAt: now() }).where(eq(schema.dramas.id, id)).run()
  return success(c)
})

// PUT /dramas/:id/characters - Save characters
app.put('/:id/characters', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const drama = getActiveDrama(dramaId)
  if (!drama) return notFound(c, '剧本不存在')
  const body = await c.req.json()
  const chars = body.characters || []
  for (const char of chars) {
    if (!char.id) continue
    const requestedId = Number(char.id)
    const [current] = db.select().from(schema.characters).where(eq(schema.characters.id, requestedId)).all()
    if (!current || current.deletedAt) return badRequest(c, '角色不存在')
    if (current.dramaId !== dramaId) return badRequest(c, '角色不属于当前项目')
  }

  const visuallyChangedCharacterIds: number[] = []
  const voiceChangedCharacterIds: number[] = []
  try {
    db.transaction((tx) => {
      for (const char of chars) {
        if (char.id) {
          const requestedId = Number(char.id)
          const [current] = tx.select().from(schema.characters).where(eq(schema.characters.id, requestedId)).all()
          const characterId = current
            ? canonicalizeLegacyAssetId({ dramaId: current.dramaId, kind: 'character', assetId: requestedId })
            : requestedId
          const [target] = tx.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
          if (!target || target.deletedAt) throw new Error('角色不存在')
          const updates = buildCharacterUpdates(char)
          const visualChanged = inputChanged(updates, target as any, [
            { inputKey: 'description', targetKey: 'description' },
            { inputKey: 'appearance', targetKey: 'appearance' },
            { inputKey: 'personality', targetKey: 'personality' },
            { inputKey: 'imageUrl', targetKey: 'imageUrl' },
            { inputKey: 'localPath', targetKey: 'localPath' },
          ])
          const voiceChanged = inputChanged(updates, target as any, [
            { inputKey: 'voiceStyle', targetKey: 'voiceStyle' },
            { inputKey: 'voiceProvider', targetKey: 'voiceProvider' },
          ])
          if (hasOwn(updates, 'voiceStyle')) {
            updates.voiceSampleUrl = null
          }
          updateCanonicalCharacterAsset({
            executor: tx,
            characterId,
            fields: {
              name: updates.name,
              role: updates.role,
              description: updates.description,
              appearance: updates.appearance,
              personality: updates.personality,
              voiceStyle: updates.voiceStyle,
              voiceProvider: updates.voiceProvider,
              voiceSampleUrl: updates.voiceSampleUrl,
              imageUrl: updates.imageUrl,
              localPath: updates.localPath,
              isGlobal: updates.isGlobal,
              source: 'drama_batch_save',
            },
          })
          if (visualChanged) visuallyChangedCharacterIds.push(characterId)
          if (voiceChanged) voiceChangedCharacterIds.push(characterId)
        } else {
          const newCharacter = buildCharacterUpdates(stripImmutableCharacterFields(char))
          if (!String(newCharacter.name || '').trim()) throw new Error('角色名称不能为空')
          createCanonicalCharacterAsset({
            executor: tx,
            dramaId,
            name: String(newCharacter.name).trim(),
            role: newCharacter.role || '',
            description: newCharacter.description || '',
            appearance: newCharacter.appearance || '',
            personality: newCharacter.personality || '',
            voiceStyle: newCharacter.voiceStyle ?? '',
            voiceProvider: newCharacter.voiceProvider ?? '',
            imageUrl: newCharacter.imageUrl ?? null,
            localPath: newCharacter.localPath ?? null,
            isGlobal: !!newCharacter.isGlobal,
            isCustom: true,
            source: 'drama_batch_save',
          })
        }
      }
    })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
  if (visuallyChangedCharacterIds.length) {
    invalidateCurrentVisualOutputsForDramaAssets({
      dramaId,
      kind: 'character',
      assetIds: visuallyChangedCharacterIds,
      reason: 'Drama character batch save changed visual references; downstream outputs invalidated',
    })
  }
  if (voiceChangedCharacterIds.length) {
    invalidateCurrentDubbingForDramaCharacters({
      dramaId,
      characterIds: voiceChangedCharacterIds,
      reason: 'Drama character batch save changed voices; dubbing outputs invalidated',
    })
  }
  return success(c)
})

export default app
