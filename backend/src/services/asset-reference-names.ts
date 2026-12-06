import { eq, inArray } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import {
  canonicalizeStoryboardBindings,
  episodeAllowsCanonicalAssetId,
  listCanonicalAssetAliases,
  listCanonicalDramaCustomReferences,
  listCanonicalDramaAssets,
  listCanonicalEpisodeAssets,
  listCanonicalStoryboardCustomReferences,
} from './asset-library-read-bridge.js'
import { getActiveDrama } from './production-guards.js'
import { linkCanonicalCharacterToEpisode, linkCanonicalPropToEpisode, linkCanonicalSceneToEpisode } from './canonical-asset-service.js'
import {
  __resetReferenceResolutionRevisions_FOR_TESTS,
  referenceDramaListRevision,
  referenceEpisodeContextRevision,
  referenceResolutionRevision,
} from './asset-reference-cache.js'
import { listStoryboardPromptReferenceEntries } from './prompt-references.js'
import {
  buildReferenceAliases,
  extractReferenceNamesFromPrompt as extractReferenceNamesFromPromptShared,
  normalizeReferenceNamesInPrompt as normalizeReferenceNamesInPromptShared,
  type ReferenceNameParseResult,
} from './prompt-reference-parser.js'
import { getSceneReferenceName } from './scene-reference.js'

export type ReferenceAssetKind = 'character' | 'scene' | 'prop' | 'custom_reference' | 'prompt_reference'

export interface ReferenceAssetEntry {
  kind: ReferenceAssetKind
  id: number
  refName: string
  imageUrl: string
  isGlobal?: boolean
}

interface ReferencePromptResult {
  assets: ReferenceAssetEntry[]
  matched: string[]
  unknown: string[]
  ambiguous: string[]
}

interface EpisodeReferenceContext {
  dramaCharacters: ReturnType<typeof listCanonicalDramaAssets<'character'>>
  dramaScenes: ReturnType<typeof listCanonicalDramaAssets<'scene'>>
  dramaProps: ReturnType<typeof listCanonicalDramaAssets<'prop'>>
  episodeCharacters: ReturnType<typeof listCanonicalEpisodeAssets<'character'>>
  episodeScenes: ReturnType<typeof listCanonicalEpisodeAssets<'scene'>>
  episodeProps: ReturnType<typeof listCanonicalEpisodeAssets<'prop'>>
}

const MAX_REFERENCE_CACHE_ITEMS = 2000
const dramaEntriesCache = new Map<string, ReferenceAssetEntry[]>()
const episodeContextCache = new Map<string, EpisodeReferenceContext>()
const storyboardEntriesCache = new Map<string, ReferenceAssetEntry[]>()
const parseCache = new Map<string, ReferenceNameParseResult>()
const dramaPromptCache = new Map<string, ReferencePromptResult>()
const storyboardPromptCache = new Map<string, ReferencePromptResult>()

const referenceCacheStats = {
  dramaEntryBuilds: 0,
  episodeContextBuilds: 0,
  storyboardEntryBuilds: 0,
  promptReferenceBuilds: 0,
  parseBuilds: 0,
}

function cacheGet<T>(cache: Map<string, T>, key: string) {
  const value = cache.get(key)
  if (value === undefined) return undefined
  cache.delete(key)
  cache.set(key, value)
  return value
}

function cacheSet<T>(cache: Map<string, T>, key: string, value: T) {
  cache.set(key, value)
  while (cache.size > MAX_REFERENCE_CACHE_ITEMS) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  return value
}

function cloneEntries(entries: ReferenceAssetEntry[]) {
  return entries.map(entry => ({ ...entry }))
}

function clonePromptResult(result: ReferencePromptResult) {
  return {
    assets: cloneEntries(result.assets),
    matched: [...result.matched],
    unknown: [...result.unknown],
    ambiguous: [...result.ambiguous],
  }
}

function cloneParseResult(result: ReferenceNameParseResult): ReferenceNameParseResult {
  return {
    matched: [...result.matched],
    unknown: [...result.unknown],
    ambiguous: [...result.ambiguous],
    matches: result.matches.map(match => ({ ...match })),
  }
}

function sortedNamesKey(names: string[]) {
  return names.map(compact).filter(Boolean).sort().join('\u001f')
}

