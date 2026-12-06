import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { and, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { listCanonicalEpisodeAssets } from './asset-library-read-bridge.js'
import { listStoryboardsForVersion } from './storyboard-versions.js'
import { requireActiveDrama } from './production-guards.js'
import { assertEpisodeMediaProductionAllowed } from './pipeline-governance.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
function storageRoot() {
  return process.env.STORAGE_PATH || path.resolve(__dirname, '../../../data/static')
}

export type ExportStage = 'characters' | 'scenes' | 'props' | 'segments' | 'storyboards'

export interface StageExportResult {
  filename: string
  buffer: Buffer
  fileCount: number
  totalBytes: number
  entries?: string[]
}

export interface StageExportManifestEntry {
  path: string
  category: string
  role: string
  sequence: number | null
  label: string
  sourcePath: string
}

export interface StageExportManifest {
  schemaVersion: 1
  episodeId: number
  storyboardVersionId: number | null
  stage: ExportStage
  generatedAt: string
  fileCount: number
  totalBytes: number
  entries: StageExportManifestEntry[]
}

type ExportFileCandidate = {
  sourcePath: string
  outputPath: string
}

type SafeFile = {
  absPath: string
  size: number
}

type MaterializedFiles = {
  fileCount: number
  totalBytes: number
  entries: string[]
  manifestEntries: StageExportManifestEntry[]
}

type StoryboardVersion = typeof schema.storyboardVersions.$inferSelect
type Episode = typeof schema.episodes.$inferSelect
type Storyboard = typeof schema.storyboards.$inferSelect
type Segment = typeof schema.segments.$inferSelect
type CustomRepairShot = typeof schema.customRepairShots.$inferSelect

const STAGE_LABELS: Record<ExportStage, string> = {
  characters: 'characters',
  scenes: 'scenes',
  props: 'props',
  segments: 'segments',
  storyboards: 'storyboards',
}

function isExportStage(value: string): value is ExportStage {
  return ['characters', 'scenes', 'props', 'segments', 'storyboards'].includes(value)
}

function normalizeStoredPath(value: unknown) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('data:')) return ''
  return raw.replace(/^\/+/, '')
}

function parseStringList(value: unknown) {
  const raw = String(value ?? '').trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map(item => String(item || '').trim()).filter(Boolean)
  } catch {
    // Legacy rows may store a single path as plain text.
  }
  return raw ? [raw] : []
}

function extFromPath(value: string, fallback = '.bin') {
  const ext = path.extname(value.split('?')[0] || '').trim()
  return ext || fallback
}

function sanitizeFilePart(value: unknown, fallback: string) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return (cleaned || fallback).slice(0, 80)
}

function numbered(value: unknown, fallback: string, width = 3) {
  const raw = Number(value || 0)
  const n = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0
  return String(n || fallback).padStart(width, '0')
}

function safeStageFilename(episode: Episode, version: StoryboardVersion | null, stage: ExportStage) {
  const versionPart = version ? `v${version.id}` : 'v0'
  return `episode_${episode.id}_${versionPart}_${STAGE_LABELS[stage]}_assets.zip`
}

function ensureStorageRootRealpath() {
  return fs.realpathSync(storageRoot())
}

function resolveSafeLocalFile(rawPath: unknown, storageRootRealpath: string): SafeFile | null {
  const normalized = normalizeStoredPath(rawPath)
  if (!normalized || !normalized.startsWith('static/')) return null
  const relative = normalized.slice('static/'.length)
  if (!relative || relative.includes('\0')) return null
  const absPath = path.resolve(storageRoot(), relative)
  let realPath = ''
  let stat: fs.Stats
  try {
    realPath = fs.realpathSync(absPath)
    stat = fs.statSync(realPath)
  } catch {
    return null
  }
  const rootWithSep = storageRootRealpath.endsWith(path.sep) ? storageRootRealpath : `${storageRootRealpath}${path.sep}`
  if (realPath !== storageRootRealpath && !realPath.startsWith(rootWithSep)) return null
  if (!stat.isFile()) return null
  return { absPath: realPath, size: stat.size }
}

