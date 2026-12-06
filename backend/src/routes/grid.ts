import { Hono } from 'hono'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, badRequest, now } from '../utils/response.js'
import { generateImage } from '../services/image-generation.js'
import { getGridCellSize, replaceGridCell, splitGridImage } from '../services/grid-split.js'
import { createAgent } from '../agents/index.js'
import { logTaskError, logTaskPayload, logTaskProgress } from '../utils/task-logger.js'
import { requireStoryboardsInUnlockedVersion } from '../services/storyboard-versions.js'
import { invalidateStoryboardOutputs } from '../services/pipeline-governance.js'
import { requireActiveDrama } from '../services/production-guards.js'
import {
  canonicalizeStoryboardBindings,
  listCanonicalDramaAssets,
} from '../services/asset-library-read-bridge.js'
import { listGridPromptReferenceEntries } from '../services/prompt-references.js'

const app = new Hono()

const POSITIONS = [
  'top-left', 'top-right', 'top-center',
  'center-left', 'center', 'center-right',
  'bottom-left', 'bottom-center', 'bottom-right',
]
const GRID_ASSIGNMENT_FRAME_TYPES = new Set(['first_frame', 'last_frame', 'reference'])

function posLabel(i: number, rows: number, cols: number) {
  const r = Math.floor(i / cols), c = i % cols
  return `row ${r + 1} col ${c + 1}`
}

function cellLabel(i: number, rows: number, cols: number) {
  return `格${i + 1}（${posLabel(i, rows, cols)}）`
}

function safeParseJsonArray(value: any): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter(Boolean) : []
  } catch {
    return []
  }
}

function parseCellEditFrameType(value: string) {
  const match = String(value || '').match(/^cell_edit:(\d+):(\d+)x(\d+):(\d+)$/)
  if (!match) return null
  return {
    baseImageGenerationId: Number(match[1]) || 0,
    rows: Number(match[2]) || 0,
    cols: Number(match[3]) || 0,
    cellIndex: Number(match[4]) || 0,
  }
}

function parseReferenceGenerationIds(value: any): number[] {
  return safeParseJsonArray(value)
    .map(item => Number(item))
    .filter(id => Number.isFinite(id) && id > 0)
}

function isExplicitCrossDrama(left?: number | null, right?: number | null) {
  const a = Number(left || 0)
  const b = Number(right || 0)
  return !!a && !!b && a !== b
}

function requireActiveDramaIfPresent(dramaId?: number | null) {
  const id = Number(dramaId || 0)
  if (id) requireActiveDrama(id)
}

function requireActiveImageDrama(record: { dramaId?: number | null } | null | undefined) {
  requireActiveDramaIfPresent(record?.dramaId)
}

function commonEpisodeId(rows: Array<{ episodeId?: number | null }>) {
  const ids = [...new Set(rows.map(row => Number(row.episodeId || 0)).filter(Boolean))]
  return ids.length === 1 ? ids[0] : undefined
}

function collectGridLineage(startImageGenerationId: number) {
  const gridIds = new Set<number>()
  const cellEditIds = new Set<number>()
  const selectedCellEditIds = new Map<number, number>()
  const seen = new Set<number>()
  let currentId = startImageGenerationId

  while (currentId && !seen.has(currentId)) {
    seen.add(currentId)
    const [record] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, currentId)).all()
    if (!record) break
    gridIds.add(record.id)

    if (record.imageType !== 'grid_cell_composite') break
    const refs = parseReferenceGenerationIds(record.referenceImages)
    const cellEditId = refs[refs.length - 1]
    if (!cellEditId) break
    cellEditIds.add(cellEditId)

    const [cellRecord] = db.select().from(schema.imageGenerations)
      .where(eq(schema.imageGenerations.id, cellEditId)).all()
    const meta = parseCellEditFrameType(cellRecord?.frameType || '')
    if (!meta?.baseImageGenerationId) break
    if (!selectedCellEditIds.has(meta.cellIndex)) {
      selectedCellEditIds.set(meta.cellIndex, cellEditId)
    }
    currentId = meta.baseImageGenerationId
  }

  return { gridIds, cellEditIds, selectedCellEditIds }
}

function getStoryboardCharacterIds(storyboardIds: number[]) {
  if (!storyboardIds.length) return new Map<number, number[]>()
  const links = db.select().from(schema.storyboardCharacters)
    .where(inArray(schema.storyboardCharacters.storyboardId, storyboardIds))
    .all()
  const map = new Map<number, number[]>()
  for (const link of links) {
    const arr = map.get(link.storyboardId) || []
    arr.push(link.characterId)
    map.set(link.storyboardId, arr)
  }
  return map
}

function getStoryboardPropIds(storyboardIds: number[]) {
  if (!storyboardIds.length) return new Map<number, number[]>()
  const links = db.select().from(schema.storyboardProps)
    .where(inArray(schema.storyboardProps.storyboardId, storyboardIds))
    .all()
  const map = new Map<number, number[]>()
  for (const link of links) {
    const arr = map.get(link.storyboardId) || []
    arr.push(link.propId)
    map.set(link.storyboardId, arr)
  }
  return map
}

interface GridStoryboardBinding {
  sceneId: number | null
  characterIds: number[]
  propIds: number[]
}

function resolveGridDramaId(storyboards: any[], explicitDramaId: number) {
  if (explicitDramaId > 0) return explicitDramaId
  const episodeId = Number(storyboards[0]?.episodeId || 0)
  if (!episodeId) return 0
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  return episode?.dramaId || 0
}