export function __resetReferenceResolutionCache_FOR_TESTS() {
  dramaEntriesCache.clear()
  episodeContextCache.clear()
  storyboardEntriesCache.clear()
  parseCache.clear()
  dramaPromptCache.clear()
  storyboardPromptCache.clear()
  __resetReferenceResolutionRevisions_FOR_TESTS()
  referenceCacheStats.dramaEntryBuilds = 0
  referenceCacheStats.episodeContextBuilds = 0
  referenceCacheStats.storyboardEntryBuilds = 0
  referenceCacheStats.promptReferenceBuilds = 0
  referenceCacheStats.parseBuilds = 0
}

export function __getReferenceResolutionCacheStats_FOR_TESTS() {
  return { ...referenceCacheStats }
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function assetImageUrl(asset: { localPath?: string | null; url?: string | null }) {
  return compact(asset.localPath || asset.url)
}

function pushUniqueReferenceEntry(
  entries: ReferenceAssetEntry[],
  seen: Set<string>,
  entry: ReferenceAssetEntry,
) {
  const key = `${entry.kind}:${entry.id}`
  if (seen.has(key)) return
  seen.add(key)
  entries.push(entry)
}

function isGlobalAsset(asset: { isGlobal?: boolean | null }) {
  return !!asset.isGlobal
}

function appendAcceptedAliasEntries(entries: ReferenceAssetEntry[], dramaId: number) {
  const baseIndexByAsset = new Map(entries.map((entry, index) => [`${entry.kind}:${entry.id}`, index]))
  const seen = new Set(entries.map(entry => `${entry.kind}:${entry.id}:${entry.refName}`))
  const aliasEntriesByBaseIndex = new Map<number, ReferenceAssetEntry[]>()
  for (const alias of listCanonicalAssetAliases({ dramaId })) {
    const baseIndex = baseIndexByAsset.get(`${alias.kind}:${alias.id}`)
    if (baseIndex === undefined) continue
    const base = entries[baseIndex]
    const refName = compact(alias.alias)
    if (!refName || refName === base.refName) continue
    const key = `${base.kind}:${base.id}:${refName}`
    if (seen.has(key)) continue
    seen.add(key)
    const aliases = aliasEntriesByBaseIndex.get(baseIndex) || []
    aliases.push({
      ...base,
      refName,
    })
    aliasEntriesByBaseIndex.set(baseIndex, aliases)
  }
  if (!aliasEntriesByBaseIndex.size) return

  const nextEntries: ReferenceAssetEntry[] = []
  entries.forEach((entry, index) => {
    nextEntries.push(entry)
    nextEntries.push(...(aliasEntriesByBaseIndex.get(index) || []))
  })
  entries.splice(0, entries.length, ...nextEntries)
}

function insertEpisodeAssetLink(executor: any, episodeId: number, entry: ReferenceAssetEntry) {
  if (entry.kind === 'character') {
    linkCanonicalCharacterToEpisode({
      executor,
      episodeId,
      characterId: entry.id,
      source: 'storyboard_video_reference',
    })
    return true
  }
  if (entry.kind === 'scene') {
    linkCanonicalSceneToEpisode({
      executor,
      episodeId,
      sceneId: entry.id,
      source: 'storyboard_video_reference',
    })
    return true
  }
  if (entry.kind === 'prop') {
    linkCanonicalPropToEpisode({
      executor,
      episodeId,
      propId: entry.id,
      source: 'storyboard_video_reference',
    })
    return true
  }
  return false
}

function activeStoryboardEpisode(storyboardId: number) {
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) return null
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
  if (!episode || episode.deletedAt) return null
  if (!getActiveDrama(episode.dramaId)) return null
  return { storyboard, episode }
}

export { buildReferenceAliases, getSceneReferenceName }