function listEpisodeRows(episodeId: number) {
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  if (!episode || episode.deletedAt) throw new Error('Episode not found')
  requireActiveDrama(episode.dramaId)
  return episode
}

function resolveVersionForExport(episodeId: number, storyboardVersionId?: number | null) {
  const versions = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.episodeId, episodeId))
    .orderBy(schema.storyboardVersions.versionNumber)
    .all()
  if (!versions.length) return null
  if (storyboardVersionId != null) {
    const version = versions.find(item => item.id === storyboardVersionId)
    if (!version) throw new Error(`storyboard_version_id ${storyboardVersionId} 不属于当前集`)
    return version
  }
  return versions[versions.length - 1] || null
}

function addCandidate(candidates: ExportFileCandidate[], sourcePath: unknown, outputPath: string) {
  const normalized = normalizeStoredPath(sourcePath)
  if (!normalized) return
  candidates.push({ sourcePath: normalized, outputPath })
}

function addReferenceCandidates(
  candidates: ExportFileCandidate[],
  referenceImages: unknown,
  folder: string,
  baseName: string,
) {
  parseStringList(referenceImages).forEach((item, index) => {
    addCandidate(candidates, item, `${folder}/${baseName}_reference_${String(index + 1).padStart(3, '0')}${extFromPath(item, '.jpeg')}`)
  })
}

function assetCurrentPath(row: Record<string, any>) {
  return row.localPath || row.local_path || row.imageUrl || row.image_url || row.url || ''
}

function assetReferenceImages(row: Record<string, any>) {
  return row.referenceImages || row.reference_images || ''
}

function addAssetImageHistory(
  candidates: ExportFileCandidate[],
  params: {
    folder: string
    prefix: string
    assetId: number
    name: string
    kind: 'character' | 'scene' | 'prop'
  },
) {
  const conditions = [
    eq(schema.imageGenerations.status, 'completed'),
  ]
  if (params.kind === 'character') conditions.push(eq(schema.imageGenerations.characterId, params.assetId))
  if (params.kind === 'scene') conditions.push(eq(schema.imageGenerations.sceneId, params.assetId))
  if (params.kind === 'prop') conditions.push(eq(schema.imageGenerations.propId, params.assetId))
  const rows = db.select().from(schema.imageGenerations)
    .where(and(...conditions))
    .orderBy(schema.imageGenerations.id)
    .all()
  rows.forEach((row, index) => {
    const source = row.localPath || row.imageUrl
    addCandidate(
      candidates,
      source,
      `${params.folder}/${params.prefix}_${params.name}_history_${String(index + 1).padStart(3, '0')}${extFromPath(String(source || ''), '.jpeg')}`,
    )
  })
}

function collectCharacterFiles(episodeId: number) {
  const candidates: ExportFileCandidate[] = []
  const rows = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
  rows.forEach((row, index) => {
    const prefix = `character_${String(index + 1).padStart(3, '0')}`
    const name = sanitizeFilePart(row.name, `character_${row.id}`)
    addCandidate(candidates, assetCurrentPath(row), `characters/${prefix}_${name}${extFromPath(assetCurrentPath(row), '.jpeg')}`)
    addCandidate(candidates, row.voiceSampleUrl, `characters/${prefix}_${name}_voice${extFromPath(String(row.voiceSampleUrl || ''), '.mp3')}`)
    addReferenceCandidates(candidates, assetReferenceImages(row as Record<string, any>), 'characters', `${prefix}_${name}`)
    addAssetImageHistory(candidates, {
      folder: 'characters',
      prefix,
      assetId: row.id,
      name,
      kind: 'character',
    })
  })
  return candidates
}