function buildGridStoryboardBindings(storyboards: any[], dramaId: number) {
  const rawCharacterIds = getStoryboardCharacterIds(storyboards.map((sb) => sb.id))
  const rawPropIds = getStoryboardPropIds(storyboards.map((sb) => sb.id))
  const bindings = new Map<number, GridStoryboardBinding>()
  for (const storyboard of storyboards) {
    const normalized = dramaId
      ? canonicalizeStoryboardBindings({
        dramaId,
        sceneId: storyboard.sceneId,
        characterIds: rawCharacterIds.get(storyboard.id) || [],
        propIds: rawPropIds.get(storyboard.id) || [],
      })
      : {
        sceneId: storyboard.sceneId || null,
        characterIds: [...new Set((rawCharacterIds.get(storyboard.id) || []).filter(Boolean))],
        propIds: [...new Set((rawPropIds.get(storyboard.id) || []).filter(Boolean))],
      }
    bindings.set(storyboard.id, {
      sceneId: normalized.sceneId,
      characterIds: normalized.characterIds,
      propIds: normalized.propIds,
    })
  }
  return bindings
}

function collectGridReferenceAssets(
  storyboards: any[],
  dramaId: number,
  storyboardBindings: Map<number, GridStoryboardBinding>,
) {
  const sceneIds = [...new Set(
    storyboards
      .map((sb) => storyboardBindings.get(sb.id)?.sceneId || null)
      .filter(Boolean),
  )] as number[]
  const characterIds = [...new Set(
    Array.from(storyboardBindings.values()).flatMap((binding) => binding.characterIds).filter(Boolean),
  )]
  const propIds = [...new Set(
    Array.from(storyboardBindings.values()).flatMap((binding) => binding.propIds).filter(Boolean),
  )]

  const canonicalScenes = dramaId
    ? listCanonicalDramaAssets({ dramaId, kind: 'scene' })
    : []
  const canonicalCharacters = dramaId
    ? listCanonicalDramaAssets({ dramaId, kind: 'character' })
    : []
  const canonicalProps = dramaId
    ? listCanonicalDramaAssets({ dramaId, kind: 'prop' })
    : []
  const sceneById = new Map(canonicalScenes.map((scene) => [scene.id, scene]))
  const characterById = new Map(canonicalCharacters.map((character) => [character.id, character]))
  const propById = new Map(canonicalProps.map((prop) => [prop.id, prop]))

  const scenes = dramaId
    ? sceneIds
      .map((sceneId) => sceneById.get(sceneId))
      .filter((scene): scene is NonNullable<typeof scene> => !!scene)
    : (sceneIds.length
      ? db.select().from(schema.scenes).where(inArray(schema.scenes.id, sceneIds)).all()
      : [])
  const characters = dramaId
    ? characterIds
      .map((characterId) => characterById.get(characterId))
      .filter((character): character is NonNullable<typeof character> => !!character)
    : (characterIds.length
      ? db.select().from(schema.characters).where(inArray(schema.characters.id, characterIds)).all()
      : [])
  const props = dramaId
    ? propIds
      .map((propId) => propById.get(propId))
      .filter((prop): prop is NonNullable<typeof prop> => !!prop)
    : (propIds.length
      ? db.select().from(schema.props).where(inArray(schema.props.id, propIds)).all()
      : [])

  const assets: Array<{
    path: string
    label: string
    kind: 'scene' | 'character' | 'prop' | 'storyboard' | 'prompt_reference'
    sceneId?: number
    characterId?: number
    propId?: number
    storyboardId?: number
    promptReferenceId?: number
  }> = []
  const seen = new Set<string>()
  const pushAsset = (
    path: string | null | undefined,
    label: string,
    kind: 'scene' | 'character' | 'prop' | 'storyboard' | 'prompt_reference',
    extra: { sceneId?: number; characterId?: number; propId?: number; storyboardId?: number; promptReferenceId?: number } = {},
  ) => {
    if (!path || seen.has(path) || assets.length >= 6) return
    seen.add(path)
    assets.push({ path, label, kind, ...extra })
  }

  for (const sb of storyboards) {
    pushAsset(sb.firstFrameImage, `镜头${sb.storyboardNumber}首帧`, 'storyboard', { storyboardId: sb.id })
    pushAsset(sb.lastFrameImage, `镜头${sb.storyboardNumber}尾帧`, 'storyboard', { storyboardId: sb.id })
    pushAsset(sb.composedImage, `镜头${sb.storyboardNumber}镜头图`, 'storyboard', { storyboardId: sb.id })
    for (const ref of safeParseJsonArray(sb.referenceImages)) {
      pushAsset(ref, `镜头${sb.storyboardNumber}参考图`, 'storyboard', { storyboardId: sb.id })
    }
  }
  for (const scene of scenes) {
    pushAsset(scene.localPath || scene.imageUrl, `${scene.location}${scene.time ? `（${scene.time}）` : ''}场景`, 'scene', { sceneId: scene.id })
  }
  for (const char of characters) {
    pushAsset(char.localPath || char.imageUrl, `${char.name}角色`, 'character', { characterId: char.id })
  }
  for (const prop of props) {
    pushAsset(prop.localPath || prop.imageUrl, `${prop.name}道具`, 'prop', { propId: prop.id })
  }
  for (const ref of listGridPromptReferenceEntries(storyboards.map((sb) => sb.id), dramaId)) {
    pushAsset(ref.localPath || ref.url, `${ref.name}临时参考`, 'prompt_reference', { promptReferenceId: ref.id })
  }

  return assets.map((asset, index) => ({
    ...asset,
    imageIndex: index + 1,
    imageLabel: `图片${index + 1}`,
  }))
}

