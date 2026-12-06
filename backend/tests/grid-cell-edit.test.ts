import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, afterEach, beforeEach } from 'node:test'
import sharp from 'sharp'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-grid-cell-edit-'))
process.env.DB_PATH = path.join(tempDir, 'grid-cell-edit.db')
process.env.STORAGE_PATH = path.join(tempDir, 'static')

const stubPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lL0z9wAAAABJRU5ErkJggg=='
const imageServer = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/v1/images/generations') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: stubPngBase64 }] }))
    return
  }
  res.writeHead(404)
  res.end()
})
await new Promise<void>((resolve) => imageServer.listen(0, '127.0.0.1', () => resolve()))
const imageServerAddress = imageServer.address()
if (!imageServerAddress || typeof imageServerAddress === 'string') throw new Error('Failed to start stub image server')
const imageServerPort = imageServerAddress.port

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const gridRoute = (await import('../src/routes/grid.js')).default
const { __setGridOperationHook_FOR_TESTS } = await import('../src/services/grid-split.js')

after(() => {
  closeDb()
  imageServer.close()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  mkdirSync(path.join(tempDir, 'static', 'images'), { recursive: true })
})

afterEach(() => {
  __setGridOperationHook_FOR_TESTS(null)
})

async function writeImage(relativePath: string, color: string, width: number, height: number) {
  const absPath = path.join(tempDir, relativePath)
  mkdirSync(path.dirname(absPath), { recursive: true })
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: color,
    },
  }).png().toFile(absPath)
}

async function readPixel(relativePath: string, x: number, y: number) {
  const { data, info } = await sharp(path.join(tempDir, relativePath))
    .raw()
    .toBuffer({ resolveWithObject: true })
  const offset = (y * info.width + x) * info.channels
  return Array.from(data.slice(offset, offset + 3))
}

function softDeleteDrama(dramaId: number) {
  const ts = now()
  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()
}

test('grid prompt references bound prop images together with scene and character assets', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 道具参考测试',
    style: 'cinematic',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '夜市',
    time: '夜',
    prompt: '霓虹夜市',
    imageUrl: 'static/images/scene.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '阿青',
    imageUrl: 'static/images/character.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '玉佩',
    type: '信物',
    imageUrl: 'static/images/prop.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneId = Number(sceneRes.lastInsertRowid)
  const characterId = Number(characterRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)

  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '阿青拿起玉佩',
    description: '阿青在夜市里发现玉佩',
    sceneId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()

  const response = await gridRoute.request('/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_ids: [storyboardId],
      drama_id: dramaId,
      episode_id: episodeId,
      rows: 1,
      cols: 1,
      mode: 'first_frame',
    }),
  })
  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.equal(body.data.source, 'fallback')
  assert.match(body.data.grid_prompt, /图片1=夜市（夜）场景/)
  assert.match(body.data.grid_prompt, /图片2=阿青角色/)
  assert.match(body.data.grid_prompt, /图片3=玉佩道具/)
  assert.match(body.data.cell_prompts[0].prompt, /图片3（玉佩道具）/)
})

test('grid generation prefers local asset files over remote image urls for references', async () => {
  const ts = now()
  await writeImage('static/images/scene-local.png', '#111111', 20, 20)
  await writeImage('static/images/character-local.png', '#222222', 20, 20)
  await writeImage('static/images/prop-local.png', '#333333', 20, 20)

  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 本地参考图测试',
    style: 'cinematic',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image',
    provider: 'openai',
    name: 'Stub Image',
    baseUrl: `http://127.0.0.1:${imageServerPort}`,
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-image']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '夜市',
    time: '夜',
    prompt: '霓虹夜市',
    imageUrl: 'https://cdn.example.com/scene.png',
    localPath: 'static/images/scene-local.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '阿青',
    imageUrl: 'https://cdn.example.com/character.png',
    localPath: 'static/images/character-local.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '玉佩',
    type: '信物',
    imageUrl: 'https://cdn.example.com/prop.png',
    localPath: 'static/images/prop-local.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneId = Number(sceneRes.lastInsertRowid)
  const characterId = Number(characterRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)

  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '阿青拿起玉佩',
    description: '阿青在夜市里发现玉佩',
    sceneId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()

  const response = await gridRoute.request('/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_ids: [storyboardId],
      drama_id: dramaId,
      rows: 1,
      cols: 1,
      mode: 'first_frame',
    }),
  })

  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.deepEqual(body.data.reference_images, [
    'static/images/scene-local.png',
    'static/images/character-local.png',
    'static/images/prop-local.png',
  ])
})