export function listReferenceEntriesForDrama(dramaId: number): ReferenceAssetEntry[] {
  const revision = referenceDramaListRevision({ dramaId })
  const cacheKey = `drama:${dramaId}:${revision}`
  const cached = cacheGet(dramaEntriesCache, cacheKey)
  if (cached) return cloneEntries(cached)

  referenceCacheStats.dramaEntryBuilds += 1
  const entries: ReferenceAssetEntry[] = []

  const characters = listCanonicalDramaAssets({ dramaId, kind: 'character' })
  for (const character of characters) {
    const refName = compact(character.name)
    if (!refName) continue
    entries.push({
      kind: 'character',
      id: character.id,
      refName,
      imageUrl: assetImageUrl({ localPath: character.localPath, url: character.imageUrl }),
    })
  }

  const scenes = listCanonicalDramaAssets({ dramaId, kind: 'scene' })
  for (const scene of scenes) {
    const refName = getSceneReferenceName(scene)
    if (!refName) continue
    entries.push({
      kind: 'scene',
      id: scene.id,
      refName,
      imageUrl: assetImageUrl({ localPath: scene.localPath, url: scene.imageUrl }),
    })
  }

  const props = listCanonicalDramaAssets({ dramaId, kind: 'prop' })
  for (const prop of props) {
    const refName = compact(prop.name)
    if (!refName) continue
    entries.push({
      kind: 'prop',
      id: prop.id,
      refName,
      imageUrl: assetImageUrl({ localPath: prop.localPath, url: prop.imageUrl }),
    })
  }

  const customReferences = listCanonicalDramaCustomReferences({ dramaId })
  for (const asset of customReferences) {
    if (asset.storyboardId || asset.segmentId) continue
    const refName = compact(asset.name)
    if (!refName) continue
    entries.push({
      kind: 'custom_reference',
      id: asset.id,
      refName,
      imageUrl: assetImageUrl(asset),
    })
  }

  appendAcceptedAliasEntries(entries, dramaId)
  return cloneEntries(cacheSet(dramaEntriesCache, cacheKey, entries))
}

function getEpisodeReferenceContext(options: {
  dramaId: number
  episodeId: number
  storyboardVersionId?: number | null
}) {
  const revision = referenceEpisodeContextRevision({
    dramaId: options.dramaId,
    episodeId: options.episodeId,
  })
  const cacheKey = [
    'episode-context',
    options.dramaId,
    options.episodeId,
    options.storyboardVersionId || 0,
    revision,
  ].join(':')
  const cached = cacheGet(episodeContextCache, cacheKey)
  if (cached) return cached

  referenceCacheStats.episodeContextBuilds += 1
  return cacheSet(episodeContextCache, cacheKey, {
    dramaCharacters: listCanonicalDramaAssets({ dramaId: options.dramaId, kind: 'character' }),
    dramaScenes: listCanonicalDramaAssets({ dramaId: options.dramaId, kind: 'scene' }),
    dramaProps: listCanonicalDramaAssets({ dramaId: options.dramaId, kind: 'prop' }),
    episodeCharacters: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'character' }),
    episodeScenes: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'scene' }),
    episodeProps: listCanonicalEpisodeAssets({ episodeId: options.episodeId, kind: 'prop' }),
  })
}

function storyboardEntriesCacheKey(options: {
  dramaId: number
  episodeId: number
  storyboardId: number
  storyboardVersionId?: number | null
}) {
  const revision = referenceResolutionRevision({
    dramaId: options.dramaId,
    episodeId: options.episodeId,
    storyboardId: options.storyboardId,
    scopedOnly: true,
  })
  return [
    'storyboard',
    options.storyboardId,
    options.episodeId,
    options.storyboardVersionId || 0,
    revision,
  ].join(':')
}

