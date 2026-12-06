import { db, schema } from '../db/index.js'
import { eq, inArray } from 'drizzle-orm'
import {
  listReferenceEntriesForStoryboard,
  listReferenceEntriesForStoryboards,
  type ReferenceAssetEntry,
} from './asset-reference-names.js'
import { stripLeadingReferenceBlock } from './prompt-reference-parser.js'

export type VideoPromptTargetType = 'storyboard' | 'segment' | 'custom_shot_repair'
export type VideoPromptCompileMode = 'from_scratch' | 'optimize'

export type VideoPromptStructuredInputResult = {
  entityType: 'storyboard' | 'segment' | 'custom_repair_shot'
  entityId: number | null
  templateType: 'video_prompt'
  structuredInput: Record<string, unknown>
  templatePrompt: string
}

function text(value: unknown) {
  return String(value ?? '').trim()
}

function compactLines(lines: unknown[]) {
  return lines.map(text).filter(Boolean).join('\n')
}

function positiveId(value: unknown) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? id : null
}

function firstValue<T>(...values: T[]) {
  return values.find(value => value != null && text(value) !== '')
}

function loadStoryboard(storyboardId?: number | null) {
  if (!storyboardId) return null
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  return storyboard || null
}

function loadScene(sceneId?: number | null) {
  if (!sceneId) return null
  const [scene] = db.select().from(schema.scenes)
    .where(eq(schema.scenes.id, sceneId))
    .all()
  return scene || null
}

function loadSegment(segmentId?: number | null) {
  if (!segmentId) return null
  const [segment] = db.select().from(schema.segments)
    .where(eq(schema.segments.id, segmentId))
    .all()
  return segment || null
}

function loadSegmentStoryboards(segmentId?: number | null) {
  if (!segmentId) return []
  const links = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, segmentId))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  const storyboardIds = links.map(link => link.storyboardId)
  if (!storyboardIds.length) return []
  const storyboards = db.select().from(schema.storyboards)
    .where(inArray(schema.storyboards.id, storyboardIds))
    .all()
  const byId = new Map(storyboards.map(storyboard => [storyboard.id, storyboard]))
  return links
    .map(link => byId.get(link.storyboardId))
    .filter(Boolean)
}

function loadCustomRepairShot(customRepairShotId?: number | null) {
  if (!customRepairShotId) return null
  const [repairShot] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, customRepairShotId))
    .all()
  return repairShot || null
}

export function buildVideoPromptReferenceGroups(entries: ReferenceAssetEntry[]) {
  const imageEntries = entries.filter(item => !!text(item.imageUrl))
  const names = (kind: string) => entries
    .filter(item => item.kind === kind)
    .filter(item => !!text(item.imageUrl))
    .map(item => `@${item.refName}`)
  return {
    characters: names('character'),
    scenes: names('scene'),
    props: names('prop'),
    all: imageEntries.map(item => `@${item.refName}`),
    entries: imageEntries.map(item => ({
      kind: item.kind,
      id: item.id,
      ref_name: item.refName,
      has_image: true,
    })),
  }
}

function storyboardReferenceNames(storyboardId?: number | null) {
  if (!storyboardId) return buildVideoPromptReferenceGroups([])
  return buildVideoPromptReferenceGroups(listReferenceEntriesForStoryboard(storyboardId))
}

function segmentReferenceNames(storyboardIds: number[]) {
  const entriesByStoryboard = listReferenceEntriesForStoryboards(storyboardIds)
  const entries: ReferenceAssetEntry[] = []
  const seen = new Set<string>()
  for (const storyboardId of storyboardIds) {
    for (const entry of entriesByStoryboard.get(storyboardId) || []) {
      const key = `${entry.kind}:${entry.id}:${entry.refName}`
      if (seen.has(key)) continue
      seen.add(key)
      entries.push(entry)
    }
  }
  return buildVideoPromptReferenceGroups(entries)
}

function cleanExistingVideoPrompt(value: unknown) {
  return stripLeadingReferenceBlock(text(value))
}