function collectSceneFiles(episodeId: number) {
  const candidates: ExportFileCandidate[] = []
  const rows = listCanonicalEpisodeAssets({ episodeId, kind: 'scene' })
  rows.forEach((row, index) => {
    const prefix = `scene_${String(index + 1).padStart(3, '0')}`
    const name = sanitizeFilePart(row.location, `scene_${row.id}`)
    addCandidate(candidates, assetCurrentPath(row), `scenes/${prefix}_${name}${extFromPath(assetCurrentPath(row), '.jpeg')}`)
    addReferenceCandidates(candidates, assetReferenceImages(row as Record<string, any>), 'scenes', `${prefix}_${name}`)
    addAssetImageHistory(candidates, {
      folder: 'scenes',
      prefix,
      assetId: row.id,
      name,
      kind: 'scene',
    })
  })
  return candidates
}

function collectPropFiles(episodeId: number) {
  const candidates: ExportFileCandidate[] = []
  const rows = listCanonicalEpisodeAssets({ episodeId, kind: 'prop' })
  rows.forEach((row, index) => {
    const prefix = `prop_${String(index + 1).padStart(3, '0')}`
    const name = sanitizeFilePart(row.name, `prop_${row.id}`)
    addCandidate(candidates, assetCurrentPath(row), `props/${prefix}_${name}${extFromPath(assetCurrentPath(row), '.jpeg')}`)
    addReferenceCandidates(candidates, assetReferenceImages(row as Record<string, any>), 'props', `${prefix}_${name}`)
    addAssetImageHistory(candidates, {
      folder: 'props',
      prefix,
      assetId: row.id,
      name,
      kind: 'prop',
    })
  })
  return candidates
}

function listSegmentsForVersion(episodeId: number, storyboardVersionId: number) {
  return db.select().from(schema.segments)
    .where(and(
      eq(schema.segments.episodeId, episodeId),
      eq(schema.segments.storyboardVersionId, storyboardVersionId),
      isNull(schema.segments.deletedAt),
    ))
    .orderBy(schema.segments.segmentNumber)
    .all()
    .filter(item => item.status !== 'outdated')
}

function collectSegmentFiles(episodeId: number, version: StoryboardVersion | null) {
  const candidates: ExportFileCandidate[] = []
  if (!version) return candidates
  const segments = listSegmentsForVersion(episodeId, version.id)
  segments.forEach((segment, index) => {
    const prefix = `segment_${numbered(segment.segmentNumber, String(index + 1))}`
    addCandidate(candidates, segment.storyboardImageUrl, `segments/${prefix}_storyboard${extFromPath(String(segment.storyboardImageUrl || ''), '.jpeg')}`)
    addCandidate(candidates, segment.videoUrl, `segments/${prefix}_video${extFromPath(String(segment.videoUrl || ''), '.mp4')}`)
    const imageHistory = db.select().from(schema.imageGenerations)
      .where(and(
        eq(schema.imageGenerations.segmentId, segment.id),
        eq(schema.imageGenerations.targetType, 'segment_storyboard'),
        eq(schema.imageGenerations.status, 'completed'),
      ))
      .orderBy(schema.imageGenerations.id)
      .all()
    imageHistory.forEach((row, historyIndex) => {
      const source = row.localPath || row.imageUrl
      addCandidate(candidates, source, `segments/${prefix}_storyboard_history_${String(historyIndex + 1).padStart(3, '0')}${extFromPath(String(source || ''), '.jpeg')}`)
    })
    const videoHistory = db.select().from(schema.videoGenerations)
      .where(and(
        eq(schema.videoGenerations.segmentId, segment.id),
        eq(schema.videoGenerations.storyboardVersionId, version.id),
        eq(schema.videoGenerations.targetType, 'segment'),
        eq(schema.videoGenerations.status, 'completed'),
        isNull(schema.videoGenerations.deletedAt),
      ))
      .orderBy(schema.videoGenerations.id)
      .all()
    videoHistory.forEach((row, historyIndex) => {
      const source = row.localPath || row.videoUrl
      addCandidate(candidates, source, `segments/${prefix}_video_history_${String(historyIndex + 1).padStart(3, '0')}${extFromPath(String(source || ''), '.mp4')}`)
    })
  })
  return candidates
}