function buildStoryboardReferenceEntries(options: {
  storyboard: typeof schema.storyboards.$inferSelect
  episode: typeof schema.episodes.$inferSelect
  characterIds: number[]
  propIds: number[]
  includeScopeFallbacks?: boolean
}) {
  const { storyboard, episode } = options
  const entries: ReferenceAssetEntry[] = []
  const seen = new Set<string>()
  const context = getEpisodeReferenceContext({
    dramaId: episode.dramaId,
    episodeId: episode.id,
    storyboardVersionId: storyboard.storyboardVersionId || null,
  })

  const normalizedBindings = canonicalizeStoryboardBindings({
    dramaId: episode.dramaId,
    sceneId: storyboard.sceneId,
    characterIds: options.characterIds,
    propIds: options.propIds,
  })
  const { dramaCharacters, dramaScenes, dramaProps, episodeCharacters, episodeScenes, episodeProps } = context
  const characterById = new Map(dramaCharacters.map((item) => [item.id, item]))
  const sceneById = new Map(dramaScenes.map((item) => [item.id, item]))
  const propById = new Map(dramaProps.map((item) => [item.id, item]))

  for (const characterId of normalizedBindings.characterIds) {
    const character = characterById.get(characterId)
    const imageUrl = assetImageUrl({ localPath: character?.localPath, url: character?.imageUrl })
    if (!character) continue
    const refName = compact(character.name)
    if (!refName) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'character',
      id: character.id,
      refName,
      imageUrl,
      isGlobal: isGlobalAsset(character),
    })
  }

  if (normalizedBindings.sceneId) {
    const scene = sceneById.get(normalizedBindings.sceneId)
    const imageUrl = assetImageUrl({ localPath: scene?.localPath, url: scene?.imageUrl })
    if (scene) {
      const refName = getSceneReferenceName(scene)
      if (refName) {
        pushUniqueReferenceEntry(entries, seen, {
          kind: 'scene',
          id: scene.id,
          refName,
          imageUrl,
          isGlobal: isGlobalAsset(scene),
        })
      }
    }
  }

  for (const propId of normalizedBindings.propIds) {
    const prop = propById.get(propId)
    const imageUrl = assetImageUrl({ localPath: prop?.localPath, url: prop?.imageUrl })
    if (!prop) continue
    const refName = compact(prop.name)
    if (!refName) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'prop',
      id: prop.id,
      refName,
      imageUrl,
      isGlobal: isGlobalAsset(prop),
    })
  }

  if (options.includeScopeFallbacks !== false) {
    for (const character of episodeCharacters) {
      const refName = compact(character.name)
      if (!refName) continue
      pushUniqueReferenceEntry(entries, seen, {
        kind: 'character',
        id: character.id,
        refName,
        imageUrl: assetImageUrl({ localPath: character.localPath, url: character.imageUrl }),
        isGlobal: isGlobalAsset(character),
      })
    }

    for (const scene of episodeScenes) {
      const refName = getSceneReferenceName(scene)
      if (!refName) continue
      pushUniqueReferenceEntry(entries, seen, {
        kind: 'scene',
        id: scene.id,
        refName,
        imageUrl: assetImageUrl({ localPath: scene.localPath, url: scene.imageUrl }),
        isGlobal: isGlobalAsset(scene),
      })
    }

    for (const prop of episodeProps) {
      const refName = compact(prop.name)
      if (!refName) continue
      pushUniqueReferenceEntry(entries, seen, {
        kind: 'prop',
        id: prop.id,
        refName,
        imageUrl: assetImageUrl({ localPath: prop.localPath, url: prop.imageUrl }),
        isGlobal: isGlobalAsset(prop),
      })
    }

    for (const character of dramaCharacters.filter(isGlobalAsset)) {
      const refName = compact(character.name)
      if (!refName) continue
      pushUniqueReferenceEntry(entries, seen, {
        kind: 'character',
        id: character.id,
        refName,
        imageUrl: assetImageUrl({ localPath: character.localPath, url: character.imageUrl }),
        isGlobal: true,
      })
    }

    for (const scene of dramaScenes.filter(isGlobalAsset)) {
      const refName = getSceneReferenceName(scene)
      if (!refName) continue
      pushUniqueReferenceEntry(entries, seen, {
        kind: 'scene',
        id: scene.id,
        refName,
        imageUrl: assetImageUrl({ localPath: scene.localPath, url: scene.imageUrl }),
        isGlobal: true,
      })
    }

    for (const prop of dramaProps.filter(isGlobalAsset)) {
      const refName = compact(prop.name)
      if (!refName) continue
      pushUniqueReferenceEntry(entries, seen, {
        kind: 'prop',
        id: prop.id,
        refName,
        imageUrl: assetImageUrl({ localPath: prop.localPath, url: prop.imageUrl }),
        isGlobal: true,
      })
    }
  }

  const customReferences = listCanonicalStoryboardCustomReferences(storyboard.id)
  for (const asset of customReferences) {
    const refName = compact(asset.name)
    if (!refName) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'custom_reference',
      id: asset.id,
      refName,
      imageUrl: assetImageUrl(asset),
      isGlobal: !asset.episodeId,
    })
  }

  const promptReferences = listStoryboardPromptReferenceEntries(storyboard.id)
  for (const ref of promptReferences) {
    const refName = compact(ref.name)
    if (!refName) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'prompt_reference',
      id: ref.id,
      refName,
      imageUrl: assetImageUrl({ localPath: ref.localPath, url: ref.url }),
      isGlobal: false,
    })
  }

  appendAcceptedAliasEntries(entries, episode.dramaId)
  return entries
}