function buildReferenceLegend(referenceAssets: Array<{ imageLabel: string; label: string }>) {
  if (!referenceAssets.length) return ''
  return referenceAssets.map((asset) => `${asset.imageLabel}=${asset.label}`).join('；')
}

function buildStoryboardReferenceHints(
  sb: any,
  referenceAssets: Array<{ path: string; label: string; kind: string; imageLabel: string; sceneId?: number; characterId?: number; propId?: number; storyboardId?: number; promptReferenceId?: number }>,
  storyboardBindings: Map<number, GridStoryboardBinding>,
) {
  const hints: string[] = []
  const binding: GridStoryboardBinding = storyboardBindings.get(sb.id) || {
    sceneId: sb.sceneId || null,
    characterIds: [],
    propIds: [],
  }

  for (const asset of referenceAssets) {
    if (asset.kind === 'scene' && binding.sceneId && asset.sceneId === binding.sceneId) {
      hints.push(`${asset.imageLabel}（${asset.label}）`)
    }
    if (asset.kind === 'character') {
      if (asset.characterId && binding.characterIds.includes(asset.characterId)) {
        hints.push(`${asset.imageLabel}（${asset.label}）`)
      }
    }
    if (asset.kind === 'prop') {
      if (asset.propId && binding.propIds.includes(asset.propId)) {
        hints.push(`${asset.imageLabel}（${asset.label}）`)
      }
    }
    if (asset.kind === 'storyboard' && asset.storyboardId === sb.id) {
      hints.push(`${asset.imageLabel}（${asset.label}）`)
    }
    if (asset.kind === 'prompt_reference') {
      hints.push(`${asset.imageLabel}（${asset.label}）`)
    }
  }

  return [...new Set(hints)].slice(0, 4)
}

// Build prompt based on mode
function buildGridPrompt(
  mode: string,
  storyboards: any[],
  rows: number,
  cols: number,
  dramaStyle: string,
  referenceAssets: Array<{ path: string; label: string; kind: string; imageLabel: string }>,
  storyboardBindings: Map<number, GridStoryboardBinding>,
): string {
  const style = dramaStyle || 'cinematic'
  const legend = buildReferenceLegend(referenceAssets)

  if (mode === 'first_frame') {
    // Each cell = one shot's first frame
    const cells = storyboards.map((sb, i) => {
      const desc = sb.imagePrompt || sb.description || sb.title || `shot ${i + 1}`
      const refs = buildStoryboardReferenceHints(sb, referenceAssets, storyboardBindings)
      return `${cellLabel(i, rows, cols)}: ${refs.length ? `参考${refs.join('、')}，` : ''}${desc}`
    })
    return [
      `${rows}x${cols} grid layout, consistent art style, ${style},`,
      legend ? `参考图映射：${legend}` : '',
      '当画面涉及角色、场景或道具时，优先使用对应的图片编号来约束一致性。',
      ...cells,
      'high quality, cinematic lighting, no text, no watermark',
    ].filter(Boolean).join('\n')
  }

  if (mode === 'first_last') {
    // Fill the selected grid using first/last-frame style cues, but do not force Nx2 layout.
    const totalCells = rows * cols
    const cells = Array.from({ length: totalCells }, (_, i) => {
      const sb = storyboards[i % storyboards.length]
      const desc = sb.imagePrompt || sb.description || sb.title || `shot ${i + 1}`
      const action = sb.action || sb.movement || ''
      const refs = buildStoryboardReferenceHints(sb, referenceAssets, storyboardBindings)
      const frameHint = i % 2 === 0
        ? 'opening moment'
        : `${action ? `${action}, ` : ''}closing moment, subtle motion change`
      return `${cellLabel(i, rows, cols)}: ${refs.length ? `参考${refs.join('、')}，` : ''}${desc}, ${frameHint}`
    })
    return [
      `${rows}x${cols} grid layout, consistent art style, ${style},`,
      legend ? `参考图映射：${legend}` : '',
      'first/last frame visual rhythm, alternating opening and closing beats across the grid,',
      ...cells,
      'continuous motion implied between left and right, high quality, no text',
    ].filter(Boolean).join('\n')
  }

  if (mode === 'multi_ref') {
    // All cells are different angles/compositions of the same shot
    const sb = storyboards[0]
    const desc = sb.imagePrompt || sb.description || sb.title || 'scene'
    const angles = [
      'wide establishing shot', 'medium shot character focus',
      'close-up detail', 'dramatic low angle', 'over-the-shoulder view',
      'bird eye view', 'side profile', 'atmospheric detail',
      'extreme close-up', 'dutch angle', 'silhouette shot',
      'depth of field focus', 'symmetrical composition', 'leading lines',
      'negative space', 'high angle looking down', 'ground level',
      'panoramic wide', 'intimate two-shot', 'reflection shot',
      'shadow play', 'backlit silhouette', 'macro detail',
      'split lighting', 'rim light portrait',
    ]
    const totalCells = rows * cols
    const cells = Array.from({ length: totalCells }, (_, i) => {
      return `${cellLabel(i, rows, cols)}: ${legend ? `参考${legend}，` : ''}${desc}, ${angles[i % angles.length]}`
    })
    return [
      `${rows}x${cols} grid layout, same scene different angles and compositions, ${style},`,
      legend ? `参考图映射：${legend}` : '',
      `main scene: ${desc},`,
      ...cells,
      'consistent lighting and color palette, high quality, no text',
    ].filter(Boolean).join('\n')
  }

  return `${rows}x${cols} grid, ${style}, storyboard frames, high quality`
}

