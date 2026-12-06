import { and, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import {
  type ReferenceAssetEntry,
  listBoundReferenceEntriesForStoryboard,
  listBoundReferenceEntriesForStoryboards,
  listReferenceEntriesForDrama,
  listReferenceEntriesForStoryboard,
  listReferenceEntriesForStoryboards,
  normalizeReferenceNamesInPrompt,
} from './asset-reference-names.js'
import { listCanonicalDramaCustomReferences } from './asset-library-read-bridge.js'
import { listPromptReferences } from './prompt-references.js'
import { getActiveDrama } from './production-guards.js'
import {
  extractReferenceNamesFromPrompt,
  extractReferenceTags,
  type ReferenceNameParseResult,
} from './prompt-reference-parser.js'

export type PromptReferenceValidationTarget =
  | { type: 'storyboard'; storyboardId: number }
  | { type: 'segment'; segmentId: number }
  | { type: 'custom_shot_repair'; customRepairShotId: number }

export type PromptReferenceValidationResult = {
  allowedAssets: ReferenceAssetEntry[]
  matchedAssets: ReferenceAssetEntry[]
  matched: string[]
  unknown: string[]
  ambiguous: string[]
  referenceImageUrls: string[]
  imageUrl: string
  referenceMode: string
  normalizedPrompt: string
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? id : 0
}

function normalizeUrlList(value: unknown) {
  if (Array.isArray(value)) {
    return value.map((item) => compact(item)).filter(Boolean)
  }
  const raw = compact(value)
  return raw ? [raw] : []
}

function assetImageUrl(asset: { localPath?: string | null; url?: string | null; imageUrl?: string | null }) {
  return compact(asset.localPath || asset.url || asset.imageUrl)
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

function activeStoryboardEpisode(storyboardId: number) {
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!storyboard || storyboard.deletedAt) return null
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, storyboard.episodeId)).all()
  if (!episode || episode.deletedAt) return null
  if (!getActiveDrama(episode.dramaId)) return null
  return { storyboard, episode }
}

function activeSegmentEpisode(segmentId: number) {
  const [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  if (!segment || segment.deletedAt || segment.status === 'outdated') return null
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, segment.episodeId)).all()
  if (!episode || episode.deletedAt) return null
  if (!getActiveDrama(episode.dramaId)) return null
  return { segment, episode }
}

function activeCustomRepairShotEpisode(customRepairShotId: number) {
  const [repairShot] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, customRepairShotId))
    .all()
  if (!repairShot || repairShot.deletedAt) return null
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, repairShot.episodeId)).all()
  if (!episode || episode.deletedAt) return null
  if (!getActiveDrama(episode.dramaId)) return null
  return { repairShot, episode }
}

function listSegmentReferenceEntries(segmentId: number): ReferenceAssetEntry[] {
  const scope = activeSegmentEpisode(segmentId)
  if (!scope) return []
  const { episode } = scope
  const entries: ReferenceAssetEntry[] = []
  const seen = new Set<string>()

  const links = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, segmentId))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  const entriesByStoryboard = listReferenceEntriesForStoryboards(links.map(link => link.storyboardId))
  for (const link of links) {
    for (const entry of entriesByStoryboard.get(link.storyboardId) || []) {
      pushUniqueReferenceEntry(entries, seen, entry)
    }
  }

  for (const row of listPromptReferences({
    dramaId: episode.dramaId,
    episodeId: episode.id,
    segmentId,
  })) {
    const refName = compact(row.name)
    const imageUrl = assetImageUrl(row)
    if (!refName || !imageUrl) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'prompt_reference',
      id: row.id,
      refName,
      imageUrl,
      isGlobal: false,
    })
  }

  return entries
}

function listSegmentBoundReferenceEntries(segmentId: number): ReferenceAssetEntry[] {
  const scope = activeSegmentEpisode(segmentId)
  if (!scope) return []
  const { episode } = scope
  const entries: ReferenceAssetEntry[] = []
  const seen = new Set<string>()

  const links = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, segmentId))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  const entriesByStoryboard = listBoundReferenceEntriesForStoryboards(links.map(link => link.storyboardId))
  for (const link of links) {
    for (const entry of entriesByStoryboard.get(link.storyboardId) || []) {
      pushUniqueReferenceEntry(entries, seen, entry)
    }
  }

  for (const row of listPromptReferences({
    dramaId: episode.dramaId,
    episodeId: episode.id,
    segmentId,
  })) {
    const refName = compact(row.name)
    if (!refName) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'prompt_reference',
      id: row.id,
      refName,
      imageUrl: assetImageUrl(row),
      isGlobal: false,
    })
  }

  return entries
}