export function listReferenceEntriesForStoryboard(storyboardId: number): ReferenceAssetEntry[] {
  const activeScope = activeStoryboardEpisode(storyboardId)
  if (!activeScope) return []
  const { storyboard, episode } = activeScope
  const cacheKey = storyboardEntriesCacheKey({
    dramaId: episode.dramaId,
    episodeId: episode.id,
    storyboardId,
    storyboardVersionId: storyboard.storyboardVersionId || null,
  })
  const cached = cacheGet(storyboardEntriesCache, cacheKey)
  if (cached) return cloneEntries(cached)

  referenceCacheStats.storyboardEntryBuilds += 1
  const characterIds = db.select().from(schema.storyboardCharacters)
    .where(eq(schema.storyboardCharacters.storyboardId, storyboardId)).all()
    .map((item) => item.characterId)
  const propIds = db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, storyboardId)).all()
    .map((item) => item.propId)
  const entries = buildStoryboardReferenceEntries({
    storyboard,
    episode,
    characterIds,
    propIds,
  })
  return cloneEntries(cacheSet(storyboardEntriesCache, cacheKey, entries))
}

export function listBoundReferenceEntriesForStoryboard(storyboardId: number): ReferenceAssetEntry[] {
  const activeScope = activeStoryboardEpisode(storyboardId)
  if (!activeScope) return []
  const { storyboard, episode } = activeScope
  const characterIds = db.select().from(schema.storyboardCharacters)
    .where(eq(schema.storyboardCharacters.storyboardId, storyboardId)).all()
    .map((item) => item.characterId)
  const propIds = db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, storyboardId)).all()
    .map((item) => item.propId)
  return buildStoryboardReferenceEntries({
    storyboard,
    episode,
    characterIds,
    propIds,
    includeScopeFallbacks: false,
  })
}

export function listReferenceEntriesForStoryboards(storyboardIds: number[]): Map<number, ReferenceAssetEntry[]> {
  const result = new Map<number, ReferenceAssetEntry[]>()
  const uniqueIds = Array.from(new Set((storyboardIds || [])
    .map((id) => Number(id || 0))
    .filter((id) => Number.isFinite(id) && id > 0)))
  if (!uniqueIds.length) return result

  const scopes: Array<{
    storyboardId: number
    storyboard: typeof schema.storyboards.$inferSelect
    episode: typeof schema.episodes.$inferSelect
    cacheKey: string
  }> = []
  const uncachedIds: number[] = []
  for (const storyboardId of uniqueIds) {
    const activeScope = activeStoryboardEpisode(storyboardId)
    if (!activeScope) {
      result.set(storyboardId, [])
      continue
    }
    const { storyboard, episode } = activeScope
    const cacheKey = storyboardEntriesCacheKey({
      dramaId: episode.dramaId,
      episodeId: episode.id,
      storyboardId,
      storyboardVersionId: storyboard.storyboardVersionId || null,
    })
    const cached = cacheGet(storyboardEntriesCache, cacheKey)
    if (cached) {
      result.set(storyboardId, cloneEntries(cached))
      continue
    }
    scopes.push({ storyboardId, storyboard, episode, cacheKey })
    uncachedIds.push(storyboardId)
  }
  if (!uncachedIds.length) return result

  const characterIdsByStoryboard = new Map<number, number[]>()
  const propIdsByStoryboard = new Map<number, number[]>()
  for (const row of db.select().from(schema.storyboardCharacters)
    .where(inArray(schema.storyboardCharacters.storyboardId, uncachedIds)).all()) {
    const ids = characterIdsByStoryboard.get(row.storyboardId) || []
    ids.push(row.characterId)
    characterIdsByStoryboard.set(row.storyboardId, ids)
  }
  for (const row of db.select().from(schema.storyboardProps)
    .where(inArray(schema.storyboardProps.storyboardId, uncachedIds)).all()) {
    const ids = propIdsByStoryboard.get(row.storyboardId) || []
    ids.push(row.propId)
    propIdsByStoryboard.set(row.storyboardId, ids)
  }

  for (const scope of scopes) {
    referenceCacheStats.storyboardEntryBuilds += 1
    const entries = buildStoryboardReferenceEntries({
      storyboard: scope.storyboard,
      episode: scope.episode,
      characterIds: characterIdsByStoryboard.get(scope.storyboardId) || [],
      propIds: propIdsByStoryboard.get(scope.storyboardId) || [],
    })
    result.set(scope.storyboardId, cloneEntries(cacheSet(storyboardEntriesCache, scope.cacheKey, entries)))
  }
  return result
}