function buildGridCellPrompts(
  mode: string,
  storyboards: any[],
  rows: number,
  cols: number,
  referenceAssets: Array<{ path: string; label: string; kind: string; imageLabel: string }>,
  storyboardBindings: Map<number, GridStoryboardBinding>,
) {
  if (!storyboards.length) return []

  if (mode === 'multi_ref') {
    const sb = storyboards[0]
    const desc = sb.imagePrompt || sb.description || sb.title || 'scene'
    const angles = [
      'wide establishing shot', 'medium shot character focus',
      'close-up detail', 'dramatic low angle', 'over-the-shoulder view',
      'bird eye view', 'side profile', 'atmospheric detail',
      'extreme close-up', 'dutch angle', 'silhouette shot',
      'depth of field focus', 'symmetrical composition', 'leading lines',
      'negative space', 'high angle looking down', 'ground level',
      'panoramic wide', 'intimate two-shot', 'reflection shot',
      'shadow play', 'backlit silhouette', 'macro detail',
      'split lighting', 'rim light portrait',
    ]
    return Array.from({ length: rows * cols }, (_, i) => ({
      shot_number: sb.storyboardNumber,
      frame_type: 'reference',
      prompt: `${cellLabel(i, rows, cols)}: ${buildStoryboardReferenceHints(sb, referenceAssets, storyboardBindings).join('、')}${buildStoryboardReferenceHints(sb, referenceAssets, storyboardBindings).length ? '，' : ''}${desc}, ${angles[i % angles.length]}`,
    }))
  }

  if (mode === 'first_last') {
    return Array.from({ length: rows * cols }, (_, i) => {
      const sb = storyboards[i % storyboards.length]
      const desc = sb.imagePrompt || sb.description || sb.title || `shot ${sb.storyboardNumber || ''}`
      const motion = sb.action || sb.movement || ''
      const refs = buildStoryboardReferenceHints(sb, referenceAssets, storyboardBindings)
      const isFirst = i % 2 === 0
      return {
        shot_number: sb.storyboardNumber,
        frame_type: isFirst ? 'first_frame' : 'last_frame',
        prompt: isFirst
          ? `${cellLabel(i, rows, cols)}，首帧：${refs.length ? `参考${refs.join('、')}，` : ''}${desc}${sb.location ? `, ${sb.location}` : ''}${sb.shotType ? `, ${sb.shotType}` : ''}`
          : `${cellLabel(i, rows, cols)}，尾帧：${refs.length ? `参考${refs.join('、')}，` : ''}${desc}${motion ? `, ${motion}` : ''}${sb.location ? `, ${sb.location}` : ''}${sb.shotType ? `, ${sb.shotType}` : ''}`,
      }
    })
  }

  return storyboards.slice(0, rows * cols).map((sb, index) => {
    const desc = sb.imagePrompt || sb.description || sb.title || `shot ${sb.storyboardNumber || ''}`
    const refs = buildStoryboardReferenceHints(sb, referenceAssets, storyboardBindings)
    return {
      shot_number: sb.storyboardNumber,
      frame_type: 'first_frame',
      prompt: `${cellLabel(index, rows, cols)}：${refs.length ? `参考${refs.join('、')}，` : ''}${desc}${sb.location ? `, ${sb.location}` : ''}${sb.shotType ? `, ${sb.shotType}` : ''}, opening scene`,
    }
  })
}

function extractJsonCandidate(text: string) {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i)
  if (fenced?.[1]) return fenced[1].trim()

  const plain = text.match(/\{[\s\S]*\}/)
  return plain?.[0]?.trim() || ''
}

function normalizeGridPayload(payload: any) {
  if (!payload || typeof payload !== 'object') return null
  const gridPrompt = typeof payload.grid_prompt === 'string'
    ? payload.grid_prompt.trim()
    : typeof payload.gridPrompt === 'string'
      ? payload.gridPrompt.trim()
      : ''
  const rawCells = Array.isArray(payload.cell_prompts)
    ? payload.cell_prompts
    : Array.isArray(payload.cellPrompts)
      ? payload.cellPrompts
      : []
  const cellPrompts = rawCells.map((cell: any) => ({
    shot_number: Number(cell?.shot_number ?? cell?.shotNumber ?? 0) || 0,
    frame_type: String(cell?.frame_type ?? cell?.frameType ?? 'first_frame'),
    prompt: String(cell?.prompt ?? '').trim(),
  })).filter((cell: any) => cell.prompt)

  if (!gridPrompt) return null
  return { grid_prompt: gridPrompt, cell_prompts: cellPrompts }
}

function findGridPayload(value: any): { grid_prompt: string; cell_prompts: any[] } | null {
  if (!value) return null

  const normalized = normalizeGridPayload(value)
  if (normalized) return normalized

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed || trimmed === 'null') return null
    try {
      const parsed = JSON.parse(trimmed)
      return findGridPayload(parsed)
    } catch {
      const candidate = extractJsonCandidate(trimmed)
      if (!candidate) return null
      try {
        return findGridPayload(JSON.parse(candidate))
      } catch {
        return null
      }
    }
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findGridPayload(item)
      if (found) return found
    }
    return null
  }

  if (typeof value === 'object') {
    for (const nested of Object.values(value)) {
      const found = findGridPayload(nested)
      if (found) return found
    }
  }

  return null
}

