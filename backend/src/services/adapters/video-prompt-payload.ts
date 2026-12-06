import type { VideoGenerationRecord } from './types'
import {
  replaceReferenceTagsWithNames,
  stripLeadingReferenceBlock,
} from '../prompt-reference-parser'

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function parseJsonArray(value: unknown): any[] {
  if (!value) return []
  if (Array.isArray(value)) return value
  try {
    const parsed = JSON.parse(String(value))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function parseJsonObject(value: unknown): Record<string, any> | null {
  if (!value) return null
  if (typeof value === 'object' && !Array.isArray(value)) return value as Record<string, any>
  try {
    const parsed = JSON.parse(String(value))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function referenceRowsFromSnapshot(record: VideoGenerationRecord) {
  const snapshotRows = parseJsonArray(record.referenceSnapshot)
  if (snapshotRows.length) return snapshotRows

  const snapshot = parseJsonObject(record.referenceSnapshot)
  if (!snapshot) return []
  const frames = Array.isArray(snapshot.frames) ? snapshot.frames : []
  const references = Array.isArray(snapshot.references) ? snapshot.references : []
  return [...frames, ...references]
}

function referenceKindLabel(kind: string) {
  const normalized = compact(kind)
  const labels: Record<string, string> = {
    character: '角色参考',
    scene: '场景参考',
    prop: '道具参考',
    custom_reference: '自定义参考',
    prompt_reference: '临时参考',
    storyboard_image: '故事板参考',
    segment_storyboard: '片段故事板参考',
    first_frame: '首帧参考',
    last_frame: '尾帧参考',
    reference_image: '参考图',
  }
  return labels[normalized] || (normalized ? `${normalized}参考` : '参考图')
}

function rowFromSnapshot(item: any, index: number, fallbackImageUrl = '') {
  return {
    index: index + 1,
    refName: compact(item?.refName || item?.ref_name || item?.name || item?.label || item?.kind || `参考图${index + 1}`),
    kind: compact(item?.kind || item?.sourceType || item?.source_type || 'reference'),
    imageUrl: compact(item?.imageUrl || item?.image_url || item?.url || fallbackImageUrl),
  }
}

function normalizeReferenceRows(record: VideoGenerationRecord) {
  const snapshotRows = referenceRowsFromSnapshot(record)
  const imageUrls = parseJsonArray(record.referenceImageUrls)
    .map((item) => compact(item))
    .filter(Boolean)
  if (snapshotRows.length && imageUrls.length) {
    const rowsByImageUrl = new Map<string, any>()
    snapshotRows.forEach((item) => {
      const imageUrl = compact(item?.imageUrl || item?.image_url || item?.url || '')
      if (imageUrl && !rowsByImageUrl.has(imageUrl)) rowsByImageUrl.set(imageUrl, item)
    })
    return imageUrls.map((imageUrl, index) => (
      rowFromSnapshot(rowsByImageUrl.get(imageUrl) || snapshotRows[index] || {}, index, imageUrl)
    )).filter(item => item.refName || item.imageUrl)
  }

  if (snapshotRows.length) {
    return snapshotRows
      .map((item, index) => rowFromSnapshot(item, index, imageUrls[index] || ''))
      .filter(item => item.refName || item.imageUrl)
  }
  return imageUrls.map((imageUrl, index) => ({
    index: index + 1,
    refName: `参考图${index + 1}`,
    kind: 'reference_image',
    imageUrl,
  }))
}

export function buildModelPromptText(record: VideoGenerationRecord) {
  const prompt = stripLeadingReferenceBlock(compact(record.prompt))
  const rows = normalizeReferenceRows(record)
  if (!rows.length) return prompt

  const instruction = replaceReferenceTagsWithNames(
    prompt,
    rows.map(item => item.refName).filter(Boolean),
  )
  const referenceLines = rows.map((item, index) => (
    `图片${index + 1} = ${item.refName || `参考图${index + 1}`}，${referenceKindLabel(item.kind)}`
  ))

  return [
    '参考素材映射：',
    ...referenceLines,
    '',
    '生成指令：',
    instruction,
  ].filter(Boolean).join('\n')
}

export function parseReferenceUrls(raw?: string | null): string[] {
  return parseJsonArray(raw)
    .map((item) => compact(item))
    .filter(Boolean)
}
