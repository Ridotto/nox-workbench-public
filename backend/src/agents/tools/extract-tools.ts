/**
 * 角色/场景提取 Agent 工具
 * 工厂函数模式 — 注入 episodeId + dramaId
 *
 * 单 Agent 一步流程：
 * 1. 读取剧本内容
 * 2. 读取项目中已存在的角色/场景（用于去重）
 * 3. 提取角色/场景并智能去重后直接保存
 */
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import { db, schema } from '../../db/index.js'
import { eq, and, isNull } from 'drizzle-orm'
import { logTaskProgress, logTaskSuccess } from '../../utils/task-logger.js'
import {
  getSceneReferenceName,
  getSceneStorageLocation,
  sceneLocationMatches,
  sceneReferenceMatches,
  sceneTimeMatches,
} from '../../services/scene-reference.js'
import {
  canonicalizeStoryboardBindings,
  listCanonicalAssetAliases,
  listCanonicalDramaAssets,
  listCanonicalEpisodeAssets,
} from '../../services/asset-library-read-bridge.js'
import { recordAssetLibraryPendingConflict } from '../../services/asset-library-admin.js'
import { getActiveEpisode } from '../../services/production-guards.js'
import {
  createCanonicalCharacterAsset,
  createCanonicalPropAsset,
  createCanonicalSceneAsset,
  linkCanonicalCharacterToEpisode,
  linkCanonicalPropToEpisode,
  linkCanonicalSceneToEpisode,
} from '../../services/canonical-asset-service.js'

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function characterRefName(character: typeof schema.characters.$inferSelect) {
  return compact(character.name)
}

function sceneRefName(scene: typeof schema.scenes.$inferSelect | { location?: string | null; time?: string | null }) {
  return getSceneReferenceName(scene)
}

function propRefName(prop: typeof schema.props.$inferSelect) {
  return compact(prop.name)
}

function normalizedName(value: unknown) {
  return compact(value).toLowerCase().replace(/[\s·・\-_/（）()【】\[\]{}]/g, '')
}

function explicitVariantBaseName(value: unknown) {
  const raw = compact(value)
  if (!raw) return ''
  const match = raw.match(/^(.+?)[（(]([^（）()]+)[）)]$/)
  if (!match) return ''
  const base = compact(match[1])
  const suffix = compact(match[2])
  if (!base || !suffix) return ''
  return base
}

function isExplicitVariantOf(existingName: unknown, candidateName: unknown) {
  const base = explicitVariantBaseName(candidateName)
  if (!base) return false
  return normalizedName(base) === normalizedName(existingName)
}

function parentheticalTargetNames(value: unknown) {
  const raw = compact(value)
  if (!raw) return []
  const targets: string[] = []
  const matcher = /[（(]([^（）()]+)[）)]/g
  for (let match = matcher.exec(raw); match; match = matcher.exec(raw)) {
    const target = compact(match[1])
    if (target) targets.push(target)
  }
  return targets
}

function namesLikelyRelated(a: unknown, b: unknown) {
  const left = normalizedName(a)
  const right = normalizedName(b)
  if (!left || !right || left === right) return false
  if (left.length < 2 || right.length < 2) return false
  return left.includes(right) || right.includes(left)
}

function fieldConflicts(existing: unknown, incoming: unknown) {
  const left = compact(existing)
  const right = compact(incoming)
  if (!left || !right || left === right) return false
  return !left.includes(right) && !right.includes(left)
}

function characterVisualConflicts(existing: any, incoming: any) {
  return fieldConflicts(existing.appearance, incoming.appearance)
    || fieldConflicts(existing.personality, incoming.personality)
}

function sceneVisualConflicts(existing: any, incoming: any) {
  return fieldConflicts(existing.time, incoming.time)
    || fieldConflicts(existing.prompt, incoming.prompt)
}

function propVisualConflicts(existing: any, incoming: any) {
  const sameName = normalizedName(existing.name) === normalizedName(incoming.name)
  return fieldConflicts(existing.type, incoming.type)
    || (sameName && fieldConflicts(existing.description, incoming.description))
    || (sameName && fieldConflicts(existing.prompt, incoming.prompt))
}

function relatedConflictRank(existingName: unknown, incomingName: unknown) {
  const existing = normalizedName(existingName)
  if (!existing) return 0
  return parentheticalTargetNames(incomingName).some(target => normalizedName(target) === existing) ? 10 : 0
}