test('completed cell edit creates a new full-grid composite generation', async () => {
  const ts = now()
  await writeImage('static/images/base.png', '#ff0000', 200, 100)
  await writeImage('static/images/cell.png', '#00ff00', 100, 50)

  const baseRes = db.insert(schema.imageGenerations).values({
    imageType: 'grid',
    frameType: 'grid_first_frame_2x2',
    status: 'completed',
    localPath: 'static/images/base.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const baseId = Number(baseRes.lastInsertRowid)

  const cellRes = db.insert(schema.imageGenerations).values({
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${baseId}:2x2:3`,
    prompt: '把右下角改成绿色',
    status: 'completed',
    localPath: 'static/images/cell.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const cellId = Number(cellRes.lastInsertRowid)

  const response = await gridRoute.request(`/cell-status/${cellId}`)
  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.equal(body.data.status, 'completed')
  assert.match(body.data.local_path, /^static\/grid-composites\/grid_edit_/)

  const compositeRows = db.select().from(schema.imageGenerations).all()
    .filter(row => row.imageType === 'grid_cell_composite')
  assert.equal(compositeRows.length, 1)
  assert.equal(compositeRows[0].frameType, 'grid_edit_2x2')

  assert.deepEqual(await readPixel(body.data.local_path, 10, 10), [255, 0, 0])
  assert.deepEqual(await readPixel(body.data.local_path, 150, 75), [0, 255, 0])

  const secondResponse = await gridRoute.request(`/cell-status/${cellId}`)
  assert.equal(secondResponse.status, 200)
  const secondCompositeRows = db.select().from(schema.imageGenerations).all()
    .filter(row => row.imageType === 'grid_cell_composite')
  assert.equal(secondCompositeRows.length, 1)
})

test('grid cell history can be reapplied to the current full-grid image only within the same drama', async () => {
  const ts = now()
  await writeImage('static/images/base-history.png', '#ff0000', 200, 100)
  await writeImage('static/images/cell-history.png', '#00ff00', 100, 50)

  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 单格历史测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '另一个项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)

  const baseRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid',
    frameType: 'grid_first_frame_2x2',
    status: 'completed',
    localPath: 'static/images/base-history.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const baseId = Number(baseRes.lastInsertRowid)

  const cellRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${baseId}:2x2:1`,
    prompt: '右上角绿色版本',
    label: '右上绿色',
    status: 'completed',
    localPath: 'static/images/cell-history.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const cellId = Number(cellRes.lastInsertRowid)

  const firstCompositeResponse = await gridRoute.request(`/cell-status/${cellId}`)
  assert.equal(firstCompositeResponse.status, 200)
  const firstCompositeBody = await firstCompositeResponse.json() as any
  const firstCompositeId = Number(firstCompositeBody.data.image_generation_id)

  const historyResponse = await gridRoute.request(`/cell-history?image_generation_id=${firstCompositeId}&rows=2&cols=2&cell_index=1`)
  assert.equal(historyResponse.status, 200)
  const historyBody = await historyResponse.json() as any
  assert.equal(historyBody.data.length, 1)
  assert.equal(historyBody.data[0].id, cellId)
  assert.equal(historyBody.data[0].selected, true)

  const emptyHistoryResponse = await gridRoute.request(`/cell-history?image_generation_id=${firstCompositeId}&rows=2&cols=2&cell_index=2`)
  assert.equal(emptyHistoryResponse.status, 200)
  const emptyHistoryBody = await emptyHistoryResponse.json() as any
  assert.equal(emptyHistoryBody.data.length, 0)

  const applyResponse = await gridRoute.request('/apply-cell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: firstCompositeId,
      cell_image_generation_id: cellId,
      rows: 2,
      cols: 2,
      cell_index: 1,
    }),
  })
  assert.equal(applyResponse.status, 200)
  const applyBody = await applyResponse.json() as any
  assert.match(applyBody.data.local_path, /^static\/grid-composites\/grid_edit_/)
  assert.deepEqual(await readPixel(applyBody.data.local_path, 150, 25), [0, 255, 0])
  assert.deepEqual(await readPixel(applyBody.data.local_path, 50, 75), [255, 0, 0])

  const otherCellRes = db.insert(schema.imageGenerations).values({
    dramaId: otherDramaId,
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${baseId}:2x2:1`,
    prompt: '跨项目版本',
    status: 'completed',
    localPath: 'static/images/cell-history.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const crossDramaResponse = await gridRoute.request('/apply-cell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: firstCompositeId,
      cell_image_generation_id: Number(otherCellRes.lastInsertRowid),
      rows: 2,
      cols: 2,
      cell_index: 1,
    }),
  })
  assert.equal(crossDramaResponse.status, 400)

  const crossDramaCellId = Number(otherCellRes.lastInsertRowid)
  const crossDramaStatusResponse = await gridRoute.request(`/cell-status/${crossDramaCellId}`)
  assert.equal(crossDramaStatusResponse.status, 400)
  assert.equal(db.select().from(schema.imageGenerations).all()
    .filter(row => row.imageType === 'grid_cell_composite' && row.referenceImages === JSON.stringify([crossDramaCellId]))
    .length, 0)

  const mismatchedEditResponse = await gridRoute.request('/edit-cell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: firstCompositeId,
      drama_id: otherDramaId,
      rows: 2,
      cols: 2,
      cell_index: 0,
      prompt: '错误项目重绘',
    }),
  })
  assert.equal(mismatchedEditResponse.status, 400)
})

test('grid cell history marks the active version for each edited cell in chained composites', async () => {
  const ts = now()
  await writeImage('static/images/base-chain.png', '#ff0000', 200, 100)
  await writeImage('static/images/cell-chain-green.png', '#00ff00', 100, 50)
  await writeImage('static/images/cell-chain-blue.png', '#0000ff', 100, 50)

  const baseRes = db.insert(schema.imageGenerations).values({
    imageType: 'grid',
    frameType: 'grid_first_frame_2x2',
    status: 'completed',
    localPath: 'static/images/base-chain.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const baseId = Number(baseRes.lastInsertRowid)

  const firstCellRes = db.insert(schema.imageGenerations).values({
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${baseId}:2x2:1`,
    prompt: '右上角绿色',
    status: 'completed',
    localPath: 'static/images/cell-chain-green.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const firstCellId = Number(firstCellRes.lastInsertRowid)

  const firstCompositeResponse = await gridRoute.request(`/cell-status/${firstCellId}`)
  assert.equal(firstCompositeResponse.status, 200)
  const firstCompositeBody = await firstCompositeResponse.json() as any
  const firstCompositeId = Number(firstCompositeBody.data.image_generation_id)

  const secondCellRes = db.insert(schema.imageGenerations).values({
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${firstCompositeId}:2x2:2`,
    prompt: '左下角蓝色',
    status: 'completed',
    localPath: 'static/images/cell-chain-blue.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondCellId = Number(secondCellRes.lastInsertRowid)

  const secondCompositeResponse = await gridRoute.request(`/cell-status/${secondCellId}`)
  assert.equal(secondCompositeResponse.status, 200)
  const secondCompositeBody = await secondCompositeResponse.json() as any
  const secondCompositeId = Number(secondCompositeBody.data.image_generation_id)

  assert.deepEqual(await readPixel(secondCompositeBody.data.local_path, 150, 25), [0, 255, 0])
  assert.deepEqual(await readPixel(secondCompositeBody.data.local_path, 50, 75), [0, 0, 255])

  const firstCellHistoryResponse = await gridRoute.request(`/cell-history?image_generation_id=${secondCompositeId}&rows=2&cols=2&cell_index=1`)
  assert.equal(firstCellHistoryResponse.status, 200)
  const firstCellHistoryBody = await firstCellHistoryResponse.json() as any
  assert.equal(firstCellHistoryBody.data.find((item: any) => item.id === firstCellId)?.selected, true)

  const secondCellHistoryResponse = await gridRoute.request(`/cell-history?image_generation_id=${secondCompositeId}&rows=2&cols=2&cell_index=2`)
  assert.equal(secondCellHistoryResponse.status, 200)
  const secondCellHistoryBody = await secondCellHistoryResponse.json() as any
  assert.equal(secondCellHistoryBody.data.find((item: any) => item.id === secondCellId)?.selected, true)
})

test('grid production routes reject deleted projects without deleting history', async () => {
  const ts = now()
  await writeImage('static/images/deleted-grid.png', '#ff0000', 200, 100)
  await writeImage('static/images/deleted-cell.png', '#00ff00', 100, 50)

  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 已删除项目测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  const gridRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid',
    frameType: 'grid_first_frame_2x2',
    status: 'completed',
    localPath: 'static/images/deleted-grid.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const gridId = Number(gridRes.lastInsertRowid)
  const cellRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${gridId}:2x2:1`,
    prompt: '右上角绿色',
    status: 'completed',
    localPath: 'static/images/deleted-cell.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const cellId = Number(cellRes.lastInsertRowid)

  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const promptResponse = await gridRoute.request('/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_ids: [storyboardId],
      drama_id: dramaId,
      episode_id: episodeId,
      rows: 1,
      cols: 1,
    }),
  })
  assert.equal(promptResponse.status, 400)

  const generateResponse = await gridRoute.request('/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_ids: [storyboardId],
      drama_id: dramaId,
      rows: 1,
      cols: 1,
    }),
  })
  assert.equal(generateResponse.status, 400)

  const editResponse = await gridRoute.request('/edit-cell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: gridId,
      drama_id: dramaId,
      rows: 2,
      cols: 2,
      cell_index: 1,
      prompt: '重绘右上角',
    }),
  })
  assert.equal(editResponse.status, 400)

  const historyResponse = await gridRoute.request(`/cell-history?image_generation_id=${gridId}&rows=2&cols=2&cell_index=1`)
  assert.equal(historyResponse.status, 400)

  const applyResponse = await gridRoute.request('/apply-cell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: gridId,
      cell_image_generation_id: cellId,
      rows: 2,
      cols: 2,
      cell_index: 1,
    }),
  })
  assert.equal(applyResponse.status, 400)

  const cellStatusResponse = await gridRoute.request(`/cell-status/${cellId}`)
  assert.equal(cellStatusResponse.status, 400)

  const splitResponse = await gridRoute.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: gridId,
      rows: 2,
      cols: 2,
      assignments: [{ storyboard_id: storyboardId, frame_type: 'first_frame' }],
    }),
  })
  assert.equal(splitResponse.status, 400)

  const statusResponse = await gridRoute.request(`/status/${gridId}`)
  assert.equal(statusResponse.status, 400)

  const imageRows = db.select().from(schema.imageGenerations).all()
  assert.equal(imageRows.find(row => row.id === gridId)?.localPath, 'static/images/deleted-grid.png')
  assert.equal(imageRows.find(row => row.id === cellId)?.localPath, 'static/images/deleted-cell.png')
  assert.equal(imageRows.filter(row => row.imageType === 'grid_cell_composite').length, 0)
})