function collectStoryboardVideoHistory(storyboard: Storyboard, folder: string, prefix: string) {
  const candidates: ExportFileCandidate[] = []
  const rows = db.select().from(schema.videoGenerations)
    .where(and(
      eq(schema.videoGenerations.storyboardId, storyboard.id),
      eq(schema.videoGenerations.storyboardVersionId, Number(storyboard.storyboardVersionId || 0)),
      or(
        isNull(schema.videoGenerations.targetType),
        eq(schema.videoGenerations.targetType, 'storyboard_legacy'),
        eq(schema.videoGenerations.targetType, 'storyboard'),
      )!,
      eq(schema.videoGenerations.status, 'completed'),
      isNull(schema.videoGenerations.deletedAt),
    ))
    .orderBy(schema.videoGenerations.id)
    .all()
  rows.forEach((row, index) => {
    const source = row.localPath || row.videoUrl
    addCandidate(candidates, source, `${folder}/${prefix}_video_history_${String(index + 1).padStart(3, '0')}${extFromPath(String(source || ''), '.mp4')}`)
  })
  return candidates
}

function collectStoryboardImageHistory(storyboard: Storyboard, folder: string, prefix: string) {
  const candidates: ExportFileCandidate[] = []
  const rows = db.select().from(schema.imageGenerations)
    .where(and(
      eq(schema.imageGenerations.storyboardId, storyboard.id),
      or(
        isNull(schema.imageGenerations.targetType),
        eq(schema.imageGenerations.targetType, 'storyboard_legacy'),
        eq(schema.imageGenerations.targetType, 'storyboard'),
      )!,
      eq(schema.imageGenerations.status, 'completed'),
    ))
    .orderBy(schema.imageGenerations.id)
    .all()
  rows.forEach((row, index) => {
    const source = row.localPath || row.imageUrl
    const kind = sanitizeFilePart(row.frameType || row.imageType || 'image', 'image')
    addCandidate(candidates, source, `${folder}/${prefix}_${kind}_history_${String(index + 1).padStart(3, '0')}${extFromPath(String(source || ''), '.jpeg')}`)
  })
  return candidates
}

function collectComposeHistory(storyboard: Storyboard, folder: string, prefix: string) {
  const candidates: ExportFileCandidate[] = []
  const rows = db.select().from(schema.videoComposes)
    .where(and(
      eq(schema.videoComposes.storyboardId, storyboard.id),
      eq(schema.videoComposes.storyboardVersionId, Number(storyboard.storyboardVersionId || 0)),
      eq(schema.videoComposes.status, 'completed'),
      isNull(schema.videoComposes.deletedAt),
    ))
    .orderBy(schema.videoComposes.id)
    .all()
  rows.forEach((row, index) => {
    addCandidate(candidates, row.composedVideoUrl, `${folder}/${prefix}_composed_history_${String(index + 1).padStart(3, '0')}${extFromPath(String(row.composedVideoUrl || ''), '.mp4')}`)
    addCandidate(candidates, row.ttsAudioUrl, `${folder}/${prefix}_tts_history_${String(index + 1).padStart(3, '0')}${extFromPath(String(row.ttsAudioUrl || ''), '.mp3')}`)
  })
  return candidates
}

