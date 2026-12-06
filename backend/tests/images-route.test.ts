import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-images-route-'))
process.env.DB_PATH = path.join(tempDir, 'images-route.db')
process.env.STORAGE_PATH = path.join(tempDir, 'static')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const imagesRoute = (await import('../src/routes/images.js')).default
const {
  cancelImageGeneration,
  generateImage,
  IMAGE_GENERATION_CANCELLED_MESSAGE,
  IMAGE_GENERATION_CANCELLED_STATUS,
} = await import('../src/services/image-generation.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.props).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function insertImage(values: Partial<typeof schema.imageGenerations.$inferInsert>) {
  const ts = now()
  return Number(db.insert(schema.imageGenerations).values({
    status: 'completed',
    prompt: 'test image',
    provider: 'stub',
    model: 'stub-image',
    createdAt: ts,
    updatedAt: ts,
    ...values,
  }).run().lastInsertRowid)
}

function seedImageListFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '图片列表测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const otherDramaId = Number(db.insert(schema.dramas).values({
    title: '其他项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const ids = {
    storyboard: insertImage({ dramaId, episodeId, storyboardId, targetType: 'storyboard_legacy', frameType: 'storyboard_3x3' }),
    character: insertImage({ dramaId, episodeId, characterId: 1, targetType: 'character' }),
    scene: insertImage({ dramaId, episodeId, sceneId: 1, targetType: 'scene' }),
    prop: insertImage({ dramaId, episodeId, propId: 1, targetType: 'prop' }),
    segment: insertImage({ dramaId, episodeId, segmentId: 1, targetType: 'segment_storyboard' }),
    otherDramaCharacter: insertImage({ dramaId: otherDramaId, characterId: 9, targetType: 'character' }),
  }
  return { dramaId, storyboardId, ids }
}

async function listImages(pathname: string) {
  const response = await imagesRoute.request(pathname)
  assert.equal(response.status, 200)
  const body = await response.json() as { data: Array<{ id: number; targetType?: string | null }> }
  return body.data
}

function waitFor<T>(fn: () => T | null | undefined, timeoutMs = 2500): Promise<T> {
  const startedAt = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      const result = fn()
      if (result) {
        resolve(result)
        return
      }
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error('Timed out waiting for condition'))
        return
      }
      setTimeout(tick, 20)
    }
    tick()
  })
}

const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

test('POST /images blocks storyboard image generation until the storyboard version is locked', async () => {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '故事板图锁定门禁测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardVersionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'v1',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId,
    storyboardNumber: 1,
    title: '镜头1',
    description: '人物站在门口回头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const response = await imagesRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: dramaId,
      production_action: 'storyboard_image',
      prompt: '生成这个镜头的故事板图',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /请先锁定镜头拆解版本/)
  assert.equal(db.select().from(schema.imageGenerations).all().length, 0)
})

test('GET /images?drama_id includes direct asset generations for workbench polling', async () => {
  const { dramaId, ids } = seedImageListFixture()

  const rows = await listImages(`/?drama_id=${dramaId}`)
  const returnedIds = rows.map(row => row.id).sort((a, b) => a - b)

  assert.deepEqual(returnedIds, [ids.storyboard, ids.character, ids.scene, ids.prop].sort((a, b) => a - b))
})

test('GET /images without filters keeps legacy storyboard default scope', async () => {
  const { ids } = seedImageListFixture()

  const rows = await listImages('/')
  const returnedIds = rows.map(row => row.id).sort((a, b) => a - b)

  assert.deepEqual(returnedIds, [ids.storyboard])
})

test('GET /images target filters and storyboard filters stay narrow', async () => {
  const { dramaId, storyboardId, ids } = seedImageListFixture()

  const sceneRows = await listImages(`/?drama_id=${dramaId}&target_type=scene`)
  assert.deepEqual(sceneRows.map(row => row.id), [ids.scene])

  const storyboardRows = await listImages(`/?storyboard_id=${storyboardId}`)
  assert.deepEqual(storyboardRows.map(row => row.id), [ids.storyboard])
})

test('POST /images/:id/cancel marks a processing image task as cancelled', async () => {
  const { dramaId } = seedImageListFixture()
  const imageId = insertImage({
    dramaId,
    targetType: 'character',
    characterId: 1,
    status: 'processing',
  })

  const response = await imagesRoute.request(`/${imageId}/cancel`, { method: 'POST' })
  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.equal(body.data.status, IMAGE_GENERATION_CANCELLED_STATUS)
  assert.equal(body.data.errorMsg, IMAGE_GENERATION_CANCELLED_MESSAGE)
})

test('cancelled image task can retain late result without switching current asset image', async () => {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '停止图片任务测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: 'Henry',
    imageUrl: 'static/images/henry-existing.png',
    localPath: 'static/images/henry-existing.png',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image',
    provider: 'openai',
    name: 'OpenAI image test',
    baseUrl: 'https://image.test',
    apiKey: 'test-key',
    model: JSON.stringify(['gpt-image-2']),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  let resolveFetch!: () => void
  let fetchStarted!: () => void
  const fetchStartedPromise = new Promise<void>(resolve => { fetchStarted = resolve })
  const fetchReleasePromise = new Promise<void>(resolve => { resolveFetch = resolve })
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    fetchStarted()
    await fetchReleasePromise
    return new Response(JSON.stringify({ data: [{ b64_json: tinyPngBase64 }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  try {
    const imageGenerationId = await generateImage({
      dramaId,
      episodeId,
      characterId,
      targetType: 'character',
      prompt: 'Henry portrait',
    })
    await fetchStartedPromise

    const cancelled = cancelImageGeneration(imageGenerationId)
    assert.equal(cancelled.status, IMAGE_GENERATION_CANCELLED_STATUS)
    assert.equal(cancelled.errorMsg, IMAGE_GENERATION_CANCELLED_MESSAGE)

    resolveFetch()
    const completed = await waitFor(() => {
      const [row] = db.select().from(schema.imageGenerations)
        .where(eq(schema.imageGenerations.id, imageGenerationId)).all()
      return row?.status === 'completed' && row.localPath ? row : null
    })
    assert.equal(completed.errorMsg, IMAGE_GENERATION_CANCELLED_MESSAGE)
    assert.ok(completed.localPath)

    const [character] = db.select().from(schema.characters)
      .where(eq(schema.characters.id, characterId)).all()
    assert.equal(character.imageUrl, 'static/images/henry-existing.png')
    assert.equal(character.localPath, 'static/images/henry-existing.png')
    assert.notEqual(character.selectedImageGenId, imageGenerationId)
  } finally {
    globalThis.fetch = originalFetch
  }
})