function listCustomRepairShotReferenceEntries(customRepairShotId: number): ReferenceAssetEntry[] {
  const scope = activeCustomRepairShotEpisode(customRepairShotId)
  if (!scope) return []
  const { episode } = scope
  const entries: ReferenceAssetEntry[] = []
  const seen = new Set<string>()

  for (const entry of listReferenceEntriesForDrama(episode.dramaId)) {
    if (entry.kind === 'custom_reference') continue
    pushUniqueReferenceEntry(entries, seen, entry)
  }

  for (const asset of listCanonicalDramaCustomReferences({ dramaId: episode.dramaId })) {
    const scopedRepairId = positiveId((asset as any).storyboardNum)
    const scopedStoryboardId = positiveId((asset as any).storyboardId)
    const scopedSegmentId = positiveId((asset as any).segmentId)
    const scopedEpisodeId = positiveId((asset as any).episodeId)
    if (scopedRepairId && scopedRepairId !== customRepairShotId) continue
    if (scopedStoryboardId || scopedSegmentId) continue
    if (scopedEpisodeId && scopedEpisodeId !== Number(episode.id)) continue
    const refName = compact((asset as any).name)
    const imageUrl = assetImageUrl(asset as any)
    if (!refName || !imageUrl) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'custom_reference',
      id: Number((asset as any).id || 0),
      refName,
      imageUrl,
      isGlobal: !scopedEpisodeId && !scopedRepairId,
    })
  }

  const scopedLegacyAssets = db.select().from(schema.assets)
    .where(and(
      eq(schema.assets.dramaId, episode.dramaId),
      eq(schema.assets.category, 'custom_reference'),
      eq(schema.assets.storyboardNum, customRepairShotId),
      isNull(schema.assets.storyboardId),
      isNull(schema.assets.segmentId),
      isNull(schema.assets.deletedAt),
      or(
        isNull(schema.assets.episodeId),
        eq(schema.assets.episodeId, episode.id),
      )!,
    ))
    .all()
  for (const asset of scopedLegacyAssets) {
    const refName = compact(asset.name)
    const imageUrl = assetImageUrl(asset)
    if (!refName || !imageUrl) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'custom_reference',
      id: asset.id,
      refName,
      imageUrl,
      isGlobal: false,
    })
  }

  for (const row of listPromptReferences({
    dramaId: episode.dramaId,
    episodeId: episode.id,
    customRepairShotId,
  })) {
    const refName = compact(row.name)
    const imageUrl = assetImageUrl(row)
    if (!refName || !imageUrl) continue
    pushUniqueReferenceEntry(entries, seen, {
      kind: 'prompt_reference',
      id: row.id,
      refName,
      imageUrl,
      isGlobal: false,
    })
  }

  return entries
}

export function listAllowedReferenceEntries(target: PromptReferenceValidationTarget): ReferenceAssetEntry[] {
  if (target.type === 'storyboard') return listReferenceEntriesForStoryboard(target.storyboardId)
  if (target.type === 'segment') return listSegmentReferenceEntries(target.segmentId)
  return listCustomRepairShotReferenceEntries(target.customRepairShotId)
}

export function listPromptCompileReferenceEntries(target: PromptReferenceValidationTarget): ReferenceAssetEntry[] {
  return listPromptCompileRecognitionEntries(target)
    .filter(entry => !!compact(entry.imageUrl))
}

export function listPromptCompileRecognitionEntries(target: PromptReferenceValidationTarget): ReferenceAssetEntry[] {
  const entries = target.type === 'storyboard'
    ? listBoundReferenceEntriesForStoryboard(target.storyboardId)
    : target.type === 'segment'
      ? listSegmentBoundReferenceEntries(target.segmentId)
      : listCustomRepairShotReferenceEntries(target.customRepairShotId)
  return entries
}