test('grid split rechecks active targets after extracting cells before writing back', async () => {
  const ts = now()
  await writeImage('static/images/grid-race.png', '#0000ff', 100, 50)

  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 拆格竞态测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid',
    frameType: 'grid_first_frame_1x1',
    status: 'completed',
    localPath: 'static/images/grid-race.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  let hookCalled = false
  __setGridOperationHook_FOR_TESTS((event) => {
    if (event !== 'after-split' || hookCalled) return
    hookCalled = true
    softDeleteDrama(dramaId)
  })

  const response = await gridRoute.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: Number(imageRes.lastInsertRowid),
      rows: 1,
      cols: 1,
      assignments: [{ storyboard_id: storyboardId, frame_type: 'first_frame' }],
    }),
  })

  assert.equal(hookCalled, true)
  assert.equal(response.status, 400)
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.firstFrameImage, null)
})

test('grid cell composites recheck active targets after local image processing before recording history', async () => {
  const ts = now()
  await writeImage('static/images/composite-base.png', '#ff0000', 200, 100)
  await writeImage('static/images/composite-cell.png', '#00ff00', 100, 50)

  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 单格合成竞态测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const baseRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid',
    frameType: 'grid_first_frame_2x2',
    status: 'completed',
    localPath: 'static/images/composite-base.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const baseId = Number(baseRes.lastInsertRowid)
  const cellRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${baseId}:2x2:1`,
    prompt: '右上角绿色',
    status: 'completed',
    localPath: 'static/images/composite-cell.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const cellId = Number(cellRes.lastInsertRowid)

  let hookCalled = false
  __setGridOperationHook_FOR_TESTS((event) => {
    if (event !== 'after-replace' || hookCalled) return
    hookCalled = true
    softDeleteDrama(dramaId)
  })

  const response = await gridRoute.request('/apply-cell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: baseId,
      cell_image_generation_id: cellId,
      rows: 2,
      cols: 2,
      cell_index: 1,
    }),
  })

  assert.equal(hookCalled, true)
  assert.equal(response.status, 400)
  assert.equal(db.select().from(schema.imageGenerations).all()
    .filter(row => row.imageType === 'grid_cell_composite').length, 0)
})

test('grid cell status rechecks active targets after auto-composing a completed cell', async () => {
  const ts = now()
  await writeImage('static/images/status-base.png', '#ff0000', 200, 100)
  await writeImage('static/images/status-cell.png', '#00ff00', 100, 50)

  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 单格状态竞态测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const baseRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid',
    frameType: 'grid_first_frame_2x2',
    status: 'completed',
    localPath: 'static/images/status-base.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const baseId = Number(baseRes.lastInsertRowid)
  const cellRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid_cell_edit',
    frameType: `cell_edit:${baseId}:2x2:1`,
    prompt: '右上角绿色',
    status: 'completed',
    localPath: 'static/images/status-cell.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const cellId = Number(cellRes.lastInsertRowid)

  let hookCalled = false
  __setGridOperationHook_FOR_TESTS((event) => {
    if (event !== 'after-replace' || hookCalled) return
    hookCalled = true
    softDeleteDrama(dramaId)
  })

  const response = await gridRoute.request(`/cell-status/${cellId}`)

  assert.equal(hookCalled, true)
  assert.equal(response.status, 400)
  assert.equal(db.select().from(schema.imageGenerations).all()
    .filter(row => row.imageType === 'grid_cell_composite').length, 0)
})

test('grid split invalidates stale shot video and compose outputs', async () => {
  const ts = now()
  await writeImage('static/images/grid.png', '#0000ff', 100, 50)

  const dramaRes = db.insert(schema.dramas).values({
    title: 'Grid 下游过期测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    videoUrl: 'static/merged/old.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    videoUrl: 'static/videos/old.mp4',
    selectedVideoGenId: 88,
    composedVideoUrl: 'static/composed/old.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/old.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    imageType: 'grid',
    frameType: 'grid_first_frame_1x1',
    status: 'completed',
    localPath: 'static/images/grid.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '另一个项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const crossDramaImageRes = db.insert(schema.imageGenerations).values({
    dramaId: Number(otherDramaRes.lastInsertRowid),
    imageType: 'grid',
    frameType: 'grid_first_frame_1x1',
    status: 'completed',
    localPath: 'static/images/grid.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const wrongDramaMergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId: Number(otherDramaRes.lastInsertRowid),
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/wrong-drama.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const crossDramaSplitResponse = await gridRoute.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: Number(crossDramaImageRes.lastInsertRowid),
      rows: 1,
      cols: 1,
      assignments: [{ storyboard_id: storyboardId, frame_type: 'first_frame' }],
    }),
  })
  assert.equal(crossDramaSplitResponse.status, 400)
  const [beforeValidSplit] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(beforeValidSplit.firstFrameImage, null)
  assert.equal(beforeValidSplit.videoUrl, 'static/videos/old.mp4')

  const missingStoryboardResponse = await gridRoute.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: Number(imageRes.lastInsertRowid),
      rows: 1,
      cols: 1,
      assignments: [{ frame_type: 'first_frame' }],
    }),
  })
  assert.equal(missingStoryboardResponse.status, 400)

  const invalidFrameTypeResponse = await gridRoute.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: Number(imageRes.lastInsertRowid),
      rows: 1,
      cols: 1,
      assignments: [{ storyboard_id: storyboardId, frame_type: 'poster' }],
    }),
  })
  assert.equal(invalidFrameTypeResponse.status, 400)

  const extraAssignmentResponse = await gridRoute.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: Number(imageRes.lastInsertRowid),
      rows: 1,
      cols: 1,
      assignments: [
        { storyboard_id: storyboardId, frame_type: 'first_frame' },
        { storyboard_id: storyboardId, frame_type: 'last_frame' },
      ],
    }),
  })
  assert.equal(extraAssignmentResponse.status, 400)

  const [afterInvalidSplits] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(afterInvalidSplits.firstFrameImage, null)
  assert.equal(afterInvalidSplits.videoUrl, 'static/videos/old.mp4')

  const response = await gridRoute.request('/split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_generation_id: Number(imageRes.lastInsertRowid),
      rows: 1,
      cols: 1,
      assignments: [{ storyboard_id: storyboardId, frame_type: 'first_frame' }],
    }),
  })

  assert.equal(response.status, 200)
  const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
  assert.match(storyboard.firstFrameImage || '', /^static\/grid-cells\/cell_/)
  assert.equal(storyboard.videoUrl, null)
  assert.equal(storyboard.selectedVideoGenId, null)
  assert.equal(storyboard.composedVideoUrl, null)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.videoUrl, null)
  const mergeHistory = db.select().from(schema.videoMerges).all()
  assert.equal(mergeHistory.length, 2)
  assert.ok(mergeHistory.find(row => row.id === Number(mergeRes.lastInsertRowid))?.deletedAt)
  assert.equal(mergeHistory.find(row => row.id === Number(wrongDramaMergeRes.lastInsertRowid))?.deletedAt, null)
})