function collectShotRepairHistory(storyboard: Storyboard, folder: string, prefix: string) {
  const candidates: ExportFileCandidate[] = []
  const rows = db.select().from(schema.videoGenerations)
    .where(and(
      eq(schema.videoGenerations.storyboardId, storyboard.id),
      eq(schema.videoGenerations.storyboardVersionId, Number(storyboard.storyboardVersionId || 0)),
      eq(schema.videoGenerations.targetType, 'shot_repair'),
      eq(schema.videoGenerations.status, 'completed'),
      isNull(schema.videoGenerations.deletedAt),
    ))
    .orderBy(schema.videoGenerations.id)
    .all()
  rows.forEach((row, index) => {
    const source = row.localPath || row.videoUrl
    addCandidate(candidates, source, `${folder}/${prefix}_history_${String(index + 1).padStart(3, '0')}${extFromPath(String(source || ''), '.mp4')}`)
  })
  return candidates
}

function collectCustomShotHistory(customShot: CustomRepairShot, prefix: string) {
  const candidates: ExportFileCandidate[] = []
  addCandidate(candidates, customShot.firstFrameUrl, `custom_shots/${prefix}_first_frame${extFromPath(String(customShot.firstFrameUrl || ''), '.jpeg')}`)
  addCandidate(candidates, customShot.lastFrameUrl, `custom_shots/${prefix}_last_frame${extFromPath(String(customShot.lastFrameUrl || ''), '.jpeg')}`)
  addCandidate(candidates, customShot.videoUrl, `custom_shots/${prefix}_video${extFromPath(String(customShot.videoUrl || ''), '.mp4')}`)
  const rows = db.select().from(schema.videoGenerations)
    .where(and(
      eq(schema.videoGenerations.customRepairShotId, customShot.id),
      eq(schema.videoGenerations.storyboardVersionId, customShot.storyboardVersionId),
      eq(schema.videoGenerations.targetType, 'custom_shot_repair'),
      eq(schema.videoGenerations.status, 'completed'),
      isNull(schema.videoGenerations.deletedAt),
    ))
    .orderBy(schema.videoGenerations.id)
    .all()
  rows.forEach((row, index) => {
    const source = row.localPath || row.videoUrl
    addCandidate(candidates, source, `custom_shots/${prefix}_history_${String(index + 1).padStart(3, '0')}${extFromPath(String(source || ''), '.mp4')}`)
  })
  return candidates
}

function collectStoryboardFiles(episodeId: number, version: StoryboardVersion | null) {
  const candidates: ExportFileCandidate[] = []
  if (!version) return candidates
  const storyboards = listStoryboardsForVersion(episodeId, version.id)
  storyboards.forEach((storyboard, index) => {
    const shotNumber = numbered(storyboard.storyboardNumber, String(index + 1))
    const title = sanitizeFilePart(storyboard.title || storyboard.description, `storyboard_${storyboard.id}`)
    const prefix = `shot_${shotNumber}_${title}`
    addCandidate(candidates, storyboard.composedImage, `shots/${prefix}_image${extFromPath(String(storyboard.composedImage || ''), '.jpeg')}`)
    addCandidate(candidates, storyboard.firstFrameImage, `shots/${prefix}_first_frame${extFromPath(String(storyboard.firstFrameImage || ''), '.jpeg')}`)
    addCandidate(candidates, storyboard.lastFrameImage, `shots/${prefix}_last_frame${extFromPath(String(storyboard.lastFrameImage || ''), '.jpeg')}`)
    addCandidate(candidates, storyboard.videoUrl, `shots/${prefix}_video${extFromPath(String(storyboard.videoUrl || ''), '.mp4')}`)
    addCandidate(candidates, storyboard.composedVideoUrl, `shots/${prefix}_composed${extFromPath(String(storyboard.composedVideoUrl || ''), '.mp4')}`)
    addCandidate(candidates, storyboard.ttsAudioUrl, `shots/${prefix}_tts${extFromPath(String(storyboard.ttsAudioUrl || ''), '.mp3')}`)
    addReferenceCandidates(candidates, storyboard.referenceImages, 'shots', prefix)
    candidates.push(...collectStoryboardImageHistory(storyboard, 'shots', prefix))
    candidates.push(...collectStoryboardVideoHistory(storyboard, 'shots', prefix))
    candidates.push(...collectComposeHistory(storyboard, 'shots', prefix))
    candidates.push(...collectShotRepairHistory(storyboard, 'shots', `${prefix}_video_version`))
  })

  const customRepairShots = db.select().from(schema.customRepairShots)
    .where(and(
      eq(schema.customRepairShots.episodeId, episodeId),
      eq(schema.customRepairShots.storyboardVersionId, version.id),
      isNull(schema.customRepairShots.deletedAt),
    ))
    .orderBy(schema.customRepairShots.id)
    .all()
  customRepairShots.forEach((repairShot, index) => {
    const title = sanitizeFilePart(repairShot.title || repairShot.description, `custom_${repairShot.id}`)
    candidates.push(...collectCustomShotHistory(repairShot, `custom_${String(index + 1).padStart(3, '0')}_${title}`))
  })
  return candidates
}

