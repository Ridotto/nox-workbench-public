/**
 * 分镜拆解 Agent 工具
 * 工厂函数模式 — 注入 episodeId + dramaId
 */
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { db, schema } from '../../db/index.js'
import { and, eq } from 'drizzle-orm'
import { now } from '../../utils/response.js'
import { logTaskProgress, logTaskSuccess } from '../../utils/task-logger.js'
import { invalidateStoryboardOutputs } from '../../services/pipeline-governance.js'
import {
  canonicalizeStoryboardBindings,
  episodeAllowsCanonicalAssetId,
  listCanonicalEpisodeAssets,
} from '../../services/asset-library-read-bridge.js'
import {
  ensureEpisodeStoryboardVersion,
  getEpisodeStoryboardVersion,
  listStoryboardsForVersion,
  requireUnlockedEpisodeStoryboardVersion,
  requireStoryboardsInActiveVersion,
  syncEpisodeMergedVideoUrl,
} from '../../services/storyboard-versions.js'
import { buildStoryboardDurationInstruction, normalizeStoryboardDuration } from '../../services/video-capabilities.js'
import { archiveEpisodeStoryboardVersionVideoMerges } from '../../services/video-artifacts.js'
import { getActiveEpisode } from '../../services/production-guards.js'
import { setCanonicalStoryboardAssets } from '../../services/canonical-asset-service.js'
import { markEpisodeStoryboardVersionSegmentsOutdated } from '../../services/segment-arrangement-validity.js'
import { buildReferenceAliases } from '../../services/prompt-reference-parser.js'
import { getSceneReferenceName, sceneReferenceMatches } from '../../services/scene-reference.js'

function listStoryboardCharacterIds(storyboardId: number) {
  return db.select().from(schema.storyboardCharacters)
    .where(eq(schema.storyboardCharacters.storyboardId, storyboardId)).all()
    .map(link => link.characterId)
}

function listStoryboardPropIds(storyboardId: number) {
  return db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, storyboardId)).all()
    .map(link => link.propId)
}

function normalizeStoryboardBindings(
  episodeId: number,
  dramaId: number,
  sceneId: number | null | undefined,
  characterIds: number[] | undefined,
  propIds: number[] | undefined,
) {
  if (sceneId != null && !episodeAllowsCanonicalAssetId({ episodeId, kind: 'scene', assetId: sceneId })) {
    throw new Error(`scene_id ${sceneId} 不属于当前集`)
  }

  const invalidCharacterIds = (characterIds || []).filter(id => (
    !episodeAllowsCanonicalAssetId({
      episodeId,
      kind: 'character',
      assetId: id,
    })
  ))
  if (invalidCharacterIds.length) {
    throw new Error(`character_ids 不属于当前集: ${invalidCharacterIds.join(', ')}`)
  }

  const invalidPropIds = (propIds || []).filter(id => (
    !episodeAllowsCanonicalAssetId({
      episodeId,
      kind: 'prop',
      assetId: id,
    })
  ))
  if (invalidPropIds.length) {
    throw new Error(`prop_ids 不属于当前集: ${invalidPropIds.join(', ')}`)
  }

  return canonicalizeStoryboardBindings({
    dramaId,
    sceneId,
    characterIds,
    propIds,
  })
}

export const storyboardToolItemSchema = z.object({
  shot_number: z.number(),
  title: z.string().optional(),
  shot_type: z.string().optional(),
  angle: z.string().optional(),
  movement: z.string().optional(),
  location: z.string().optional(),
  time: z.string().optional(),
  action: z.string().optional(),
  dialogue: z.string().optional(),
  description: z.string().optional(),
  result: z.string().optional(),
  atmosphere: z.string().optional(),
  image_prompt: z.string().optional(),
  video_prompt: z.string().optional(),
  bgm_prompt: z.string().optional(),
  sound_effect: z.string().optional(),
  duration: z.number().optional(),
  scene_id: z.number().nullable().optional(),
  character_ids: z.array(z.number()).optional(),
  prop_ids: z.array(z.number()).optional(),
})

export const storyboardToolInputSchema = z.object({
  storyboards: z.array(storyboardToolItemSchema),
})

export type StoryboardToolItem = z.infer<typeof storyboardToolItemSchema>

type StoryboardBindingValidationMode = 'strict' | 'tolerant'

export type StoryboardBindingWarnings = {
  dropped_scene_ids: number[]
  dropped_character_ids: number[]
  dropped_prop_ids: number[]
  autofilled_scene_ids: number[]
  autofilled_character_ids: number[]
  autofilled_prop_ids: number[]
}

type StoryboardBindingResolution = {
  sceneId: number | null
  characterIds: number[]
  propIds: number[]
  warnings: StoryboardBindingWarnings
}