function resolveCompileMode(input: Record<string, any>): VideoPromptCompileMode {
  return text(input.mode) === 'optimize' ? 'optimize' : 'from_scratch'
}

function renderSegmentShotSheet(shots: any[]) {
  let cursor = 0
  return shots.map((shot: any, index: number) => {
    const duration = Number(shot.duration || 5) || 5
    const start = cursor
    cursor += duration
    const number = String(shot.storyboardNumber || shot.storyboard_number || shot.id || index + 1).padStart(2, '0')
    const title = text(shot.title) || `镜头 #${number}`
    const facts = [
      text(shot.description),
      text(shot.action),
      text(shot.result) ? `结果：${text(shot.result)}` : '',
      text(shot.dialogue) ? `台词：${text(shot.dialogue)}` : '',
      text(shot.atmosphere) ? `情绪：${text(shot.atmosphere)}` : '',
      text(shot.soundEffect || shot.sound_effect) ? `声音：${text(shot.soundEffect || shot.sound_effect)}` : '',
    ].filter(Boolean).join('；')
    return [
      `镜头 #${number}`,
      `${start}-${cursor}秒`,
      title,
      [text(shot.location), text(shot.time)].filter(Boolean).join(' / '),
      [text(shot.shotType || shot.shot_type), text(shot.angle), text(shot.movement)].filter(Boolean).join(' / '),
      facts,
    ].filter(Boolean).join('｜')
  }).join('\n')
}

function renderStoryboardShotSheet(storyboard: Record<string, any>, scene: Record<string, any>) {
  const title = text(storyboard.title) || '当前镜头'
  const facts = [
    text(storyboard.description) ? `画面：${text(storyboard.description)}` : '',
    text(storyboard.action) ? `动作：${text(storyboard.action)}` : '',
    text(storyboard.result) ? `结果：${text(storyboard.result)}` : '',
    text(storyboard.dialogue) ? `台词：${text(storyboard.dialogue)}` : '',
    text(storyboard.atmosphere) ? `情绪：${text(storyboard.atmosphere)}` : '',
    text(storyboard.soundEffect || storyboard.sound_effect) ? `声音：${text(storyboard.soundEffect || storyboard.sound_effect)}` : '',
  ].filter(Boolean).join('；')
  return [
    title,
    [firstValue(storyboard.location, scene.location), firstValue(storyboard.time, scene.time)].filter(Boolean).join(' / '),
    [text(storyboard.shotType || storyboard.shot_type), text(storyboard.angle), text(storyboard.movement)].filter(Boolean).join(' / '),
    facts,
    `时长：${Number(storyboard.videoDuration || storyboard.video_duration || storyboard.duration || 5) || 5}秒`,
  ].filter(Boolean).join('｜')
}

function resolveStoryboardInput(input: Record<string, any>) {
  const storyboard = input.storyboard || loadStoryboard(positiveId(input.storyboardId ?? input.storyboard_id))
  if (!storyboard) return null
  const scene = input.scene || loadScene(positiveId(storyboard.sceneId))
  const refs = input.references || storyboardReferenceNames(storyboard.id)
  return { storyboard, scene, refs }
}