function collectCandidates(stage: ExportStage, episodeId: number, version: StoryboardVersion | null) {
  if (stage === 'characters') return collectCharacterFiles(episodeId)
  if (stage === 'scenes') return collectSceneFiles(episodeId)
  if (stage === 'props') return collectPropFiles(episodeId)
  if (stage === 'segments') return collectSegmentFiles(episodeId, version)
  return collectStoryboardFiles(episodeId, version)
}

function uniqueOutputPath(outputPath: string, used: Set<string>) {
  const normalized = outputPath.replace(/^\/+/, '').replace(/\\/g, '/')
  if (!used.has(normalized)) {
    used.add(normalized)
    return normalized
  }
  const parsed = path.posix.parse(normalized)
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = path.posix.join(parsed.dir, `${parsed.name}_${String(index).padStart(3, '0')}${parsed.ext}`)
    if (used.has(candidate)) continue
    used.add(candidate)
    return candidate
  }
  throw new Error('导出失败：文件名重复过多')
}

function inferManifestCategory(outputPath: string) {
  const folder = outputPath.split('/')[0]
  if (folder === 'characters') return 'character'
  if (folder === 'scenes') return 'scene'
  if (folder === 'props') return 'prop'
  if (folder === 'segments') return 'segment'
  if (folder === 'shots') return 'shot'
  if (folder === 'custom_shots') return 'custom_shot'
  return 'asset'
}

function inferManifestRole(outputPath: string, category: string) {
  const basename = path.posix.basename(outputPath, path.posix.extname(outputPath))

  if (category === 'segment') {
    if (basename.includes('_storyboard_history_')) return 'storyboard_history'
    if (basename.includes('_video_history_')) return 'video_history'
    if (basename.endsWith('_storyboard')) return 'storyboard'
    if (basename.endsWith('_video')) return 'video'
  }

  if (category === 'shot') {
    if (basename.includes('_history_')) return 'history'
    if (basename.endsWith('_composed')) return 'composed'
    if (basename.endsWith('_video')) return 'video'
    if (basename.endsWith('_first_frame')) return 'first_frame'
    if (basename.endsWith('_last_frame')) return 'last_frame'
    if (basename.endsWith('_tts')) return 'tts'
    if (basename.endsWith('_image')) return 'image'
    if (basename.includes('_reference_')) return 'reference'
  }

  if (category === 'custom_shot') {
    if (basename.includes('_history_')) return 'history'
    if (basename.endsWith('_first_frame')) return 'first_frame'
    if (basename.endsWith('_last_frame')) return 'last_frame'
    if (basename.endsWith('_video')) return 'video'
  }

  if (basename.includes('_history_')) return 'history'
  if (basename.includes('_reference_')) return 'reference'
  if (basename.endsWith('_voice')) return 'voice'
  return 'image'
}