export type StoryboardPersistencePreview = {
  storyboardVersionId: number
  generatedCount: number
  preparedStoryboards: Array<{
    storyboard: StoryboardToolItem
    bindings: StoryboardBindingResolution
    duration: number
  }>
  storyboardsTotal: number
  shotsWithSceneBinding: number
  shotsWithCharacterBindings: number
  shotsWithPropBindings: number
}

export function createEmptyBindingWarnings(): StoryboardBindingWarnings {
  return {
    dropped_scene_ids: [],
    dropped_character_ids: [],
    dropped_prop_ids: [],
    autofilled_scene_ids: [],
    autofilled_character_ids: [],
    autofilled_prop_ids: [],
  }
}

function uniqPositiveIds(values: Array<number | null | undefined>) {
  return [...new Set(values.map(value => Number(value)).filter(value => Number.isFinite(value) && value > 0))]
}

export function mergeBindingWarnings(target: StoryboardBindingWarnings, next: StoryboardBindingWarnings) {
  target.dropped_scene_ids = uniqPositiveIds([...target.dropped_scene_ids, ...next.dropped_scene_ids])
  target.dropped_character_ids = uniqPositiveIds([...target.dropped_character_ids, ...next.dropped_character_ids])
  target.dropped_prop_ids = uniqPositiveIds([...target.dropped_prop_ids, ...next.dropped_prop_ids])
  target.autofilled_scene_ids = uniqPositiveIds([...target.autofilled_scene_ids, ...(next.autofilled_scene_ids || [])])
  target.autofilled_character_ids = uniqPositiveIds([...target.autofilled_character_ids, ...(next.autofilled_character_ids || [])])
  target.autofilled_prop_ids = uniqPositiveIds([...target.autofilled_prop_ids, ...(next.autofilled_prop_ids || [])])
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

const STORYBOARD_MIN_TOTAL_DURATION_SECONDS = 60
const STORYBOARD_DEFAULT_PREFERRED_MAX_DURATION_SECONDS = 82
const STORYBOARD_MAX_USER_TARGET_DURATION_SECONDS = 180
const LEGACY_MINUTE_LIKE_MAX = 5

function sumStoryboardDurations(rows: Array<{ duration?: number | null }>) {
  return rows.reduce((sum, row) => sum + Math.max(0, Number(row?.duration || 0) || 0), 0)
}

function resolveStoryboardPreferredMaxDuration(options: {
  storyboardTargetDuration?: unknown
  episodeDuration?: unknown
  sourceStoryboardTotalDuration?: number
  existingStoryboardTotalDuration?: number
}) {
  const storyboardTargetDuration = Number(options.storyboardTargetDuration || 0) || 0
  const rawEpisodeDuration = Number(options.episodeDuration || 0) || 0
  const sourceStoryboardTotalDuration = Math.max(0, Number(options.sourceStoryboardTotalDuration || 0) || 0)
  const existingStoryboardTotalDuration = Math.max(0, Number(options.existingStoryboardTotalDuration || 0) || 0)

  if (
    storyboardTargetDuration >= STORYBOARD_MIN_TOTAL_DURATION_SECONDS
    && storyboardTargetDuration <= STORYBOARD_MAX_USER_TARGET_DURATION_SECONDS
  ) {
    return {
      preferredMaxDuration: Math.round(storyboardTargetDuration),
      source: 'storyboard_target_duration',
    } as const
  }

  if (rawEpisodeDuration >= STORYBOARD_MIN_TOTAL_DURATION_SECONDS) {
    return {
      preferredMaxDuration: rawEpisodeDuration,
      source: 'episode',
    } as const
  }

  if (sourceStoryboardTotalDuration >= STORYBOARD_MIN_TOTAL_DURATION_SECONDS) {
    return {
      preferredMaxDuration: sourceStoryboardTotalDuration,
      source: 'source_storyboards',
    } as const
  }

  if (existingStoryboardTotalDuration >= STORYBOARD_MIN_TOTAL_DURATION_SECONDS) {
    return {
      preferredMaxDuration: existingStoryboardTotalDuration,
      source: 'existing_storyboards',
    } as const
  }

  return {
    preferredMaxDuration: STORYBOARD_DEFAULT_PREFERRED_MAX_DURATION_SECONDS,
    source: rawEpisodeDuration > 0 && rawEpisodeDuration <= LEGACY_MINUTE_LIKE_MAX
      ? 'default_short_drama_fallback'
      : 'default',
  } as const
}

function normalizeMatchText(value: unknown) {
  return compact(value).toLowerCase().replace(/[\s·・\-_/（）()【】\[\]{}"'“”‘’、，。！？!?；;：:,.]/g, '')
}

function storyboardAssetText(storyboard: StoryboardToolItem) {
  return [
    storyboard.title,
    storyboard.location,
    storyboard.time,
    storyboard.action,
    storyboard.dialogue,
    storyboard.description,
    storyboard.result,
    storyboard.image_prompt,
    storyboard.video_prompt,
  ].map(compact).filter(Boolean).join('\n')
}

function uniqueId(values: number[]) {
  const unique = uniqPositiveIds(values)
  return unique.length === 1 ? unique[0] : null
}

function aliasesForReferenceName(name: string) {
  return buildReferenceAliases(name).map(normalizeMatchText).filter(Boolean)
}

function assetMentioned(textKey: string, names: string[]) {
  return names.some(name => {
    const normalized = normalizeMatchText(name)
    return normalized && textKey.includes(normalized)
  })
}

function inferSceneId(storyboard: StoryboardToolItem, scenes: any[]) {
  const location = compact(storyboard.location)
  const time = compact(storyboard.time)
  if (location) {
    const explicit = scenes
      .filter(scene => sceneReferenceMatches(scene, { location, time }))
      .map(scene => Number(scene.id || 0))
    const explicitId = uniqueId(explicit)
    if (explicitId) return explicitId
  }

  const textKey = normalizeMatchText(storyboardAssetText(storyboard))
  if (!textKey) return null
  const matched = scenes
    .filter((scene) => {
      const referenceName = getSceneReferenceName(scene)
      const names = [
        referenceName,
        scene.location,
        scene.time ? `${scene.location}（${scene.time}）` : '',
      ]
      return assetMentioned(textKey, names)
    })
    .map(scene => Number(scene.id || 0))
  return uniqueId(matched)
}

function inferAssetIds(storyboard: StoryboardToolItem, assets: any[], nameKey: 'name') {
  const textKey = normalizeMatchText(storyboardAssetText(storyboard))
  if (!textKey) return []
  return uniqPositiveIds(assets
    .filter((asset) => {
      const name = compact(asset?.[nameKey])
      if (!name) return false
      return assetMentioned(textKey, [name, ...aliasesForReferenceName(name)])
    })
    .map(asset => Number(asset.id || 0)))
}

function inferStoryboardBindings(
  storyboard: StoryboardToolItem,
  assets: { scenes: any[]; characters: any[]; props: any[] },
) {
  return {
    sceneId: storyboard.scene_id == null ? inferSceneId(storyboard, assets.scenes) : null,
    characterIds: (storyboard.character_ids || []).length ? [] : inferAssetIds(storyboard, assets.characters, 'name'),
    propIds: (storyboard.prop_ids || []).length ? [] : inferAssetIds(storyboard, assets.props, 'name'),
  }
}

function resolveStoryboardBindings(
  episodeId: number,
  dramaId: number,
  sceneId: number | null | undefined,
  characterIds: number[] | undefined,
  propIds: number[] | undefined,
  mode: StoryboardBindingValidationMode = 'strict',
): StoryboardBindingResolution {
  const warnings = createEmptyBindingWarnings()

  const nextSceneId = sceneId == null ? null : Number(sceneId)
  const nextCharacterIds = uniqPositiveIds(characterIds || [])
  const nextPropIds = uniqPositiveIds(propIds || [])

  const validSceneId = nextSceneId != null && episodeAllowsCanonicalAssetId({ episodeId, kind: 'scene', assetId: nextSceneId })
    ? nextSceneId
    : null
  if (nextSceneId != null && !validSceneId) {
    if (mode === 'strict') throw new Error(`scene_id ${nextSceneId} 不属于当前集`)
    warnings.dropped_scene_ids.push(nextSceneId)
  }

  const invalidCharacterIds = nextCharacterIds.filter(id => !episodeAllowsCanonicalAssetId({
    episodeId,
    kind: 'character',
    assetId: id,
  }))
  if (invalidCharacterIds.length && mode === 'strict') {
    throw new Error(`character_ids 不属于当前集: ${invalidCharacterIds.join(', ')}`)
  }
  if (invalidCharacterIds.length) warnings.dropped_character_ids.push(...invalidCharacterIds)
  const validCharacterIds = nextCharacterIds.filter(id => !invalidCharacterIds.includes(id))

  const invalidPropIds = nextPropIds.filter(id => !episodeAllowsCanonicalAssetId({
    episodeId,
    kind: 'prop',
    assetId: id,
  }))
  if (invalidPropIds.length && mode === 'strict') {
    throw new Error(`prop_ids 不属于当前集: ${invalidPropIds.join(', ')}`)
  }
  if (invalidPropIds.length) warnings.dropped_prop_ids.push(...invalidPropIds)
  const validPropIds = nextPropIds.filter(id => !invalidPropIds.includes(id))

  const normalized = canonicalizeStoryboardBindings({
    dramaId,
    sceneId: validSceneId,
    characterIds: validCharacterIds,
    propIds: validPropIds,
  })

  return {
    sceneId: normalized.sceneId,
    characterIds: normalized.characterIds,
    propIds: normalized.propIds,
    warnings: {
      dropped_scene_ids: uniqPositiveIds(warnings.dropped_scene_ids),
      dropped_character_ids: uniqPositiveIds(warnings.dropped_character_ids),
      dropped_prop_ids: uniqPositiveIds(warnings.dropped_prop_ids),
      autofilled_scene_ids: uniqPositiveIds(warnings.autofilled_scene_ids),
      autofilled_character_ids: uniqPositiveIds(warnings.autofilled_character_ids),
      autofilled_prop_ids: uniqPositiveIds(warnings.autofilled_prop_ids),
    },
  }
}

export function buildStoryboardContextPayload(
  episodeId: number,
  dramaId: number,
  options?: {
    storyboardVersionId?: number | null
    sourceStoryboardVersionId?: number | null
    storyboardTargetDurationSeconds?: number | null
  },
) {
  const ep = getActiveEpisode(episodeId)
  if (!ep || ep.dramaId !== dramaId) return { error: 'Episode not found' as const }
  const script = ep.scriptContent || ep.content
  if (!script) return { error: 'Episode has no script' as const }

  const episodeCharacters = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
  const episodeScenes = listCanonicalEpisodeAssets({ episodeId, kind: 'scene' })
  const episodeProps = listCanonicalEpisodeAssets({ episodeId, kind: 'prop' })
  const chars = episodeCharacters
  const scns = episodeScenes
  const props = episodeProps
  const targetVersion = ensureEpisodeStoryboardVersion(episodeId, options?.storyboardVersionId ?? null)
  const sourceVersion = options?.sourceStoryboardVersionId == null
    ? null
    : getEpisodeStoryboardVersion(episodeId, options.sourceStoryboardVersionId)
  const existingStoryboards = listStoryboardsForVersion(episodeId, targetVersion.id)
  const sourceVersionStoryboards = sourceVersion
    ? listStoryboardsForVersion(episodeId, sourceVersion.id)
    : []
  const durationTarget = resolveStoryboardPreferredMaxDuration({
    storyboardTargetDuration: options?.storyboardTargetDurationSeconds,
    episodeDuration: ep.duration,
    sourceStoryboardTotalDuration: sumStoryboardDurations(sourceVersionStoryboards),
    existingStoryboardTotalDuration: sumStoryboardDurations(existingStoryboards),
  })

  const characters = chars
    .filter(c => !c.deletedAt)
    .map(c => ({
      id: c.id,
      name: c.name,
      role: c.role || '',
      description: c.description || '',
      appearance: c.appearance || '',
      personality: c.personality || '',
      voice_style: c.voiceStyle || '',
      image_url: c.imageUrl || '',
      reference_images: c.referenceImages || '',
    }))

  const scenes = scns
    .filter(s => !s.deletedAt)
    .map(s => ({
      id: s.id,
      location: s.location,
      time: s.time,
      prompt: s.prompt || '',
      image_url: s.imageUrl || '',
      storyboard_count: s.storyboardCount || 0,
    }))

  const projectProps = props
    .filter(p => !p.deletedAt)
    .map(p => ({
      id: p.id,
      name: p.name,
      type: p.type || '',
      description: p.description || '',
      prompt: p.prompt || '',
      image_url: p.imageUrl || '',
    }))

  return {
    episode: {
      id: ep.id,
      title: ep.title,
      episode_number: ep.episodeNumber,
      description: ep.description || '',
      minimum_duration: STORYBOARD_MIN_TOTAL_DURATION_SECONDS,
      preferred_max_duration: durationTarget.preferredMaxDuration,
      preferred_max_duration_source: durationTarget.source,
    },
    storyboard_version: {
      id: targetVersion.id,
      version_number: targetVersion.versionNumber,
      label: targetVersion.label,
    },
    source_storyboard_version: sourceVersion
      ? {
          id: sourceVersion.id,
          version_number: sourceVersion.versionNumber,
          label: sourceVersion.label,
          rebreak_instruction: sourceVersion.rebreakInstruction || '',
        }
      : null,
    script,
    characters,
    scenes,
    props: projectProps,
    existing_storyboards: existingStoryboards
      .filter(sb => !sb.deletedAt)
      .map((sb) => {
        const normalized = canonicalizeStoryboardBindings({
          dramaId,
          sceneId: sb.sceneId,
          characterIds: listStoryboardCharacterIds(sb.id),
          propIds: listStoryboardPropIds(sb.id),
        })
        return {
          id: sb.id,
          shot_number: sb.storyboardNumber,
          title: sb.title || '',
          scene_id: normalized.sceneId,
          character_ids: normalized.characterIds,
          prop_ids: normalized.propIds,
          shot_type: sb.shotType || '',
          duration: sb.duration || 0,
        }
      }),
    source_version_storyboards: sourceVersionStoryboards
      .filter(sb => !sb.deletedAt)
      .map((sb) => {
        const normalized = canonicalizeStoryboardBindings({
          dramaId,
          sceneId: sb.sceneId,
          characterIds: listStoryboardCharacterIds(sb.id),
          propIds: listStoryboardPropIds(sb.id),
        })
        return {
          id: sb.id,
          shot_number: sb.storyboardNumber,
          title: sb.title || '',
          scene_id: normalized.sceneId,
          character_ids: normalized.characterIds,
          prop_ids: normalized.propIds,
          shot_type: sb.shotType || '',
          duration: sb.duration || 0,
          description: sb.description || '',
          action: sb.action || '',
          dialogue: sb.dialogue || '',
        }
      }),
  }
}

export function persistStoryboardsForVersion(options: {
  episodeId: number
  dramaId: number
  storyboardVersionId?: number | null
  storyboards: StoryboardToolItem[]
  bindingValidationMode?: StoryboardBindingValidationMode
  bindingWarnings?: StoryboardBindingWarnings
  beforeCommit?: (preview: StoryboardPersistencePreview) => void
}) {
  const episode = getActiveEpisode(options.episodeId)
  if (!episode || episode.dramaId !== options.dramaId) throw new Error('Episode not found')
  const payload = storyboardToolInputSchema.parse({ storyboards: options.storyboards })
  if (!payload.storyboards.length) throw new Error('AI 分镜拆解没有生成任何镜头，请重试')
  const targetVersion = ensureEpisodeStoryboardVersion(options.episodeId, options.storyboardVersionId ?? null)
  requireUnlockedEpisodeStoryboardVersion(options.episodeId, targetVersion.id)
  const ts = now()
  const bindingMode = options.bindingValidationMode || 'strict'
  const bindingWarnings = options.bindingWarnings || createEmptyBindingWarnings()
  const currentAssets = {
    scenes: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'scene' }).filter(item => !item.deletedAt),
    characters: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'character' }).filter(item => !item.deletedAt),
    props: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'prop' }).filter(item => !item.deletedAt),
  }
  const preparedStoryboards = payload.storyboards.map((sb) => {
    const inferred = inferStoryboardBindings(sb, currentAssets)
    const sceneId = sb.scene_id ?? inferred.sceneId
    const characterIds = (sb.character_ids || []).length ? sb.character_ids : inferred.characterIds
    const propIds = (sb.prop_ids || []).length ? sb.prop_ids : inferred.propIds
    if (sb.scene_id == null && inferred.sceneId) bindingWarnings.autofilled_scene_ids.push(inferred.sceneId)
    if (!(sb.character_ids || []).length && inferred.characterIds.length) {
      bindingWarnings.autofilled_character_ids.push(...inferred.characterIds)
    }
    if (!(sb.prop_ids || []).length && inferred.propIds.length) {
      bindingWarnings.autofilled_prop_ids.push(...inferred.propIds)
    }
    const bindings = resolveStoryboardBindings(
      options.episodeId,
      options.dramaId,
      sceneId,
      characterIds,
      propIds,
      bindingMode,
    )
    mergeBindingWarnings(bindingWarnings, bindings.warnings)
    return {
      storyboard: sb,
      bindings,
      duration: normalizeStoryboardDuration(options.episodeId, sb.duration, 10),
    }
  })
  const sceneBoundCount = preparedStoryboards.filter(item => item.bindings.sceneId != null).length
  if (currentAssets.scenes.length > 0 && preparedStoryboards.length >= 8 && sceneBoundCount <= 1) {
    throw new Error(`AI 分镜拆解场景绑定明显不足：${sceneBoundCount}/${preparedStoryboards.length} 个镜头绑定场景，请重试`)
  }
  options.beforeCommit?.({
    storyboardVersionId: targetVersion.id,
    generatedCount: payload.storyboards.length,
    preparedStoryboards,
    storyboardsTotal: preparedStoryboards.length,
    shotsWithSceneBinding: sceneBoundCount,
    shotsWithCharacterBindings: preparedStoryboards.filter(item => item.bindings.characterIds.length > 0).length,
    shotsWithPropBindings: preparedStoryboards.filter(item => item.bindings.propIds.length > 0).length,
  })

  logTaskProgress('StoryboardTool', 'save-begin', {
    episodeId: options.episodeId,
    dramaId: options.dramaId,
    storyboardVersionId: targetVersion.id,
    count: payload.storyboards.length,
    shotNumbers: payload.storyboards.map(sb => sb.shot_number).join(','),
    bindingValidationMode: bindingMode,
  })
  const totalDuration = db.transaction((tx) => {
    const existingStoryboardIds = tx.select().from(schema.storyboards)
      .where(and(
        eq(schema.storyboards.episodeId, options.episodeId),
        eq(schema.storyboards.storyboardVersionId, targetVersion.id),
      )).all()
      .map(sb => sb.id)
    for (const storyboardId of existingStoryboardIds) {
      setCanonicalStoryboardAssets({
        executor: tx,
        storyboardId,
        sceneId: null,
        characterIds: [],
        propIds: [],
        source: 'storyboard_regeneration',
      })
    }
    markEpisodeStoryboardVersionSegmentsOutdated({
      executor: tx,
      episodeId: options.episodeId,
      storyboardVersionId: targetVersion.id,
    })
    tx.delete(schema.storyboards)
      .where(and(
        eq(schema.storyboards.episodeId, options.episodeId),
        eq(schema.storyboards.storyboardVersionId, targetVersion.id),
      )).run()

    let nextTotalDuration = 0
    for (const { storyboard: sb, bindings, duration } of preparedStoryboards) {
      const res = tx.insert(schema.storyboards).values({
        episodeId: options.episodeId,
        storyboardVersionId: targetVersion.id,
        storyboardNumber: sb.shot_number,
        title: sb.title,
        shotType: sb.shot_type,
        angle: sb.angle,
        movement: sb.movement,
        location: sb.location,
        time: sb.time,
        action: sb.action,
        dialogue: sb.dialogue,
        description: sb.description,
        result: sb.result,
        atmosphere: sb.atmosphere,
        imagePrompt: sb.image_prompt,
        videoPrompt: sb.video_prompt,
        bgmPrompt: sb.bgm_prompt,
        soundEffect: sb.sound_effect,
        sceneId: bindings.sceneId,
        duration,
        createdAt: ts,
        updatedAt: ts,
      }).run()
      const storyboardId = Number(res.lastInsertRowid)
      setCanonicalStoryboardAssets({
        executor: tx,
        storyboardId,
        sceneId: bindings.sceneId,
        characterIds: bindings.characterIds,
        propIds: bindings.propIds,
        source: 'storyboard_agent_save',
      })
      nextTotalDuration += duration
    }
    return nextTotalDuration
  })
  archiveEpisodeStoryboardVersionVideoMerges(options.episodeId, targetVersion.id)
  syncEpisodeMergedVideoUrl(options.episodeId)

  logTaskSuccess('StoryboardTool', 'save-complete', {
    episodeId: options.episodeId,
    storyboardVersionId: targetVersion.id,
    count: payload.storyboards.length,
    totalDuration,
    droppedSceneIds: bindingWarnings.dropped_scene_ids.join(','),
    droppedCharacterIds: bindingWarnings.dropped_character_ids.join(','),
    droppedPropIds: bindingWarnings.dropped_prop_ids.join(','),
    autofilledSceneIds: bindingWarnings.autofilled_scene_ids.join(','),
    autofilledCharacterIds: bindingWarnings.autofilled_character_ids.join(','),
    autofilledPropIds: bindingWarnings.autofilled_prop_ids.join(','),
  })
  return {
    message: `Saved ${payload.storyboards.length} storyboards`,
    count: payload.storyboards.length,
    total_duration: totalDuration,
    storyboard_version_id: targetVersion.id,
    binding_warnings: bindingWarnings,
  }
}