export function buildVideoPromptStructuredInput(input: Record<string, any>): VideoPromptStructuredInputResult {
  const segment = input.segment || loadSegment(positiveId(input.segmentId ?? input.segment_id))
  if (segment) {
    const mode = resolveCompileMode(input)
    const duration = Number(segment.duration || input.duration || 10) || 10
    const targetType = text(input.targetType ?? input.target_type) || 'segment'
    const segmentStoryboards = Array.isArray(input.storyboards)
      ? input.storyboards
      : Array.isArray(segment.storyboards)
        ? segment.storyboards
        : loadSegmentStoryboards(positiveId(segment.id ?? input.segmentId ?? input.segment_id))
    const storyboardIds = segmentStoryboards
      .map((shot: any) => positiveId(shot.id))
      .filter(Boolean) as number[]
    const refs = (input.references || segmentReferenceNames(storyboardIds)) as ReturnType<typeof buildVideoPromptReferenceGroups>
    const storyContext = text(segment.storyContext || segment.story_context)
    const currentPrompt = mode === 'optimize'
      ? cleanExistingVideoPrompt(input.currentPrompt ?? input.current_prompt)
      : ''
    const templatePrompt = compactLines([
      segment.title ? `片段标题：${segment.title}` : '',
      segment.description ? `片段描述：${segment.description}` : '',
      storyContext ? `【剧情上下文】\n${storyContext}` : '',
      currentPrompt ? `【当前Prompt】\n${currentPrompt}` : '',
      segmentStoryboards.length ? `【拍摄单】\n${renderSegmentShotSheet(segmentStoryboards)}` : '',
      refs.characters.length ? `参考角色：${refs.characters.join('、')}` : '',
      refs.scenes.length ? `参考场景：${refs.scenes.join('、')}` : '',
      refs.props.length ? `参考道具：${refs.props.join('、')}` : '',
      `目标类型：${targetType}`,
      `时长：${duration}秒`,
      '视频生成要求：按片段整体节奏组织镜头推进，保持参考图、片段故事板和角色场景道具连续；no subtitles, no captions, no watermark, no UI text',
    ])
    return {
      entityType: 'segment',
      entityId: positiveId(segment.id ?? input.segmentId ?? input.segment_id),
      templateType: 'video_prompt',
      structuredInput: {
        id: positiveId(segment.id ?? input.segmentId ?? input.segment_id),
        title: segment.title || '',
        description: segment.description || '',
        story_context: storyContext,
        current_prompt: currentPrompt,
        mode,
        duration,
        target_type: targetType,
        references: refs.all,
        reference_assets: refs.entries,
        shots: segmentStoryboards.map((shot: any) => ({
          id: positiveId(shot.id),
          title: shot.title || '',
          description: shot.description || '',
          action: shot.action || '',
          result: shot.result || '',
          atmosphere: shot.atmosphere || '',
          dialogue: shot.dialogue || '',
          sound_effect: shot.soundEffect || shot.sound_effect || '',
          shot_type: shot.shotType || shot.shot_type || '',
          angle: shot.angle || '',
          movement: shot.movement || '',
          location: shot.location || '',
          time: shot.time || '',
          duration: Number(shot.duration || 5) || 5,
        })),
      },
      templatePrompt,
    }
  }

  const customRepairShot = input.customRepairShot
    || input.custom_repair_shot
    || loadCustomRepairShot(positiveId(input.customRepairShotId ?? input.custom_repair_shot_id))
  if (customRepairShot) {
    const duration = Number(customRepairShot.duration || input.duration || 5) || 5
    const targetType = text(input.targetType ?? input.target_type) || 'custom_shot_repair'
    const hasInputField = (field: string) => Object.prototype.hasOwnProperty.call(input, field)
    const hasInputFirstFrameUrl = hasInputField('firstFrameUrl') || hasInputField('first_frame_url')
    const hasInputLastFrameUrl = hasInputField('lastFrameUrl') || hasInputField('last_frame_url')
    const referenceMode = text(input.referenceMode ?? input.reference_mode ?? customRepairShot.referenceMode ?? customRepairShot.reference_mode)
    const firstFrameSource = hasInputFirstFrameUrl
      ? (input.firstFrameUrl ?? input.first_frame_url)
      : (referenceMode === 'first_last' ? (customRepairShot.firstFrameUrl ?? customRepairShot.first_frame_url) : '')
    const lastFrameSource = hasInputLastFrameUrl
      ? (input.lastFrameUrl ?? input.last_frame_url)
      : (referenceMode === 'first_last' ? (customRepairShot.lastFrameUrl ?? customRepairShot.last_frame_url) : '')
    const firstFrameUrl = text(firstFrameSource)
    const lastFrameUrl = text(lastFrameSource)
    const existingRepairPrompt = cleanExistingVideoPrompt(customRepairShot.videoPrompt || customRepairShot.video_prompt)
    const templatePrompt = compactLines([
      customRepairShot.title ? `自定义修补镜头标题：${customRepairShot.title}` : '',
      customRepairShot.description ? `画面描述：${customRepairShot.description}` : '',
      existingRepairPrompt ? `已有自定义镜头视频提示词：${existingRepairPrompt}` : '',
      `目标类型：${targetType}`,
      referenceMode ? `参考模式：${referenceMode}` : '',
      firstFrameUrl ? '首帧：已提供' : '',
      lastFrameUrl ? '尾帧：已提供' : '',
      `时长：${duration}秒`,
      '视频生成要求：严格围绕自定义修补镜头执行，保持首尾帧或参考图连续，动作清晰可控；no subtitles, no captions, no watermark, no UI text',
    ])
    return {
      entityType: 'custom_repair_shot',
      entityId: positiveId(customRepairShot.id ?? input.customRepairShotId ?? input.custom_repair_shot_id),
      templateType: 'video_prompt',
      structuredInput: {
        id: positiveId(customRepairShot.id ?? input.customRepairShotId ?? input.custom_repair_shot_id),
        title: customRepairShot.title || '',
        description: customRepairShot.description || '',
        video_prompt: existingRepairPrompt,
        duration,
        target_type: targetType,
        reference_mode: referenceMode,
        first_frame_url_provided: !!firstFrameUrl,
        last_frame_url_provided: !!lastFrameUrl,
      },
      templatePrompt,
    }
  }

  const context = resolveStoryboardInput(input)
  const storyboard = context?.storyboard || {}
  const scene = context?.scene || {}
  const refs = (context?.refs || buildVideoPromptReferenceGroups([])) as ReturnType<typeof buildVideoPromptReferenceGroups>
  const mode = resolveCompileMode(input)
  const duration = Number(input.duration || storyboard.videoDuration || storyboard.video_duration || storyboard.duration || 5) || 5
  const currentPrompt = mode === 'optimize'
    ? cleanExistingVideoPrompt(input.currentPrompt ?? input.current_prompt)
    : ''
  const templatePrompt = compactLines([
    storyboard.title ? `镜头标题：${storyboard.title}` : '',
    currentPrompt ? `【当前Prompt】\n${currentPrompt}` : '',
    `【拍摄单】\n${renderStoryboardShotSheet(storyboard, scene)}`,
    refs.characters.length ? `参考角色：${refs.characters.join('、')}` : '',
    refs.scenes.length ? `参考场景：${refs.scenes.join('、')}` : '',
    refs.props.length ? `参考道具：${refs.props.join('、')}` : '',
    `时长：${duration}秒`,
    '视频生成要求：主体动作明确，镜头运动可执行，保持上一帧/参考图里的角色外观、服装、场景和道具连续；no subtitles, no captions, no watermark, no UI text',
  ])
  return {
    entityType: 'storyboard',
    entityId: positiveId(storyboard.id ?? input.storyboardId ?? input.storyboard_id),
    templateType: 'video_prompt',
    structuredInput: {
      id: positiveId(storyboard.id ?? input.storyboardId ?? input.storyboard_id),
      title: storyboard.title || '',
      description: storyboard.description || '',
      current_prompt: currentPrompt,
      mode,
      action: storyboard.action || '',
      result: storyboard.result || '',
      atmosphere: storyboard.atmosphere || '',
      dialogue: storyboard.dialogue || '',
      duration,
      references: refs.all,
      reference_assets: refs.entries,
      shot_type: storyboard.shotType || storyboard.shot_type || '',
      angle: storyboard.angle || '',
      movement: storyboard.movement || '',
      location: firstValue(storyboard.location, scene.location) || '',
      time: firstValue(storyboard.time, scene.time) || '',
      sound_effect: storyboard.soundEffect || storyboard.sound_effect || '',
    },
    templatePrompt,
  }
}