function inferManifestSequence(outputPath: string) {
  const match = path.posix.basename(outputPath).match(/(?:character|scene|prop|segment|shot|custom)_(\d{3})/)
  return match ? Number(match[1]) : null
}

function inferManifestLabel(outputPath: string) {
  const basename = path.posix.basename(outputPath, path.posix.extname(outputPath))
  const cleaned = basename
    .replace(/^(character|scene|prop|segment|shot|custom)_\d{3}_?/, '')
    .replace(/_(storyboard|video|composed|tts|image|voice)$/, '')
    .replace(/_(first_frame|last_frame)$/, '')
    .replace(/_video_version_history_\d{3}$/, '')
    .replace(/_(storyboard_history|video_history|composed_history|tts_history|history|reference)_\d{3}$/, '')
    .replace(/_/g, ' ')
    .trim()
  if (['storyboard', 'video', 'composed', 'tts', 'image', 'voice', 'first frame', 'last frame'].includes(cleaned)) return ''
  return cleaned || basename
}

function buildManifestEntry(candidate: ExportFileCandidate, outputPath: string): StageExportManifestEntry {
  const category = inferManifestCategory(outputPath)
  return {
    path: outputPath,
    category,
    role: inferManifestRole(outputPath, category),
    sequence: inferManifestSequence(outputPath),
    label: inferManifestLabel(outputPath),
    sourcePath: candidate.sourcePath,
  }
}

function materializeFiles(candidates: ExportFileCandidate[], stageDir: string, storageRootRealpath: string): MaterializedFiles {
  const sourceSeen = new Set<string>()
  const outputSeen = new Set<string>()
  const entries: string[] = []
  const manifestEntries: StageExportManifestEntry[] = []
  let fileCount = 0
  let totalBytes = 0

  for (const candidate of candidates) {
    const safe = resolveSafeLocalFile(candidate.sourcePath, storageRootRealpath)
    if (!safe || sourceSeen.has(safe.absPath)) continue
    sourceSeen.add(safe.absPath)
    const outputPath = uniqueOutputPath(candidate.outputPath, outputSeen)
    const destPath = path.join(stageDir, outputPath)
    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    fs.copyFileSync(safe.absPath, destPath)
    entries.push(outputPath)
    manifestEntries.push(buildManifestEntry(candidate, outputPath))
    fileCount += 1
    totalBytes += safe.size
  }
  return { fileCount, totalBytes, entries, manifestEntries }
}

function stageDisplayName(stage: ExportStage) {
  const names: Record<ExportStage, string> = {
    characters: '角色素材',
    scenes: '场景素材',
    props: '道具素材',
    segments: '片段素材',
    storyboards: '镜头素材',
  }
  return names[stage]
}

function stageFolderSummary(stage: ExportStage) {
  const summaries: Record<ExportStage, string> = {
    characters: 'characters/ 保存角色形象图、参考图、历史图和已存在的声音样本。',
    scenes: 'scenes/ 保存场景图、参考图和历史图。',
    props: 'props/ 保存道具图、参考图和历史图。',
    segments: 'segments/ 保存片段故事板图、片段视频和对应历史素材。',
    storyboards: 'shots/ 保存分镜镜头素材、合成视频和历史版本；custom_shots/ 保存自定义镜头首尾帧、视频和历史版本。',
  }
  return summaries[stage]
}