export function createStoryboardTools(
  episodeId: number,
  dramaId: number,
  options?: {
    storyboardVersionId?: number | null
    sourceStoryboardVersionId?: number | null
    toolScope?: 'break' | 'refine'
  },
) {
  const durationInstruction = buildStoryboardDurationInstruction(episodeId)

  function getActiveScopedEpisode() {
    const episode = getActiveEpisode(episodeId)
    return episode && episode.dramaId === dramaId ? episode : null
  }

  function resolveTargetVersion() {
    return ensureEpisodeStoryboardVersion(episodeId, options?.storyboardVersionId ?? null)
  }

  function resolveSourceVersion() {
    if (options?.sourceStoryboardVersionId == null) return null
    return getEpisodeStoryboardVersion(episodeId, options.sourceStoryboardVersionId)
  }

  const readStoryboardContext = createTool({
    id: 'read_storyboard_context',
    description: 'Read the screenplay, characters, and scenes for storyboard breakdown.',
    inputSchema: z.object({}),
    execute: async () => {
      const payload = buildStoryboardContextPayload(episodeId, dramaId, {
        storyboardVersionId: options?.storyboardVersionId,
        sourceStoryboardVersionId: options?.sourceStoryboardVersionId,
      })
      if ('error' in payload) return payload
      logTaskSuccess('StoryboardTool', 'read-context', {
        episodeId,
        dramaId,
        storyboardVersionId: payload.storyboard_version.id,
        sourceStoryboardVersionId: payload.source_storyboard_version?.id,
        characters: payload.characters.length,
        scenes: payload.scenes.length,
        props: payload.props.length,
        existingStoryboards: payload.existing_storyboards.length,
        scriptLength: payload.script.length,
      })
      return payload
    },
  })

  const saveStoryboards = createTool({
    id: 'save_storyboards',
    description: `Save generated storyboards. Replaces all existing storyboards for this episode. ${durationInstruction}`,
    inputSchema: storyboardToolInputSchema,
    execute: async ({ storyboards }) => {
      if (!getActiveScopedEpisode()) return { error: 'Episode not found' }
      return persistStoryboardsForVersion({
        episodeId,
        dramaId,
        storyboardVersionId: options?.storyboardVersionId,
        storyboards,
      })
    },
  })

  const updateStoryboard = createTool({
    id: 'update_storyboard',
    description: `Update a specific storyboard shot. ${durationInstruction}`,
    inputSchema: z.object({
      storyboard_id: z.number(),
      title: z.string().optional(),
      shot_type: z.string().optional(),
      angle: z.string().optional(),
      movement: z.string().optional(),
      location: z.string().optional(),
      time: z.string().optional(),
      action: z.string().optional(),
      result: z.string().optional(),
      atmosphere: z.string().optional(),
      image_prompt: z.string().optional(),
      video_prompt: z.string().optional(),
      bgm_prompt: z.string().optional(),
      sound_effect: z.string().optional(),
      description: z.string().optional(),
      dialogue: z.string().optional(),
      scene_id: z.number().nullable().optional(),
      character_ids: z.array(z.number()).optional(),
      prop_ids: z.array(z.number()).optional(),
      duration: z.number().optional().describe(durationInstruction),
    }),
    execute: async ({ storyboard_id, ...fields }) => {
      if (!getActiveScopedEpisode()) return { error: 'Episode not found' }
      const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboard_id)).all()
      if (!storyboard) return { error: `Storyboard ${storyboard_id} not found` }
      if (storyboard.episodeId !== episodeId) {
        return { error: `Storyboard ${storyboard_id} 不属于当前集` }
      }
      try {
        requireStoryboardsInActiveVersion([storyboard_id])
      } catch (error: any) {
        return { error: error?.message || '历史分镜版本为只读' }
      }
      const targetVersion = options?.storyboardVersionId != null
        ? getEpisodeStoryboardVersion(episodeId, options.storyboardVersionId)
        : null
      if (targetVersion && storyboard.storyboardVersionId !== targetVersion.id) {
        return { error: `Storyboard ${storyboard_id} 不属于当前分镜版本 ${targetVersion.label}` }
      }
      logTaskProgress('StoryboardTool', 'update-begin', {
        episodeId,
        storyboardVersionId: storyboard.storyboardVersionId,
        storyboardId: storyboard_id,
        fields: Object.keys(fields),
      })

      const bindings = normalizeStoryboardBindings(
        episodeId,
        dramaId,
        'scene_id' in fields ? fields.scene_id : storyboard.sceneId,
        'character_ids' in fields
          ? fields.character_ids
          : listStoryboardCharacterIds(storyboard_id),
        'prop_ids' in fields
          ? fields.prop_ids
          : listStoryboardPropIds(storyboard_id),
      )

      const updates: Record<string, any> = { updatedAt: now() }
      if ('title' in fields) updates.title = fields.title
      if ('shot_type' in fields) updates.shotType = fields.shot_type
      if ('angle' in fields) updates.angle = fields.angle
      if ('movement' in fields) updates.movement = fields.movement
      if ('location' in fields) updates.location = fields.location
      if ('time' in fields) updates.time = fields.time
      if ('action' in fields) updates.action = fields.action
      if ('result' in fields) updates.result = fields.result
      if ('atmosphere' in fields) updates.atmosphere = fields.atmosphere
      if ('image_prompt' in fields) updates.imagePrompt = fields.image_prompt
      if ('video_prompt' in fields) updates.videoPrompt = fields.video_prompt
      if ('bgm_prompt' in fields) updates.bgmPrompt = fields.bgm_prompt
      if ('sound_effect' in fields) updates.soundEffect = fields.sound_effect
      if ('description' in fields) updates.description = fields.description
      if ('dialogue' in fields) updates.dialogue = fields.dialogue
      if ('scene_id' in fields) updates.sceneId = bindings.sceneId
      if ('duration' in fields) updates.duration = normalizeStoryboardDuration(episodeId, fields.duration, storyboard.duration || 10)
      db.transaction((tx) => {
        tx.update(schema.storyboards).set(updates).where(eq(schema.storyboards.id, storyboard_id)).run()
        setCanonicalStoryboardAssets({
          executor: tx,
          storyboardId: storyboard_id,
          sceneId: 'scene_id' in fields ? bindings.sceneId : undefined,
          characterIds: 'character_ids' in fields ? bindings.characterIds : undefined,
          propIds: 'prop_ids' in fields ? bindings.propIds : undefined,
          source: 'storyboard_agent_update',
        })
      })

      const changedFields = new Set(Object.keys(fields))
      const dialogueChanged = changedFields.has('dialogue')
      const frameInvalidatingFields = ['image_prompt', 'description', 'action', 'atmosphere', 'shot_type', 'angle', 'movement', 'location', 'time', 'scene_id', 'character_ids', 'prop_ids']
      const videoInvalidatingFields = ['video_prompt', 'duration']
      const resetFrames = frameInvalidatingFields.some(field => changedFields.has(field))
      const resetVideos = resetFrames || videoInvalidatingFields.some(field => changedFields.has(field))
      if (dialogueChanged || resetFrames || resetVideos) {
        invalidateStoryboardOutputs(storyboard_id, {
          resetDubbing: dialogueChanged,
          resetFrames,
          resetVideos,
          reason: `Storyboard ${storyboard_id} updated by agent; downstream outputs invalidated`,
        })
      }
      logTaskSuccess('StoryboardTool', 'update-complete', {
        episodeId,
        storyboardVersionId: storyboard.storyboardVersionId,
        storyboardId: storyboard_id,
        updatedFields: Object.keys(updates),
        characterIds: 'character_ids' in fields ? (fields.character_ids || []).join(',') : undefined,
        propIds: 'prop_ids' in fields ? (fields.prop_ids || []).join(',') : undefined,
      })
      return { message: `Storyboard ${storyboard_id} updated` }
    },
  })

  // 为宫格图生成整体提示词（分析选中镜头的描述，生成一个连贯的画格布局描述）
  const generateGridPrompt = createTool({
    id: 'generate_grid_prompt',
    description: '为宫格图生成整体画面描述。根据选中的镜头列表及其描述，生成一个连贯的宫格图提示词，用于一次性生成完整的宫格拼图。',
    inputSchema: z.object({
      shots: z.array(z.object({
        shot_number: z.number(),
        description: z.string(),
        shot_type: z.string().optional(),
        dialogue: z.string().optional(),
      })),
      rows: z.number(),
      cols: z.number(),
      mode: z.string(), // 'first_frame' | 'first_last' | 'multi_ref'
    }),
    execute: async ({ shots, rows, cols, mode }) => {
      if (!getActiveScopedEpisode()) return { error: 'Episode not found' }
      if (!shots.length) return { error: 'No shots provided' }
      logTaskProgress('StoryboardTool', 'grid-prompt-begin', {
        episodeId,
        shots: shots.length,
        rows,
        cols,
        mode,
      })

      if (mode === 'multi_ref') {
        const sb = shots[0]
        const payload = {
          grid_prompt: `电影级高质量参考图，${sb.description}，专业摄影，电影质感，4K分辨率，${rows}x${cols} 宫格统一风格参考图`,
          cell_prompts: shots.map(s => ({
            shot_number: s.shot_number,
            frame_type: 'reference',
            prompt: `电影级高质量参考图，${s.description}，专业摄影，电影质感，4K分辨率，统一风格`,
          })),
        }
        logTaskSuccess('StoryboardTool', 'grid-prompt-complete', { episodeId, cells: payload.cell_prompts.length, mode })
        return payload
      }

      if (mode === 'first_last') {
        const cellPrompts = []
        for (const s of shots) {
          cellPrompts.push({
            shot_number: s.shot_number,
            frame_type: 'first_frame',
            prompt: `电影级高质量首帧，${s.description}，${s.shot_type || ''}，专业摄影，${rows}x${cols} 宫格风格统一`,
          })
          cellPrompts.push({
            shot_number: s.shot_number,
            frame_type: 'last_frame',
            prompt: `电影级高质量尾帧，${s.description}，${s.shot_type || ''}，专业摄影，${rows}x${cols} 宫格风格统一`,
          })
        }
        const payload = {
          grid_prompt: `${shots.length}个镜头首尾帧拼图，${shots.map(s => s.description).join(' | ')}，电影级画面，专业摄影，${rows}行${cols}列风格统一`,
          cell_prompts: cellPrompts,
        }
        logTaskSuccess('StoryboardTool', 'grid-prompt-complete', { episodeId, cells: payload.cell_prompts.length, mode })
        return payload
      }

      // first_frame mode
      const cellPrompts = shots.slice(0, rows * cols).map(s => ({
        shot_number: s.shot_number,
        frame_type: 'first_frame',
        prompt: `电影级高质量首帧，${s.description}，${s.shot_type || ''}，专业摄影，${rows}x${cols} 宫格风格统一`,
      }))
      const payload = {
        grid_prompt: `${shots.length}个镜头首帧拼图，${shots.map(s => s.description).join(' | ')}，电影级画面，专业摄影，${rows}行${cols}列风格统一`,
        cell_prompts: cellPrompts,
      }
      logTaskSuccess('StoryboardTool', 'grid-prompt-complete', { episodeId, cells: payload.cell_prompts.length, mode })
      return payload
    },
  })

  if (options?.toolScope === 'refine') {
    return { readStoryboardContext, updateStoryboard }
  }

  return { readStoryboardContext, saveStoryboards, updateStoryboard, generateGridPrompt }
}