function findBestRelatedConflict<T>(
  items: T[],
  incomingName: unknown,
  getName: (item: T) => string,
  matches: (item: T) => boolean,
) {
  let best: { item: T; rank: number } | null = null
  for (const item of items) {
    if (!matches(item)) continue
    const rank = relatedConflictRank(getName(item), incomingName)
    if (!best || rank > best.rank) best = { item, rank }
  }
  return best?.item || null
}

function matchesCurrentCharacterName(existing: any, incomingName: unknown) {
  return normalizedName(characterRefName(existing)) === normalizedName(incomingName)
}

function matchesCurrentSceneReference(existing: any, incoming: { location?: string | null; time?: string | null }) {
  return sceneReferenceMatches(existing, incoming)
}

function matchesCurrentPropName(existing: any, incomingName: unknown) {
  return normalizedName(propRefName(existing)) === normalizedName(incomingName)
}

type PendingConflict = {
  kind: 'character' | 'scene' | 'prop'
  legacyId: number
  candidateName: string
  reason: string
  evidence: Record<string, unknown>
}

type TxExecutor = any
type ExtractCharacterInput = {
  name: string
  role?: string
  description?: string
  appearance?: string
  personality?: string
}
type ExtractSceneInput = {
  location: string
  time?: string
  prompt?: string
}
type ExtractPropInput = {
  name: string
  type?: string
  description?: string
  prompt?: string
}