function buildReadme(params: {
  episode: Episode
  version: StoryboardVersion | null
  stage: ExportStage
  fileCount: number
}) {
  const versionText = params.version ? `storyboard_version_id=${params.version.id}` : '未指定分镜版本'
  return [
    `NOX ${stageDisplayName(params.stage)}外部剪辑交付包`,
    '',
    `episode_id=${params.episode.id}`,
    versionText,
    `stage=${params.stage}`,
    `素材数量=${params.fileCount}`,
    '',
    '目录说明：',
    stageFolderSummary(params.stage),
    '',
    '剪辑口径：',
    '本 ZIP 是外部剪辑交付包，用于把当前已生成素材交给剪辑软件或后续稳定工具；它不是整集成片导出，也不代表整集拼接能力已经通过。',
    '',
    '音频说明：',
    'TTS、对白音频、BGM、音效在本轮未作为已交付能力验收；如包内没有音频文件，请在剪辑阶段人工处理或等待后续音频链路单独补验。',
    '',
    '空包说明：',
    '如果某个环节没有任何本地素材，系统会返回“当前环节暂无可导出素材”，不会生成只有说明文件的空 ZIP。',
    '',
    '工具读取：',
    'manifest.json 提供机器可读清单；README.txt 和 manifest.json 不计入接口返回的素材数量。',
    '',
  ].join('\n')
}

function buildManifest(params: {
  episode: Episode
  version: StoryboardVersion | null
  stage: ExportStage
  generatedAt: string
  stats: MaterializedFiles
}): StageExportManifest {
  return {
    schemaVersion: 1,
    episodeId: params.episode.id,
    storyboardVersionId: params.version?.id ?? null,
    stage: params.stage,
    generatedAt: params.generatedAt,
    fileCount: params.stats.fileCount,
    totalBytes: params.stats.totalBytes,
    entries: params.stats.manifestEntries,
  }
}

function writePackageNotes(params: {
  stageDir: string
  episode: Episode
  version: StoryboardVersion | null
  stage: ExportStage
  stats: MaterializedFiles
}) {
  const generatedAt = new Date().toISOString()
  const manifest = buildManifest({
    episode: params.episode,
    version: params.version,
    stage: params.stage,
    generatedAt,
    stats: params.stats,
  })
  fs.writeFileSync(
    path.join(params.stageDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  )
  fs.writeFileSync(
    path.join(params.stageDir, 'README.txt'),
    buildReadme({
      episode: params.episode,
      version: params.version,
      stage: params.stage,
      fileCount: params.stats.fileCount,
    }),
    'utf8',
  )
}

function runZip(zipPath: string, sourceDir: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn('zip', ['-qry', zipPath, '.'], {
      cwd: sourceDir,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    child.on('error', error => reject(new Error(`导出失败：zip 环境不可用 (${error.message})`)))
    child.on('close', code => {
      if (code === 0) resolve()
      else reject(new Error(`导出失败：zip 打包失败${stderr.trim() ? ` (${stderr.trim().slice(0, 300)})` : ''}`))
    })
  })
}

export async function buildStageExportZip(params: {
  episodeId: number
  stage: string
  storyboardVersionId?: number | null
}): Promise<StageExportResult> {
  const episodeId = Number(params.episodeId || 0)
  if (!episodeId) throw new Error('episode_id is required')
  const rawStage = String(params.stage || '').trim()
  if (!isExportStage(rawStage)) throw new Error('Unsupported export stage')

  const episode = listEpisodeRows(episodeId)
  assertEpisodeMediaProductionAllowed(episode.id)
  const version = resolveVersionForExport(episodeId, params.storyboardVersionId ?? null)
  const candidates = collectCandidates(rawStage, episodeId, version)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'huobao-export-'))
  try {
    const stageDir = path.join(tmpRoot, 'package')
    fs.mkdirSync(stageDir, { recursive: true })
    const stats = materializeFiles(candidates, stageDir, ensureStorageRootRealpath())
    if (!stats.fileCount) throw new Error('当前环节暂无可导出素材')
    writePackageNotes({
      stageDir,
      episode,
      version,
      stage: rawStage,
      stats,
    })
    const filename = safeStageFilename(episode, version, rawStage)
    const zipPath = path.join(tmpRoot, filename)
    await runZip(zipPath, stageDir)
    const buffer = fs.readFileSync(zipPath)
    return {
      filename,
      buffer,
      fileCount: stats.fileCount,
      totalBytes: stats.totalBytes,
      entries: stats.entries,
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}
