/**
 * FFmpeg 单镜头合成 — 视频 + TTS音频 + 烧录字幕
 */
import ffmpeg from 'fluent-ffmpeg'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { execFileSync } from 'child_process'
import { v4 as uuid } from 'uuid'
import { db, schema } from '../db/index.js'
import { desc, eq } from 'drizzle-orm'
import { now } from '../utils/response.js'
import { generateTTS } from './tts-generation.js'
import { getAudioConfigById } from './ai.js'
import { logTaskError, logTaskProgress, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'
import { resolveDramaCharacterVoiceStyle } from './asset-library-read-bridge.js'
import { requireStoryboardsInLockedVersion, syncEpisodeMergedVideoUrl } from './storyboard-versions.js'
import { archiveEpisodeStoryboardVersionVideoMerges, archiveEpisodeVideoMerges } from './video-artifacts.js'
import { getActiveEpisode } from './production-guards.js'
import { beginAudioGenerationIntent, finishAudioGenerationIntent, isCurrentAudioGenerationIntent } from './audio-generation-intent.js'
import { assertEpisodeMediaProductionAllowed } from './pipeline-governance.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STORAGE_ROOT = process.env.STORAGE_PATH || path.resolve(__dirname, '../../../data/static')
let subtitleFilterSupport: boolean | null = null
const IGNORE_TTS_SPEAKERS = /^(环境音|环境声|音效|效果音|sfx|sound ?effect|bgm|背景音|背景音乐|ambient)$/i
const IGNORE_TTS_TEXT = /^(无|无对白|无台词|无旁白|无需配音|无需对白|none|null|n\/a|na|环境音|环境声|音效|效果音|纯音效|纯环境音|只有环境音|仅环境音|背景音|背景音乐|bgm|sfx|ambient)$/i
const STALE_COMPOSE_TARGET_ERROR = '配音字幕合成目标镜头已不再是当前分镜版本，已保留历史但不写回当前镜头'

function toAbsPath(relativePath: string): string {
  if (path.isAbsolute(relativePath)) return relativePath
  if (relativePath.startsWith('static/')) return path.join(STORAGE_ROOT, relativePath.slice('static/'.length))
  if (relativePath.startsWith('/static/')) return path.join(STORAGE_ROOT, relativePath.slice('/static/'.length))
  return path.join(STORAGE_ROOT, relativePath)
}

function supportsSubtitleFilter(): boolean {
  if (subtitleFilterSupport != null) return subtitleFilterSupport
  try {
    const output = execFileSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' })
    subtitleFilterSupport = /\bsubtitles\b/.test(output)
  } catch {
    subtitleFilterSupport = false
  }
  return subtitleFilterSupport
}

function safeUnlink(filePath?: string | null) {
  if (!filePath) return
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
  } catch (error: any) {
    logTaskError('ComposeTask', 'cleanup-failed', { path: filePath, error: error?.message || String(error) })
  }
}

export function __cleanupFailedComposeArtifacts_FOR_TESTS(paths: { subtitlePath?: string | null, outputPath?: string | null }) {
  safeUnlink(paths.subtitlePath)
  safeUnlink(paths.outputPath)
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
  let voiceId = 'alloy'
  if (parsedDialogue.speaker && dramaId) {
    const resolvedVoiceStyle = resolveDramaCharacterVoiceStyle({
      dramaId,
      speaker: parsedDialogue.speaker,
    })
    if (resolvedVoiceStyle) voiceId = resolvedVoiceStyle
  }
  return voiceId
}

function hasUsableAudioConfig(configId?: number | null) {
  try {
    const config = getAudioConfigById(configId)
    return Boolean(config.apiKey && config.baseUrl && config.model && config.protocol)
  } catch {
    return false
  }
}

export function canComposeWithInlineTTS(configId?: number | null) {
  return hasUsableAudioConfig(configId)
}