export function createExtractTools(episodeId: number, dramaId: number) {
  function runExtractWrite<T>(executor: TxExecutor | undefined, write: (tx: TxExecutor) => T) {
    return executor ? write(executor) : db.transaction(write)
  }

  function validateActiveScope() {
    const episode = getActiveEpisode(episodeId)
    return !!episode && episode.dramaId === dramaId
  }

  function listProjectCharacters() {
    return listCanonicalDramaAssets({ dramaId, kind: 'character' }).filter(c => !c.deletedAt)
  }

  function listEpisodeCharacters() {
    return listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).filter(c => !c.deletedAt)
  }

  function listProjectScenes() {
    return listCanonicalDramaAssets({ dramaId, kind: 'scene' }).filter(s => !s.deletedAt)
  }

  function listEpisodeScenes() {
    return listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }).filter(s => !s.deletedAt)
  }

  function listProjectProps() {
    return listCanonicalDramaAssets({ dramaId, kind: 'prop' }).filter(p => !p.deletedAt)
  }

  function listEpisodeProps() {
    return listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }).filter(p => !p.deletedAt)
  }

  function resolveProjectAssetByAlias<T extends { id: number }>(
    kind: 'character' | 'scene' | 'prop',
    aliasName: string,
    projectAssets: T[],
  ) {
    const targetName = compact(aliasName)
    if (!targetName) return null
    const alias = listCanonicalAssetAliases({ dramaId, kind })
      .find(item => item.alias === targetName)
    if (!alias) return null
    return projectAssets.find(asset => asset.id === alias.id) || null
  }

  function resolveCanonicalCharacterByName(name: string) {
    const targetName = compact(name)
    if (!targetName) return null
    const projectCharacters = listProjectCharacters()
    const direct = projectCharacters.find(character => characterRefName(character) === targetName)
    if (direct) return direct
    const acceptedAlias = resolveProjectAssetByAlias('character', targetName, projectCharacters)
    if (acceptedAlias) return acceptedAlias

    const legacy = db.select().from(schema.characters)
      .where(and(
        eq(schema.characters.dramaId, dramaId),
        isNull(schema.characters.deletedAt),
      ))
      .all()
      .find(character => characterRefName(character) === targetName)
    if (!legacy) return null

    const canonicalId = canonicalizeStoryboardBindings({
      dramaId,
      characterIds: [legacy.id],
    }).characterIds[0] || legacy.id
    return projectCharacters.find(character => character.id === canonicalId) || legacy
  }

  function resolveCanonicalSceneByReferenceName(location: string, time?: string) {
    const targetName = compact(location)
    if (!targetName) return null
    const projectScenes = listProjectScenes()
    const target = { location, time: time || '' }
    const direct = projectScenes.find(scene => sceneReferenceMatches(scene, target))
    if (direct) return direct
    const acceptedAlias = resolveProjectAssetByAlias('scene', targetName, projectScenes)
    if (acceptedAlias && sceneTimeMatches(acceptedAlias, target)) return acceptedAlias

    const legacy = db.select().from(schema.scenes)
      .where(and(
        eq(schema.scenes.dramaId, dramaId),
        isNull(schema.scenes.deletedAt),
      ))
      .all()
      .find(scene => sceneReferenceMatches(scene, target))
    if (!legacy) return null

    const canonicalId = canonicalizeStoryboardBindings({
      dramaId,
      sceneId: legacy.id,
    }).sceneId || legacy.id
    return projectScenes.find(scene => scene.id === canonicalId) || legacy
  }

  function resolveCanonicalPropByName(name: string) {
    const targetName = compact(name)
    if (!targetName) return null
    const projectProps = listProjectProps()
    const direct = projectProps.find(prop => propRefName(prop) === targetName)
    if (direct) return direct
    const acceptedAlias = resolveProjectAssetByAlias('prop', targetName, projectProps)
    if (acceptedAlias) return acceptedAlias

    const legacy = db.select().from(schema.props)
      .where(and(
        eq(schema.props.dramaId, dramaId),
        isNull(schema.props.deletedAt),
      ))
      .all()
      .find(prop => propRefName(prop) === targetName)
    if (!legacy) return null

    const canonicalId = canonicalizeStoryboardBindings({
      dramaId,
      propIds: [legacy.id],
    }).propIds[0] || legacy.id
    return projectProps.find(prop => prop.id === canonicalId) || legacy
  }

  // 1. 读取剧本内容
  const readScriptForExtraction = createTool({
    id: 'read_script_for_extraction',
    description: 'Read the formatted screenplay for character/scene extraction.',
    inputSchema: z.object({}),
    execute: async () => {
      if (!validateActiveScope()) return { error: 'Episode not found' }
      const ep = getActiveEpisode(episodeId)
      if (!ep) return { error: 'Episode not found' }
      const content = ep.scriptContent || ep.content
      if (!content) return { error: 'Episode has no script content' }
      logTaskSuccess('ExtractTool', 'read-script', { episodeId, dramaId, scriptLength: content.length })
      return { script: content }
    },
  })

  // 2. 读取项目中已存在的角色（用于去重判断）
  const readExistingCharacters = createTool({
    id: 'read_existing_characters',
    description: 'Read all characters already existing in this drama project (for deduplication).',
    inputSchema: z.object({}),
    execute: async () => {
      if (!validateActiveScope()) return { error: 'Episode not found' }
      const chars = listProjectCharacters()
      const currentEpisodeCharacters = listEpisodeCharacters()
      const payload = {
        count: chars.length,
        characters: chars,
        current_episode_characters: currentEpisodeCharacters,
      }
      logTaskSuccess('ExtractTool', 'read-characters', {
        episodeId,
        dramaId,
        projectCharacters: payload.count,
        episodeCharacters: payload.current_episode_characters.length,
      })
      return payload
    },
  })

  // 3. 读取项目中已存在的场景（用于去重判断）
  const readExistingScenes = createTool({
    id: 'read_existing_scenes',
    description: 'Read all scenes already existing in this drama project (for deduplication).',
    inputSchema: z.object({}),
    execute: async () => {
      if (!validateActiveScope()) return { error: 'Episode not found' }
      const scenes = listProjectScenes()
      const currentEpisodeScenes = listEpisodeScenes()
      const payload = {
        count: scenes.length,
        scenes,
        current_episode_scenes: currentEpisodeScenes,
      }
      logTaskSuccess('ExtractTool', 'read-scenes', {
        episodeId,
        dramaId,
        projectScenes: payload.count,
        episodeScenes: payload.current_episode_scenes.length,
      })
      return payload
    },
  })

  const readExistingProps = createTool({
    id: 'read_existing_props',
    description: 'Read all props already existing in this drama project (for deduplication).',
    inputSchema: z.object({}),
    execute: async () => {
      if (!validateActiveScope()) return { error: 'Episode not found' }
      const props = listProjectProps()
      const currentEpisodeProps = listEpisodeProps()
      const payload = {
        count: props.length,
        props,
        current_episode_props: currentEpisodeProps,
      }
      logTaskSuccess('ExtractTool', 'read-props', {
        episodeId,
        dramaId,
        projectProps: payload.count,
        episodeProps: payload.current_episode_props.length,
      })
      return payload
    },
  })

  function recordPendingConflicts(tx: TxExecutor, conflicts: PendingConflict[]) {
    for (const conflict of conflicts) {
      recordAssetLibraryPendingConflict({
        dramaId,
        episodeId,
        ...conflict,
        executor: tx,
      })
    }
  }

  function saveDedupCharactersPayload(characters: ExtractCharacterInput[], executor?: TxExecutor) {
    return runExtractWrite(executor, (tx) => {
      const counters = { created: 0, merged: 0, pending: 0 }
      const conflicts: PendingConflict[] = []
      for (const char of characters) {
        const existing = resolveCanonicalCharacterByName(char.name)

        if (existing) {
          linkCanonicalCharacterToEpisode({
            executor: tx,
            episodeId,
            characterId: existing.id,
            source: 'extract_existing_character',
          })
          counters.merged++
        } else {
          const relatedConflict = findBestRelatedConflict(
            listProjectCharacters(),
            char.name,
            characterRefName,
            item =>
              !isExplicitVariantOf(characterRefName(item), char.name)
              && namesLikelyRelated(characterRefName(item), char.name)
              && characterVisualConflicts(item, char),
          )
          if (relatedConflict) {
            linkCanonicalCharacterToEpisode({
              executor: tx,
              episodeId,
              characterId: relatedConflict.id,
              source: 'extract_pending_character_alias',
            })
            conflicts.push({
              kind: 'character',
              legacyId: relatedConflict.id,
              candidateName: char.name,
              reason: 'near_name_visual_conflict',
              evidence: {
                existing_name: characterRefName(relatedConflict),
                incoming_name: char.name,
                incoming_role: char.role || '',
                existing_description: relatedConflict.description || '',
                incoming_description: char.description || '',
                existing_appearance: relatedConflict.appearance || '',
                incoming_appearance: char.appearance || '',
                existing_personality: relatedConflict.personality || '',
                incoming_personality: char.personality || '',
              },
            })
            counters.pending++
            continue
          }
          createCanonicalCharacterAsset({
            executor: tx,
            dramaId,
            episodeId,
            name: char.name,
            role: char.role || '',
            description: char.description || '',
            appearance: char.appearance || '',
            personality: char.personality || '',
            isGlobal: false,
            isCustom: false,
            source: 'ai_extraction',
          })
          counters.created++
        }
      }
      recordPendingConflicts(tx, conflicts)
      return {
        message: `角色保存完成：新增 ${counters.created}，复用 ${counters.merged}，待处理 ${counters.pending}`,
        created: counters.created,
        merged: counters.merged,
        pending: counters.pending,
      }
    })
  }

  function saveDedupScenesPayload(scenes: ExtractSceneInput[], executor?: TxExecutor) {
    return runExtractWrite(executor, (tx) => {
      const counters = { created: 0, reused: 0, pending: 0 }
      const conflicts: PendingConflict[] = []
      for (const scene of scenes) {
        const existing = resolveCanonicalSceneByReferenceName(scene.location, scene.time || '')

        if (existing) {
          linkCanonicalSceneToEpisode({
            executor: tx,
            episodeId,
            sceneId: existing.id,
            source: 'extract_reuse',
          })
          counters.reused++
        } else {
          const relatedConflict = findBestRelatedConflict(
            listProjectScenes(),
            scene.location,
            sceneRefName,
            item =>
              !isExplicitVariantOf(sceneRefName(item), scene.location)
              && !sceneLocationMatches(item, scene)
              && namesLikelyRelated(sceneRefName(item), scene.location)
              && sceneVisualConflicts(item, scene),
          )
          if (relatedConflict) {
            linkCanonicalSceneToEpisode({
              executor: tx,
              episodeId,
              sceneId: relatedConflict.id,
              source: 'extract_pending_scene_alias',
            })
            conflicts.push({
              kind: 'scene',
              legacyId: relatedConflict.id,
              candidateName: getSceneReferenceName({ location: scene.location, time: scene.time || '' }),
              reason: 'near_name_space_state_conflict',
              evidence: {
                existing_name: sceneRefName(relatedConflict),
                incoming_name: scene.location,
                existing_time: relatedConflict.time || '',
                incoming_time: scene.time || '',
                existing_prompt: relatedConflict.prompt || '',
                incoming_prompt: scene.prompt || '',
              },
            })
            counters.pending++
            continue
          }
          const location = getSceneStorageLocation({ location: scene.location, time: scene.time || '' })
          createCanonicalSceneAsset({
            executor: tx,
            dramaId,
            episodeId,
            location,
            time: scene.time || '',
            prompt: scene.prompt || location,
            isCustom: false,
            source: 'extract',
          })
          counters.created++
        }
      }
      recordPendingConflicts(tx, conflicts)
      return {
        message: `场景保存完成：新增 ${counters.created}，复用已有 ${counters.reused}，待处理 ${counters.pending}`,
        created: counters.created,
        reused: counters.reused,
        pending: counters.pending,
      }
    })
  }

  function saveDedupPropsPayload(props: ExtractPropInput[], executor?: TxExecutor) {
    return runExtractWrite(executor, (tx) => {
      const counters = { created: 0, merged: 0, pending: 0 }
      const conflicts: PendingConflict[] = []
      for (const prop of props) {
        const existing = resolveCanonicalPropByName(prop.name)

        if (existing) {
          linkCanonicalPropToEpisode({
            executor: tx,
            episodeId,
            propId: existing.id,
            source: 'extract_existing_prop',
          })
          counters.merged++
        } else {
          const relatedConflict = findBestRelatedConflict(
            listProjectProps(),
            prop.name,
            propRefName,
            item =>
              !isExplicitVariantOf(propRefName(item), prop.name)
              && namesLikelyRelated(propRefName(item), prop.name)
              && propVisualConflicts(item, prop),
          )
          if (relatedConflict) {
            linkCanonicalPropToEpisode({
              executor: tx,
              episodeId,
              propId: relatedConflict.id,
              source: 'extract_pending_prop_alias',
            })
            conflicts.push({
              kind: 'prop',
              legacyId: relatedConflict.id,
              candidateName: prop.name,
              reason: 'near_name_prop_state_conflict',
              evidence: {
                existing_name: propRefName(relatedConflict),
                incoming_name: prop.name,
                existing_type: relatedConflict.type || '',
                incoming_type: prop.type || '',
                existing_description: relatedConflict.description || '',
                incoming_description: prop.description || '',
                existing_prompt: relatedConflict.prompt || '',
                incoming_prompt: prop.prompt || '',
              },
            })
            counters.pending++
            continue
          }
          createCanonicalPropAsset({
            executor: tx,
            dramaId,
            episodeId,
            name: prop.name,
            type: prop.type || '',
            description: prop.description || '',
            prompt: prop.prompt || prop.name,
            isGlobal: false,
            isCustom: false,
            source: 'ai_extraction',
          })
          counters.created++
        }
      }
      recordPendingConflicts(tx, conflicts)
      return {
        message: `道具保存完成：新增 ${counters.created}，复用 ${counters.merged}，待处理 ${counters.pending}`,
        created: counters.created,
        merged: counters.merged,
        pending: counters.pending,
      }
    })
  }

  // 4. 智能保存角色（同名/别名可复用；形象冲突进入待处理）
  const saveDedupCharacters = createTool({
    id: 'save_dedup_characters',
    description: 'Save extracted characters with conservative deduplication. Existing characters are reused only when the same name or accepted alias has no visual conflict; same/near-name visual conflicts are recorded as pending review.',
    inputSchema: z.object({
      characters: z.array(z.object({
        name: z.string(),
        role: z.string().optional(),
        description: z.string().optional(),
        appearance: z.string().optional(),
        personality: z.string().optional(),
      })),
    }),
    execute: async ({ characters }) => {
      if (!validateActiveScope()) return { error: 'Episode not found' }
      logTaskProgress('ExtractTool', 'save-characters-begin', {
        episodeId,
        dramaId,
        names: characters.map(char => char.name).join(','),
      })

      const payload = saveDedupCharactersPayload(characters)
      logTaskSuccess('ExtractTool', 'save-characters-complete', { episodeId, created: payload.created, merged: payload.merged, pending: payload.pending })
      return payload
    },
  })

  // 5. 智能保存场景（同空间可复用；空间状态冲突进入待处理）
  const saveDedupScenes = createTool({
    id: 'save_dedup_scenes',
    description: 'Save extracted scenes with conservative deduplication. Existing scenes are reused only when the same location has no space-state conflict; conflicting same/near locations are recorded as pending review.',
    inputSchema: z.object({
      scenes: z.array(z.object({
        location: z.string(),
        time: z.string().optional(),
        prompt: z.string().optional(),
      })),
    }),
    execute: async ({ scenes }) => {
      if (!validateActiveScope()) return { error: 'Episode not found' }
      logTaskProgress('ExtractTool', 'save-scenes-begin', {
        episodeId,
        dramaId,
        scenes: scenes.map(scene => `${scene.location}@${scene.time || ''}`).join(','),
      })

      const payload = saveDedupScenesPayload(scenes)
      logTaskSuccess('ExtractTool', 'save-scenes-complete', { episodeId, created: payload.created, reused: payload.reused, pending: payload.pending })
      return payload
    },
  })

  const saveDedupProps = createTool({
    id: 'save_dedup_props',
    description: 'Save extracted props with conservative deduplication. Existing props are reused only when the same name or accepted alias has no visual/state conflict; conflicts are recorded as pending review.',
    inputSchema: z.object({
      props: z.array(z.object({
        name: z.string(),
        type: z.string().optional(),
        description: z.string().optional(),
        prompt: z.string().optional(),
      })),
    }),
    execute: async ({ props }) => {
      if (!validateActiveScope()) return { error: 'Episode not found' }
      logTaskProgress('ExtractTool', 'save-props-begin', {
        episodeId,
        dramaId,
        props: props.map(prop => prop.name).join(','),
      })

      const payload = saveDedupPropsPayload(props)
      logTaskSuccess('ExtractTool', 'save-props-complete', { episodeId, created: payload.created, merged: payload.merged, pending: payload.pending })
      return payload
    },
  })

  function saveStructuredAssetsAtomically(input: {
    characters?: ExtractCharacterInput[]
    scenes?: ExtractSceneInput[]
    props?: ExtractPropInput[]
  }) {
    if (!validateActiveScope()) return { error: 'Episode not found' }
    const saveResults = db.transaction((tx) => {
      const saveResults: Record<string, unknown> = {}
      const characters = input.characters || []
      const scenes = input.scenes || []
      const props = input.props || []

      if (characters.length > 0) {
        logTaskProgress('ExtractTool', 'save-characters-begin', {
          episodeId,
          dramaId,
          names: characters.map(char => char.name).join(','),
        })
        saveResults.characters = saveDedupCharactersPayload(characters, tx)
      }
      if (scenes.length > 0) {
        logTaskProgress('ExtractTool', 'save-scenes-begin', {
          episodeId,
          dramaId,
          scenes: scenes.map(scene => `${scene.location}@${scene.time || ''}`).join(','),
        })
        saveResults.scenes = saveDedupScenesPayload(scenes, tx)
      }
      if (props.length > 0) {
        logTaskProgress('ExtractTool', 'save-props-begin', {
          episodeId,
          dramaId,
          props: props.map(prop => prop.name).join(','),
        })
        saveResults.props = saveDedupPropsPayload(props, tx)
      }

      return saveResults
    })

    const characterResult = saveResults.characters as { created?: number; merged?: number; pending?: number } | undefined
    if (characterResult) {
      logTaskSuccess('ExtractTool', 'save-characters-complete', {
        episodeId,
        created: characterResult.created || 0,
        merged: characterResult.merged || 0,
        pending: characterResult.pending || 0,
      })
    }
    const sceneResult = saveResults.scenes as { created?: number; reused?: number; pending?: number } | undefined
    if (sceneResult) {
      logTaskSuccess('ExtractTool', 'save-scenes-complete', {
        episodeId,
        created: sceneResult.created || 0,
        reused: sceneResult.reused || 0,
        pending: sceneResult.pending || 0,
      })
    }
    const propResult = saveResults.props as { created?: number; merged?: number; pending?: number } | undefined
    if (propResult) {
      logTaskSuccess('ExtractTool', 'save-props-complete', {
        episodeId,
        created: propResult.created || 0,
        merged: propResult.merged || 0,
        pending: propResult.pending || 0,
      })
    }

    return saveResults
  }

  return {
    readScriptForExtraction,
    readExistingCharacters,
    readExistingScenes,
    readExistingProps,
    saveDedupCharacters,
    saveDedupScenes,
    saveDedupProps,
    saveStructuredAssetsAtomically,
  }
}