export { extractReferenceNamesFromPrompt, extractReferenceTags, type ReferenceNameParseResult }

export function validateReferences(
  promptOrTags: string | string[],
  target: PromptReferenceValidationTarget,
  options?: {
    referenceImageUrls?: unknown
    imageUrl?: unknown
    referenceMode?: unknown
  },
): PromptReferenceValidationResult {
  const entries = listAllowedReferenceEntries(target)
  const names = entries.map((entry) => entry.refName)
  const prompt = Array.isArray(promptOrTags)
    ? promptOrTags.map(tag => `@${tag}`).join(' ')
    : String(promptOrTags || '')
  const normalizedPrompt = normalizeReferenceNamesInPrompt(prompt, names, {
    skipDialogueLines: true,
    prefixBareReferences: false,
  })
  const parsed = extractReferenceNamesFromPrompt(normalizedPrompt, names)
  const entriesByName = new Map(entries.map((entry) => [entry.refName, entry]))
  const matchedAssets: ReferenceAssetEntry[] = []
  const seenMatchedAssets = new Set<string>()
  for (const match of parsed.matches) {
    const entry = entriesByName.get(match.refName)
    if (!entry) continue
    const key = `${entry.kind}:${entry.id}`
    if (seenMatchedAssets.has(key)) continue
    seenMatchedAssets.add(key)
    matchedAssets.push(entry)
  }

  const matchedReferenceImageUrls = matchedAssets
    .map((asset) => compact(asset.imageUrl))
    .filter(Boolean)

  let storyboardImageUrl = ''
  if (target.type === 'storyboard') {
    storyboardImageUrl = compact(activeStoryboardEpisode(target.storyboardId)?.storyboard.composedImage)
  } else if (target.type === 'segment') {
    const scope = activeSegmentEpisode(target.segmentId)
    storyboardImageUrl = compact((scope?.segment as any)?.storyboardImageUrl || (scope?.segment as any)?.storyboard_image_url)
  }

  const allowedUrls = new Set(matchedReferenceImageUrls)
  if (storyboardImageUrl) allowedUrls.add(storyboardImageUrl)

  const requestedRawReferenceImageUrls = normalizeUrlList(options?.referenceImageUrls)
    .filter((url) => allowedUrls.has(url))
  const requestedReferenceImageUrls: string[] = []
  const requestedUrlSet = new Set(requestedRawReferenceImageUrls)
  for (const url of matchedReferenceImageUrls) {
    if (requestedUrlSet.has(url) && !requestedReferenceImageUrls.includes(url)) {
      requestedReferenceImageUrls.push(url)
    }
  }
  for (const url of requestedRawReferenceImageUrls) {
    if (!requestedReferenceImageUrls.includes(url)) requestedReferenceImageUrls.push(url)
  }
  const requestedImageUrl = compact(options?.imageUrl)
  const safeImageUrl = requestedImageUrl && allowedUrls.has(requestedImageUrl)
    ? requestedImageUrl
    : ''

  const effectiveReferenceImageUrls = requestedReferenceImageUrls.length
    ? [...requestedReferenceImageUrls]
    : [...matchedReferenceImageUrls]

  if (safeImageUrl && !effectiveReferenceImageUrls.includes(safeImageUrl)) {
    effectiveReferenceImageUrls.push(safeImageUrl)
  }

  const referenceMode = compact(options?.referenceMode)
    || (effectiveReferenceImageUrls.length > 1 ? 'multiple' : effectiveReferenceImageUrls.length === 1 ? 'single' : '')

  return {
    allowedAssets: entries,
    matchedAssets,
    matched: parsed.matched,
    unknown: parsed.unknown,
    ambiguous: parsed.ambiguous,
    referenceImageUrls: effectiveReferenceImageUrls,
    imageUrl: safeImageUrl || effectiveReferenceImageUrls[0] || '',
    referenceMode,
    normalizedPrompt,
  }
}

export function normalizeReferencesForTarget(prompt: string, target: PromptReferenceValidationTarget) {
  const entries = listAllowedReferenceEntries(target)
  return normalizeReferenceNamesInPrompt(prompt, entries.map(entry => entry.refName), {
    skipDialogueLines: true,
    prefixBareReferences: false,
  })
}