export function isStaleComposeTargetError(error: unknown) {
  return error instanceof Error && error.message === STALE_COMPOSE_TARGET_ERROR
}

function requireActiveComposeTarget(storyboardId: number) {
  try {
    requireStoryboardsInLockedVersion([storyboardId])
    return true
  } catch {
    throw new Error(STALE_COMPOSE_TARGET_ERROR)
  }
}

export function invalidateEpisodeMergeForStoryboard(storyboardId: number) {
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  if (!storyboard?.episodeId || storyboard.deletedAt || !getActiveEpisode(storyboard.episodeId)) return

  if (storyboard.storyboardVersionId) {
    archiveEpisodeStoryboardVersionVideoMerges(storyboard.episodeId, storyboard.storyboardVersionId)
  } else {
    archiveEpisodeVideoMerges(storyboard.episodeId)
  }
  syncEpisodeMergedVideoUrl(storyboard.episodeId)
}

function updateStoryboardIfStillActive(storyboardId: number, updates: Record<string, unknown>) {
  try {
    requireActiveComposeTarget(storyboardId)
  } catch {
    return false
  }
  db.update(schema.storyboards)
    .set({ ...updates, updatedAt: now() })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  if (Object.prototype.hasOwnProperty.call(updates, 'composedVideoUrl')) {
    invalidateEpisodeMergeForStoryboard(storyboardId)
  }
  return true
}

function isLatestComposeAttempt(storyboardId: number, composeId: number) {
  const [latest] = db.select({ id: schema.videoComposes.id })
    .from(schema.videoComposes)
    .where(eq(schema.videoComposes.storyboardId, storyboardId))
    .orderBy(desc(schema.videoComposes.id))
    .all()
  return Number(latest?.id || 0) === Number(composeId || 0)
}

export function applyComposeResultToStoryboard(
  composeId: number,
  storyboardId: number,
  params: {
    ttsAudioUrl?: string | null
    subtitleUrl?: string | null
    composedVideoUrl: string
    duration?: number | null
  },
) {
  const ts = now()
  db.update(schema.videoComposes)
    .set({
      status: 'completed',
      ttsAudioUrl: params.ttsAudioUrl || null,
      subtitleUrl: params.subtitleUrl || null,
      composedVideoUrl: params.composedVideoUrl,
      duration: params.duration || 0,
      completedAt: ts,
    })
    .where(eq(schema.videoComposes.id, composeId)).run()

  if (!isLatestComposeAttempt(storyboardId, composeId)) {
    throw new Error(STALE_COMPOSE_TARGET_ERROR)
  }

  const selected = updateStoryboardIfStillActive(storyboardId, {
    ttsAudioUrl: params.ttsAudioUrl || null,
    subtitleUrl: params.subtitleUrl || null,
    composedVideoUrl: params.composedVideoUrl,
    status: 'compose_completed',
  })
  if (!selected) throw new Error(STALE_COMPOSE_TARGET_ERROR)

  return {
    target: 'storyboard',
    target_id: storyboardId,
    composed_video_url: params.composedVideoUrl,
  }
}

/**
 * 合成单个镜头：视频 + TTS对白音频 + 烧录字幕
 */