async function tryAgentGridPrompt(
  episodeId: number,
  dramaId: number,
  storyboardIds: number[],
  rows: number,
  cols: number,
  mode: string,
  referenceLegend: string,
) {
  const agent = createAgent('grid_prompt_generator', episodeId, dramaId)
  if (!agent) return null

  const result = await agent.generate(
    [{
      role: 'user',
      content: [
        '请为宫格图生成提示词，并优先调用工具完成。',
        `选中镜头ID：${JSON.stringify(storyboardIds)}`,
        `行数：${rows}`,
        `列数：${cols}`,
        `模式：${mode}`,
        referenceLegend ? `参考图映射：${referenceLegend}` : '',
        '当提示词涉及到某个角色、场景或道具时，直接把对应的图片编号写进提示词，例如：图片1中的角色A站了起来，图片3中的房间场景，图片4中的关键道具。不要只写名字，不写图片编号。',
        `必须严格按 ${rows}x${cols} 生成，总共 exactly ${rows * cols} visible panels。不要合并格子，不要缺格。`,
        '必须返回 JSON，结构为：{"grid_prompt":"...","cell_prompts":[{"shot_number":1,"frame_type":"first_frame","prompt":"..."}]}',
      ].join('\n'),
    }],
    { maxSteps: 10 },
  )

  const fromTools = findGridPayload(result.toolResults)
  if (fromTools) return fromTools

  const fromText = findGridPayload(result.text)
  if (fromText) return fromText

  return null
}

// POST /grid/prompt
app.post('/prompt', async (c) => {
  const body = await c.req.json()
  const {
    storyboard_ids,
    drama_id,
    episode_id,
    rows,
    cols,
    mode = 'first_frame',
  } = body

  if (!storyboard_ids?.length) return badRequest(c, 'storyboard_ids required')
  if (!rows || !cols) return badRequest(c, 'rows and cols required')

  let storyboards
  try {
    storyboards = requireStoryboardsInUnlockedVersion(storyboard_ids)
  } catch (error: any) {
    return badRequest(c, error?.message || '历史分镜版本为只读')
  }

  if (!storyboards.length) return badRequest(c, 'No storyboards found')

  const actualCols = cols
  const actualRows = rows
  const resolvedEpisodeId = Number(episode_id || storyboards[0]?.episodeId || 0)
  if (!resolvedEpisodeId) {
    return badRequest(c, 'episode_id required')
  }
  const resolvedDramaId = resolveGridDramaId(storyboards, Number(drama_id || 0))
  try {
    requireActiveDramaIfPresent(resolvedDramaId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  const storyboardBindings = buildGridStoryboardBindings(storyboards, resolvedDramaId)
  const referenceAssets = collectGridReferenceAssets(storyboards, resolvedDramaId, storyboardBindings)
  const referenceLegend = buildReferenceLegend(referenceAssets)
  let dramaStyle = ''
  if (resolvedDramaId) {
    const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, resolvedDramaId)).all()
    dramaStyle = drama?.style || ''
  }

  try {
    const agentPayload = await tryAgentGridPrompt(
      resolvedEpisodeId,
      resolvedDramaId,
      storyboard_ids,
      actualRows,
      actualCols,
      mode,
      referenceLegend,
    )

    if (agentPayload?.grid_prompt) {
      logTaskProgress('GridPrompt', 'agent-success', {
        episodeId: resolvedEpisodeId,
        dramaId: drama_id,
        mode,
        rows: actualRows,
        cols: actualCols,
        storyboardCount: storyboard_ids.length,
      })
      logTaskPayload('GridPrompt', 'agent-result', agentPayload)
      return success(c, {
        ...agentPayload,
        source: 'agent',
        grid: { rows: actualRows, cols: actualCols },
        storyboard_ids,
        mode,
      })
    }
  } catch (err: any) {
    logTaskError('GridPrompt', 'agent-failed', {
      episodeId: resolvedEpisodeId,
      dramaId: drama_id,
      error: err.message,
    })
  }

  const gridPrompt = buildGridPrompt(mode, storyboards, actualRows, actualCols, dramaStyle, referenceAssets, storyboardBindings)
  const cellPrompts = buildGridCellPrompts(mode, storyboards, actualRows, actualCols, referenceAssets, storyboardBindings)
  logTaskProgress('GridPrompt', 'fallback-used', {
    episodeId: resolvedEpisodeId,
    dramaId: drama_id,
    mode,
    rows: actualRows,
    cols: actualCols,
    storyboardCount: storyboard_ids.length,
  })

  return success(c, {
    grid_prompt: gridPrompt,
    cell_prompts: cellPrompts,
    source: 'fallback',
    grid: { rows: actualRows, cols: actualCols },
    storyboard_ids,
    mode,
  })
})