export function listBoundReferenceEntriesForStoryboards(storyboardIds: number[]): Map<number, ReferenceAssetEntry[]> {
  const result = new Map<number, ReferenceAssetEntry[]>()
  const uniqueIds = Array.from(new Set((storyboardIds || [])
    .map((id) => Number(id || 0))
    .filter((id) => Number.isFinite(id) && id > 0)))
  if (!uniqueIds.length) return result

  const scopes: Array<{
    storyboardId: number
    storyboard: typeof schema.storyboards.$inferSelect
    episode: typeof schema.episodes.$inferSelect
  }> = []
  for (const storyboardId of uniqueIds) {
    const activeScope = activeStoryboardEpisode(storyboardId)
    if (!activeScope) {
      result.set(storyboardId, [])
      continue
    }
    scopes.push({ storyboardId, storyboard: activeScope.storyboard, episode: activeScope.episode })
  }
  if (!scopes.length) return result

  const characterIdsByStoryboard = new Map<number, number[]>()
  const propIdsByStoryboard = new Map<number, number[]>()
  for (const row of db.select().from(schema.storyboardCharacters)
    .where(inArray(schema.storyboardCharacters.storyboardId, scopes.map(scope => scope.storyboardId))).all()) {
    const ids = characterIdsByStoryboard.get(row.storyboardId) || []
    ids.push(row.characterId)
    characterIdsByStoryboard.set(row.storyboardId, ids)
  }
  for (const row of db.select().from(schema.storyboardProps)
    .where(inArray(schema.storyboardProps.storyboardId, scopes.map(scope => scope.storyboardId))).all()) {
    const ids = propIdsByStoryboard.get(row.storyboardId) || []
    ids.push(row.propId)
    propIdsByStoryboard.set(row.storyboardId, ids)
  }

  for (const scope of scopes) {
    result.set(scope.storyboardId, buildStoryboardReferenceEntries({
      storyboard: scope.storyboard,
      episode: scope.episode,
      characterIds: characterIdsByStoryboard.get(scope.storyboardId) || [],
      propIds: propIdsByStoryboard.get(scope.storyboardId) || [],
      includeScopeFallbacks: false,
    }))
  }
  return result
}

export function linkStoryboardVideoGlobalReferencesToEpisode(options: {
  storyboardId: number
  matchedAssets: ReferenceAssetEntry[]
  executor?: any
}) {
  const activeScope = activeStoryboardEpisode(options.storyboardId)
  if (!activeScope) return { linked: [] as ReferenceAssetEntry[] }
  const { episode } = activeScope
  const linked: ReferenceAssetEntry[] = []
  const executor = options.executor || db

  for (const entry of options.matchedAssets) {
    if (!entry.isGlobal || entry.kind === 'custom_reference' || entry.kind === 'prompt_reference') continue
    if (episodeAllowsCanonicalAssetId({ episodeId: episode.id, kind: entry.kind, assetId: entry.id })) continue
    if (insertEpisodeAssetLink(executor, episode.id, entry)) linked.push(entry)
  }

  return { linked }
}