export async function composeStoryboard(storyboardId: number): Promise<string> {
  const [sb] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  if (!sb) throw new Error(`Storyboard ${storyboardId} not found`)
  assertEpisodeMediaProductionAllowed(sb.episodeId)
  requireActiveComposeTarget(storyboardId)
  if (!sb.videoUrl) throw new Error(`Storyboard ${storyboardId} has no video`)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, sb.episodeId)).all()
  const ts = now()
  const composeRes = db.insert(schema.videoComposes).values({
    storyboardId,
    episodeId: sb.episodeId,
    storyboardVersionId: sb.storyboardVersionId || null,
    dramaId: episode?.dramaId || null,
    provider: 'ffmpeg',
    model: 'ffmpeg-compose-h264-aac',
    status: 'processing',
    sourceVideoUrl: sb.videoUrl,
    duration: sb.duration || 0,
    createdAt: ts,
  }).run()
  const composeId = Number(composeRes.lastInsertRowid)
  updateStoryboardIfStillActive(storyboardId, { status: 'compose_processing' })

  logTaskStart('ComposeTask', 'storyboard-compose', {
    storyboardId,
    storyboardNumber: sb.storyboardNumber,
    episodeId: sb.episodeId,
  })

  const videoPath = toAbsPath(sb.videoUrl)
  let audioPath: string | null = null
  let ttsRelative: string | null = null
  let subtitlePath: string | null = null
  let subtitleRelative: string | null = null
  let outputPath: string | null = null
  const parsedDialogue = parseDialogueForTTS(sb.dialogue)

  // 1. 生成 TTS 音频（如果有对白）
  try {
    if (!parsedDialogue.ignorable) {
      if (sb.ttsAudioUrl) {
        const existingAudioPath = toAbsPath(sb.ttsAudioUrl)
        if (fs.existsSync(existingAudioPath)) {
          audioPath = existingAudioPath
          ttsRelative = sb.ttsAudioUrl
        }
      }

      if (!audioPath) {
        const voiceId = resolveTTSVoiceId(parsedDialogue, episode?.dramaId)
        const pureDialogue = parsedDialogue.pureText
        if (pureDialogue && hasUsableAudioConfig(episode?.audioConfigId ?? null)) {
          requireActiveComposeTarget(storyboardId)
          logTaskProgress('ComposeTask', 'generate-inline-tts', { storyboardId, voiceId, textPreview: pureDialogue.slice(0, 40) })
          const intentToken = beginAudioGenerationIntent('storyboard_tts', storyboardId)
          try {
            const ttsPath = await generateTTS({ text: pureDialogue, voice: voiceId, configId: episode?.audioConfigId ?? undefined })
            requireActiveComposeTarget(storyboardId)
            const [latestStoryboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
            const latestParsedDialogue = parseDialogueForTTS(latestStoryboard?.dialogue)
            const latestVoiceId = resolveTTSVoiceId(latestParsedDialogue, episode?.dramaId)
            if (
              latestParsedDialogue.pureText !== pureDialogue
              || latestVoiceId !== voiceId
              || !isCurrentAudioGenerationIntent('storyboard_tts', storyboardId, intentToken)
            ) {
              throw new Error(STALE_COMPOSE_TARGET_ERROR)
            }
            audioPath = toAbsPath(ttsPath)
            ttsRelative = ttsPath
            updateStoryboardIfStillActive(storyboardId, { ttsAudioUrl: ttsPath })
          } finally {
            finishAudioGenerationIntent('storyboard_tts', storyboardId, intentToken)
          }
        } else if (pureDialogue) {
          logTaskProgress('ComposeTask', 'skip-inline-tts', {
            storyboardId,
            reason: 'audio-config-unavailable',
          })
        }
      }
    }

    // 2. 生成字幕文件（SRT）
    if (!parsedDialogue.ignorable) {
      requireActiveComposeTarget(storyboardId)
      const srtDir = path.join(STORAGE_ROOT, 'subtitles')
      fs.mkdirSync(srtDir, { recursive: true })
      const srtFilename = `${uuid()}.srt`
      subtitlePath = path.join(srtDir, srtFilename)

      const duration = sb.duration || 10
      const pureText = parsedDialogue.pureText
      const srtContent = `1\n00:00:00,500 --> 00:00:${String(Math.min(duration - 1, 59)).padStart(2, '0')},000\n${pureText}\n`
      fs.writeFileSync(subtitlePath, srtContent, 'utf-8')

      subtitleRelative = `static/subtitles/${srtFilename}`
      updateStoryboardIfStillActive(storyboardId, { subtitleUrl: subtitleRelative })
    }

    // 3. FFmpeg 合成
    requireActiveComposeTarget(storyboardId)
    const outputDir = path.join(STORAGE_ROOT, 'composed')
    fs.mkdirSync(outputDir, { recursive: true })
    const outputFilename = `${uuid()}.mp4`
    outputPath = path.join(outputDir, outputFilename)
    const currentOutputPath = outputPath

    await new Promise<void>((resolve, reject) => {
      let cmd = ffmpeg(videoPath)

      if (audioPath) {
        cmd = cmd.input(audioPath)
      }

      const filters: string[] = []

      if (subtitlePath && supportsSubtitleFilter()) {
        const escapedPath = subtitlePath
          .replace(/\\/g, '/')
          .replace(/:/g, '\\:')
          .replace(/'/g, "\\'")
        const forceStyle = 'FontSize=20\\,PrimaryColour=&HFFFFFF&\\,OutlineColour=&H000000&\\,Outline=2'
        filters.push(`subtitles=filename='${escapedPath}':force_style='${forceStyle}'`)
      } else if (subtitlePath) {
        logTaskProgress('ComposeTask', 'subtitle-filter-unavailable', {
          storyboardId,
          subtitlePath,
        })
      }

      if (filters.length > 0) {
        cmd = cmd.videoFilter(filters)
      }

      const outputOptions = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '23']

      if (audioPath) {
        outputOptions.push('-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-shortest')
      } else {
        // 没有额外 TTS 时，尽量保留源视频自带音轨（如 Seedance 生成视频自带声音）。
        outputOptions.push('-map', '0:v', '-map', '0:a?', '-c:a', 'aac', '-shortest')
      }

      cmd.outputOptions(outputOptions)
        .output(currentOutputPath)
        .on('end', () => resolve())
        .on('error', (err) => reject(err))
        .run()
    })

    const composedRelative = `static/composed/${outputFilename}`
    applyComposeResultToStoryboard(composeId, storyboardId, {
      ttsAudioUrl: ttsRelative,
      subtitleUrl: subtitleRelative,
      composedVideoUrl: composedRelative,
      duration: sb.duration || 0,
    })

    logTaskSuccess('ComposeTask', 'storyboard-compose', {
      storyboardId,
      composeId,
      storyboardNumber: sb.storyboardNumber,
      output: composedRelative,
    })
    return composedRelative
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (isStaleComposeTargetError(err)) {
      logTaskProgress('ComposeTask', 'stale-target-skipped', { storyboardId, composeId })
      const [compose] = db.select().from(schema.videoComposes)
        .where(eq(schema.videoComposes.id, composeId))
        .all()
      const retainedCompletedOutput = compose?.status === 'completed' && !!compose.composedVideoUrl
      if (!retainedCompletedOutput) {
        db.update(schema.videoComposes)
          .set({ status: 'failed', errorMsg: message, completedAt: now() })
          .where(eq(schema.videoComposes.id, composeId))
          .run()
      }
      if (isLatestComposeAttempt(storyboardId, composeId)) {
        updateStoryboardIfStillActive(storyboardId, {
          status: 'compose_failed',
          ttsAudioUrl: sb.ttsAudioUrl || null,
          subtitleUrl: sb.subtitleUrl || null,
        })
      }
      throw err
    }
    __cleanupFailedComposeArtifacts_FOR_TESTS({ subtitlePath, outputPath })
    if (isLatestComposeAttempt(storyboardId, composeId)) {
      updateStoryboardIfStillActive(storyboardId, {
        status: 'compose_failed',
        ttsAudioUrl: sb.ttsAudioUrl || null,
        subtitleUrl: sb.subtitleUrl || null,
      })
    }
    db.update(schema.videoComposes)
      .set({ status: 'failed', errorMsg: message, completedAt: now() })
      .where(eq(schema.videoComposes.id, composeId))
      .run()
    throw err
  }
}