// POST /grid/generate
app.post('/generate', async (c) => {
  const body = await c.req.json()
  const {
    storyboard_ids,
    drama_id,
    rows,
    cols,
    mode = 'first_frame', // first_frame | first_last | multi_ref
    custom_prompt,
  } = body

  if (!storyboard_ids?.length) return badRequest(c, 'storyboard_ids required')
  if (!rows || !cols) return badRequest(c, 'rows and cols required')

  let storyboards
  try {
    storyboards = requireStoryboardsInUnlockedVersion(storyboard_ids)
  } catch (error: any) {
    return badRequest(c, error?.message || '历史分镜版本为只读')
  }

  if (!storyboards.length) return badRequest(c, 'No storyboards found')

  const resolvedDramaId = resolveGridDramaId(storyboards, Number(drama_id || 0))
  try {
    requireActiveDramaIfPresent(resolvedDramaId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  const storyboardBindings = buildGridStoryboardBindings(storyboards, resolvedDramaId)
  let dramaStyle = ''
  if (resolvedDramaId) {
    const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, resolvedDramaId)).all()
    dramaStyle = drama?.style || ''
  }

  const referenceAssets = collectGridReferenceAssets(storyboards, resolvedDramaId, storyboardBindings)
  const prompt = custom_prompt || buildGridPrompt(mode, storyboards, rows, cols, dramaStyle, referenceAssets, storyboardBindings)
  const referenceImages = referenceAssets.map((asset) => asset.path)
  const episodeId = commonEpisodeId(storyboards)

  // Size: first_last mode uses Nx2 layout
  const cellW = 960, cellH = 540
  const actualCols = cols
  const actualRows = rows
  const size = `${cellW * actualCols}x${cellH * actualRows}`

  try {
    const genId = await generateImage({
      dramaId: resolvedDramaId || undefined,
      episodeId,
      prompt,
      size,
      frameType: `grid_${mode}_${actualRows}x${actualCols}`,
      referenceImages,
    })

    logTaskProgress('GridGenerate', 'reference-images', {
      dramaId: resolvedDramaId,
      mode,
      rows: actualRows,
      cols: actualCols,
      referenceCount: referenceImages.length,
    })

    return success(c, {
      image_generation_id: genId,
      grid: { rows: actualRows, cols: actualCols },
      mode,
      storyboard_ids,
      prompt,
      reference_images: referenceImages,
    })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /grid/edit-cell
app.post('/edit-cell', async (c) => {
  const body = await c.req.json()
  const {
    image_generation_id,
    drama_id,
    rows,
    cols,
    cell_index,
    prompt,
    reference_images,
    config_id,
  } = body

  if (!image_generation_id) return badRequest(c, 'image_generation_id required')
  if (!rows || !cols) return badRequest(c, 'rows and cols required')
  if (cell_index == null) return badRequest(c, 'cell_index required')
  if (!prompt?.trim()) return badRequest(c, 'prompt required')

  const [baseRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, Number(image_generation_id))).all()
  if (!baseRecord) return badRequest(c, 'Base grid image not found')
  try {
    requireActiveImageDrama(baseRecord)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  if (baseRecord.status !== 'completed') return badRequest(c, `Image status: ${baseRecord.status}`)
  if (!baseRecord.localPath) return badRequest(c, 'No local grid image file')
  const requestedDramaId = Number(drama_id || 0)
  if (isExplicitCrossDrama(baseRecord.dramaId, requestedDramaId)) {
    return badRequest(c, 'Cannot edit a grid image from another drama')
  }

  try {
    const cellSize = await getGridCellSize(baseRecord.localPath, Number(rows), Number(cols))
    try {
      requireActiveImageDrama(baseRecord)
    } catch (error: any) {
      return badRequest(c, error?.message || 'Drama not found')
    }
    const refs = [
      baseRecord.localPath,
      ...(Array.isArray(reference_images) ? reference_images : []),
    ].map((item) => String(item || '').replace(/^\//, '').trim()).filter(Boolean)

    const genId = await generateImage({
      dramaId: Number(baseRecord.dramaId || requestedDramaId || 0) || undefined,
      episodeId: baseRecord.episodeId || undefined,
      imageType: 'grid_cell_edit',
      frameType: `cell_edit:${baseRecord.id}:${Number(rows)}x${Number(cols)}:${Number(cell_index)}`,
      prompt: String(prompt).trim(),
      label: `格${Number(cell_index) + 1}重绘`,
      size: `${cellSize.width}x${cellSize.height}`,
      referenceImages: [...new Set(refs)].slice(0, 6),
      configId: config_id != null ? Number(config_id) : undefined,
    })

    return success(c, {
      cell_image_generation_id: genId,
      base_image_generation_id: baseRecord.id,
      rows: Number(rows),
      cols: Number(cols),
      cell_index: Number(cell_index),
    })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /grid/cell-history
app.get('/cell-history', async (c) => {
  const imageGenerationId = Number(c.req.query('image_generation_id') || 0)
  const rows = Number(c.req.query('rows') || 0)
  const cols = Number(c.req.query('cols') || 0)
  const cellIndex = Number(c.req.query('cell_index') || 0)
  if (!imageGenerationId) return badRequest(c, 'image_generation_id required')
  if (!rows || !cols) return badRequest(c, 'rows and cols required')

  const [baseRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, imageGenerationId)).all()
  if (!baseRecord) return badRequest(c, 'Base grid image not found')
  try {
    requireActiveImageDrama(baseRecord)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }

  const lineage = collectGridLineage(imageGenerationId)
  const conditions = [
    eq(schema.imageGenerations.imageType, 'grid_cell_edit'),
    eq(schema.imageGenerations.status, 'completed'),
  ]
  if (baseRecord.dramaId) conditions.push(eq(schema.imageGenerations.dramaId, baseRecord.dramaId))

  const selectedCellEditId = lineage.selectedCellEditIds.get(cellIndex) || 0

  const rowsForCell = db.select().from(schema.imageGenerations)
    .where(and(...conditions))
    .orderBy(desc(schema.imageGenerations.id))
    .all()
    .filter((record) => {
      if (!record.localPath) return false
      const meta = parseCellEditFrameType(record.frameType || '')
      if (!meta) return false
      return meta.rows === rows
        && meta.cols === cols
        && meta.cellIndex === cellIndex
        && (lineage.gridIds.has(meta.baseImageGenerationId) || lineage.cellEditIds.has(record.id))
    })
    .map((record) => {
      const meta = parseCellEditFrameType(record.frameType || '')
      return {
        id: record.id,
        cell_index: cellIndex,
        base_image_generation_id: meta?.baseImageGenerationId || null,
        local_path: record.localPath,
        image_url: record.imageUrl,
        label: record.label,
        prompt: record.prompt,
        created_at: record.createdAt,
        selected: record.id === selectedCellEditId,
      }
    })

  return success(c, rowsForCell)
})

// POST /grid/apply-cell
app.post('/apply-cell', async (c) => {
  const body = await c.req.json()
  const imageGenerationId = Number(body.image_generation_id || 0)
  const cellImageGenerationId = Number(body.cell_image_generation_id || 0)
  const rows = Number(body.rows || 0)
  const cols = Number(body.cols || 0)
  const cellIndex = Number(body.cell_index || 0)
  if (!imageGenerationId) return badRequest(c, 'image_generation_id required')
  if (!cellImageGenerationId) return badRequest(c, 'cell_image_generation_id required')
  if (!rows || !cols) return badRequest(c, 'rows and cols required')

  const [baseRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, imageGenerationId)).all()
  if (!baseRecord) return badRequest(c, 'Base grid image not found')
  try {
    requireActiveImageDrama(baseRecord)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  if (baseRecord.status !== 'completed') return badRequest(c, `Image status: ${baseRecord.status}`)
  if (!baseRecord.localPath) return badRequest(c, 'No local grid image file')

  const [cellRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, cellImageGenerationId)).all()
  if (!cellRecord) return badRequest(c, 'Cell image generation not found')
  try {
    requireActiveImageDrama(cellRecord)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  if (cellRecord.status !== 'completed') return badRequest(c, `Cell image status: ${cellRecord.status}`)
  if (!cellRecord.localPath) return badRequest(c, 'No local cell image file')
  if (baseRecord.dramaId && cellRecord.dramaId && baseRecord.dramaId !== cellRecord.dramaId) {
    return badRequest(c, 'Cannot apply a cell image from another drama')
  }

  const meta = parseCellEditFrameType(cellRecord.frameType || '')
  if (!meta) return badRequest(c, 'Not a grid cell edit generation')
  if (meta.rows !== rows || meta.cols !== cols || meta.cellIndex !== cellIndex) {
    return badRequest(c, 'Cell version does not match the selected grid cell')
  }

  try {
    const composite = await replaceGridCell(
      baseRecord.localPath,
      cellRecord.localPath,
      rows,
      cols,
      cellIndex,
    )
    try {
      requireActiveImageDrama(baseRecord)
      requireActiveImageDrama(cellRecord)
    } catch (error: any) {
      return badRequest(c, error?.message || 'Drama not found')
    }
    if (baseRecord.dramaId && cellRecord.dramaId && baseRecord.dramaId !== cellRecord.dramaId) {
      return badRequest(c, 'Cannot apply a cell image from another drama')
    }
    const ts = now()
    const result = db.insert(schema.imageGenerations).values({
      dramaId: baseRecord.dramaId || cellRecord.dramaId,
      imageType: 'grid_cell_composite',
      frameType: `grid_edit_${rows}x${cols}`,
      prompt: cellRecord.prompt,
      label: `格${cellIndex + 1}使用历史版本`,
      size: `${composite.width}x${composite.height}`,
      localPath: composite.localPath,
      status: 'completed',
      referenceImages: JSON.stringify([baseRecord.id, cellRecord.id]),
      createdAt: ts,
      updatedAt: ts,
      completedAt: ts,
    }).run()

    return success(c, {
      cell_image_generation_id: cellRecord.id,
      image_generation_id: Number(result.lastInsertRowid),
      local_path: composite.localPath,
      rows,
      cols,
      cell_index: cellIndex,
    })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /grid/cell-status/:id
app.get('/cell-status/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [cellRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id)).all()
  if (!cellRecord) return badRequest(c, 'Not found')
  try {
    requireActiveImageDrama(cellRecord)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }

  if (cellRecord.status !== 'completed') {
    return success(c, {
      id: cellRecord.id,
      status: cellRecord.status,
      local_path: cellRecord.localPath,
      error_msg: cellRecord.errorMsg,
    })
  }

  const meta = parseCellEditFrameType(cellRecord.frameType || '')
  if (!meta) return badRequest(c, 'Not a grid cell edit generation')
  if (!cellRecord.localPath) return badRequest(c, 'No local cell image file')

  const [existingComposite] = db.select().from(schema.imageGenerations)
    .where(and(
      eq(schema.imageGenerations.imageType, 'grid_cell_composite'),
      eq(schema.imageGenerations.frameType, `grid_edit_${meta.rows}x${meta.cols}`),
      eq(schema.imageGenerations.referenceImages, JSON.stringify([cellRecord.id])),
    ))
    .orderBy(desc(schema.imageGenerations.id))
    .all()
  if (existingComposite) {
    return success(c, {
      id: cellRecord.id,
      status: 'completed',
      cell_local_path: cellRecord.localPath,
      image_generation_id: existingComposite.id,
      local_path: existingComposite.localPath,
    })
  }

  const [baseRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, meta.baseImageGenerationId)).all()
  if (!baseRecord?.localPath) return badRequest(c, 'Base grid image not found')
  try {
    requireActiveImageDrama(baseRecord)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  if (isExplicitCrossDrama(baseRecord.dramaId, cellRecord.dramaId)) {
    return badRequest(c, 'Cannot compose a grid cell from another drama')
  }

  try {
    const composite = await replaceGridCell(
      baseRecord.localPath,
      cellRecord.localPath,
      meta.rows,
      meta.cols,
      meta.cellIndex,
    )
    try {
      requireActiveImageDrama(cellRecord)
      requireActiveImageDrama(baseRecord)
    } catch (error: any) {
      return badRequest(c, error?.message || 'Drama not found')
    }
    if (isExplicitCrossDrama(baseRecord.dramaId, cellRecord.dramaId)) {
      return badRequest(c, 'Cannot compose a grid cell from another drama')
    }
    const ts = now()
    const result = db.insert(schema.imageGenerations).values({
      dramaId: cellRecord.dramaId || baseRecord.dramaId,
      imageType: 'grid_cell_composite',
      frameType: `grid_edit_${meta.rows}x${meta.cols}`,
      prompt: cellRecord.prompt,
      label: `格${meta.cellIndex + 1}重绘后整图`,
      size: `${composite.width}x${composite.height}`,
      localPath: composite.localPath,
      status: 'completed',
      referenceImages: JSON.stringify([cellRecord.id]),
      createdAt: ts,
      updatedAt: ts,
      completedAt: ts,
    }).run()

    return success(c, {
      id: cellRecord.id,
      status: 'completed',
      cell_local_path: cellRecord.localPath,
      image_generation_id: Number(result.lastInsertRowid),
      local_path: composite.localPath,
    })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /grid/split
app.post('/split', async (c) => {
  const body = await c.req.json()
  const {
    image_generation_id,
    rows,
    cols,
    assignments, // [{storyboard_id, frame_type: 'first_frame'|'last_frame'|'reference'}]
  } = body

  if (!image_generation_id) return badRequest(c, 'image_generation_id required')
  if (!rows || !cols) return badRequest(c, 'rows and cols required')
  if (!Array.isArray(assignments) || !assignments.length) return badRequest(c, 'assignments required')

  const normalizedAssignments = assignments.map((item: any) => ({
    storyboard_id: Number(item?.storyboard_id || 0),
    frame_type: String(item?.frame_type || ''),
  }))
  if (normalizedAssignments.some((item: any) => !Number.isFinite(item.storyboard_id) || item.storyboard_id <= 0)) {
    return badRequest(c, 'assignment storyboard_id required')
  }
  if (normalizedAssignments.some((item: any) => !GRID_ASSIGNMENT_FRAME_TYPES.has(item.frame_type))) {
    return badRequest(c, 'Invalid grid assignment frame_type')
  }

  const [imgRecord] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, image_generation_id)).all()

  if (!imgRecord) return badRequest(c, 'Image generation not found')
  try {
    requireActiveImageDrama(imgRecord)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  if (imgRecord.status !== 'completed') return badRequest(c, `Image status: ${imgRecord.status}`)
  if (!imgRecord.localPath) return badRequest(c, 'No local image file')

  let assignmentStoryboards
  try {
    assignmentStoryboards = requireStoryboardsInUnlockedVersion(normalizedAssignments.map((item: any) => item.storyboard_id))
  } catch (error: any) {
    return badRequest(c, error?.message || '历史分镜版本为只读')
  }
  const assignmentDramaId = resolveGridDramaId(assignmentStoryboards, 0)
  try {
    requireActiveDramaIfPresent(assignmentDramaId)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  if (isExplicitCrossDrama(imgRecord.dramaId, assignmentDramaId)) {
    return badRequest(c, 'Cannot split a grid image into another drama')
  }

  try {
    const cells = await splitGridImage(imgRecord.localPath, rows, cols)
    if (normalizedAssignments.length > cells.length) {
      return badRequest(c, 'assignments exceed grid cell count')
    }
    try {
      assignmentStoryboards = requireStoryboardsInUnlockedVersion(normalizedAssignments.map((item: any) => item.storyboard_id))
      requireActiveImageDrama(imgRecord)
      const latestAssignmentDramaId = resolveGridDramaId(assignmentStoryboards, 0)
      requireActiveDramaIfPresent(latestAssignmentDramaId)
      if (isExplicitCrossDrama(imgRecord.dramaId, latestAssignmentDramaId)) {
        return badRequest(c, 'Cannot split a grid image into another drama')
      }
    } catch (error: any) {
      return badRequest(c, error?.message || '历史分镜版本为只读')
    }

    const results: any[] = []
    for (let i = 0; i < normalizedAssignments.length; i++) {
      const { storyboard_id, frame_type } = normalizedAssignments[i]
      const cell = cells[i]

      const update: Record<string, any> = { updatedAt: now() }
      if (frame_type === 'first_frame') update.firstFrameImage = cell.localPath
      else if (frame_type === 'last_frame') update.lastFrameImage = cell.localPath
      else if (frame_type === 'reference') {
        const [sb] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboard_id)).all()
        const existing = safeParseJsonArray(sb?.referenceImages)
        existing.push(cell.localPath)
        update.referenceImages = JSON.stringify(existing)
      }

      db.update(schema.storyboards).set(update).where(eq(schema.storyboards.id, storyboard_id)).run()
      invalidateStoryboardOutputs(Number(storyboard_id), {
        resetVideos: true,
        reason: 'Storyboard grid assignment changed; downstream outputs invalidated',
      })
      results.push({ storyboard_id, frame_type, local_path: cell.localPath })
    }

    return success(c, { cells: results })
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// GET /grid/status/:id
app.get('/status/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [row] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, id)).all()
  if (!row) return badRequest(c, 'Not found')
  try {
    requireActiveImageDrama(row)
  } catch (error: any) {
    return badRequest(c, error?.message || 'Drama not found')
  }
  return success(c, {
    id: row.id,
    status: row.status,
    local_path: row.localPath,
    image_url: row.imageUrl,
    error_msg: row.errorMsg,
  })
})

export default app