export function assertUniqueReferenceName(options: {
  dramaId: number
  refName: string
  kind: ReferenceAssetKind
  excludeId?: number | null
}) {
  const candidate = compact(options.refName)
  if (!candidate) throw new Error('引用名不能为空')

  const entries = listReferenceEntriesForDrama(options.dramaId)
  const conflict = entries.find((entry) => {
    if (entry.kind === options.kind && entry.id === Number(options.excludeId || 0)) return false
    if (entry.refName === candidate) return true
    return buildReferenceAliases(entry.refName).some(alias => alias === candidate)
  })

  if (!conflict) return

  const labelMap: Record<ReferenceAssetKind, string> = {
    character: '角色',
    scene: '场景',
    prop: '道具',
    custom_reference: '自定义参考',
    prompt_reference: '临时参考',
  }
  throw new Error(`引用名「${candidate}」已被${labelMap[conflict.kind]}占用，请换一个名字`)
}

export function extractReferenceNamesFromPrompt(prompt: string, registeredNames: string[]) {
  const parseCacheKey = [
    String(prompt || ''),
    sortedNamesKey(registeredNames || []),
  ].join('\u001e')
  const cached = cacheGet(parseCache, parseCacheKey)
  if (cached) return cloneParseResult(cached)

  referenceCacheStats.parseBuilds += 1
  return cloneParseResult(cacheSet(parseCache, parseCacheKey, extractReferenceNamesFromPromptShared(prompt, registeredNames)))
}

export function normalizeReferenceNamesInPrompt(
  prompt: string,
  registeredNames: string[],
  options?: { skipDialogueLines?: boolean; prefixBareReferences?: boolean },
) {
  return normalizeReferenceNamesInPromptShared(prompt, registeredNames, options)
}

export function buildReferenceAssetsByPrompt(dramaId: number, prompt: string, options?: { requireImage?: boolean }) {
  const revision = referenceDramaListRevision({ dramaId })
  const cacheKey = [
    'drama-prompt',
    dramaId,
    options?.requireImage ? 'with-image' : 'any-image',
    revision,
    String(prompt || ''),
  ].join('\u001e')
  const cached = cacheGet(dramaPromptCache, cacheKey)
  if (cached) return clonePromptResult(cached)

  referenceCacheStats.promptReferenceBuilds += 1
  const entries = listReferenceEntriesForDrama(dramaId)
    .filter(entry => !options?.requireImage || !!compact(entry.imageUrl))
  const names = entries.map((entry) => entry.refName)
  const parsed = extractReferenceNamesFromPrompt(prompt, names)
  const matchedRefNames = new Set(parsed.matches.map(match => match.refName))
  const matchedAssets = entries.filter((entry) => matchedRefNames.has(entry.refName))

  return clonePromptResult(cacheSet(dramaPromptCache, cacheKey, {
    assets: matchedAssets,
    matched: parsed.matched,
    unknown: parsed.unknown,
    ambiguous: parsed.ambiguous,
  }))
}

export function buildStoryboardReferenceAssetsByPrompt(storyboardId: number, prompt: string) {
  const activeScope = activeStoryboardEpisode(storyboardId)
  if (!activeScope) {
    const parsed = extractReferenceNamesFromPrompt(prompt, [])
    return {
      assets: [],
      matched: parsed.matched,
      unknown: parsed.unknown,
      ambiguous: parsed.ambiguous,
    }
  }
  const { storyboard, episode } = activeScope
  const revision = referenceResolutionRevision({
    dramaId: episode.dramaId,
    episodeId: episode.id,
    storyboardId,
    scopedOnly: true,
  })
  const cacheKey = [
    'storyboard-prompt',
    storyboardId,
    episode.id,
    storyboard.storyboardVersionId || 0,
    revision,
    String(prompt || ''),
  ].join('\u001e')
  const cached = cacheGet(storyboardPromptCache, cacheKey)
  if (cached) return clonePromptResult(cached)

  referenceCacheStats.promptReferenceBuilds += 1
  const entries = listReferenceEntriesForStoryboard(storyboardId)
  const names = entries.map((entry) => entry.refName)
  const parsed = extractReferenceNamesFromPrompt(prompt, names)
  const matchedRefNames = new Set(parsed.matches.map(match => match.refName))
  const matchedAssets = entries.filter((entry) => matchedRefNames.has(entry.refName))

  return clonePromptResult(cacheSet(storyboardPromptCache, cacheKey, {
    assets: matchedAssets,
    matched: parsed.matched,
    unknown: parsed.unknown,
    ambiguous: parsed.ambiguous,
  }))
}
