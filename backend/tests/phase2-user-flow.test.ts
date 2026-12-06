import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-phase2-user-flow-'))
const originalEncryptionKey = process.env.HUOBAO_ENCRYPTION_KEY
process.env.DB_PATH = path.join(tempDir, 'phase2-user-flow.db')
process.env.HUOBAO_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

const { db, schema, closeDb } = await import('../src/db/index.js')
const aiConfigsRoute = (await import('../src/routes/aiConfigs.js')).default
const dramasRoute = (await import('../src/routes/dramas.js')).default
const storyboardsRoute = (await import('../src/routes/storyboards.js')).default
const assetsRoute = (await import('../src/routes/assets.js')).default
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  if (originalEncryptionKey === undefined) delete process.env.HUOBAO_ENCRYPTION_KEY
  else process.env.HUOBAO_ENCRYPTION_KEY = originalEncryptionKey
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.episodes).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.dramas).run()
})

async function createAiConfig(body: Record<string, unknown>) {
  const response = await aiConfigsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      base_url: 'https://example.invalid',
      api_key: 'test-key',
      priority: 100,
      ...body,
    }),
  })
  assert.equal(response.status, 201)
  return (await response.json() as any).data
}

test('drama creation defaults to vertical 720p output', async () => {
  const imageConfig = await createAiConfig({
    service_type: 'image',
    provider: 'openai',
    protocol: 'openai',
    name: 'Default Image',
    model: ['stub-image'],
  })
  const videoConfig = await createAiConfig({
    service_type: 'video',
    provider: 'minimax',
    protocol: 'minimax',
    name: 'Default Video',
    model: ['stub-video'],
  })

  const createDramaResponse = await dramasRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Default Output',
      total_episodes: 1,
      image_config_id: imageConfig.id,
      video_config_id: videoConfig.id,
    }),
  })
  assert.equal(createDramaResponse.status, 201)
  const dramaId = (await createDramaResponse.json() as any).data.id

  const detailResponse = await dramasRoute.request(`/${dramaId}`)
  assert.equal(detailResponse.status, 200)
  const detail = (await detailResponse.json() as any).data
  assert.equal(detail.episodes[0].video_aspect_ratio, '9:16')
  assert.equal(detail.episodes[0].video_resolution, '720p')
})

test('stage 1 user flow keeps language, FDX import, duration cap and scope suggestions connected', async () => {
  const imageConfig = await createAiConfig({
    service_type: 'image',
    provider: 'openai',
    protocol: 'openai',
    name: 'UI Stub Image',
    model: ['stub-image'],
  })
  const videoConfig = await createAiConfig({
    service_type: 'video',
    provider: 'minimax',
    protocol: 'minimax',
    name: 'UI Stub MiniMax Video',
    model: ['stub-video'],
  })
  const audioConfig = await createAiConfig({
    service_type: 'audio',
    provider: 'minimax',
    protocol: 'minimax',
    name: 'UI Stub Audio',
    model: ['stub-audio'],
  })

  const createDramaResponse = await dramasRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Phase 2 User Flow',
      total_episodes: 2,
      style: 'realistic',
      language: 'en',
      image_config_id: imageConfig.id,
      video_config_id: videoConfig.id,
      audio_config_id: audioConfig.id,
      video_aspect_ratio: '9:16',
      video_resolution: '720p',
    }),
  })
  assert.equal(createDramaResponse.status, 201)
  const dramaId = (await createDramaResponse.json() as any).data.id

  const detailResponse = await dramasRoute.request(`/${dramaId}`)
  assert.equal(detailResponse.status, 200)
  const detail = (await detailResponse.json() as any).data
  assert.equal(detail.language, 'en')
  assert.equal(detail.episodes.length, 2)
  assert.equal(detail.episodes[0].video_config_id, videoConfig.id)

  const fdx = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<FinalDraft><Content>',
    '<Paragraph Type="Scene Heading"><Text>INT. GYM - NIGHT</Text></Paragraph>',
    '<Paragraph Type="Action"><Text>Cindy starts the workout.</Text></Paragraph>',
    '<Paragraph Type="Character"><Text>CINDY</Text></Paragraph>',
    '<Paragraph Type="Dialogue"><Text>We start now.</Text></Paragraph>',
    '</Content></FinalDraft>',
  ].join('')
  const form = new FormData()
  form.set('file', new File([fdx], 'phase2-user-flow.fdx', { type: 'application/xml' }))
  const importResponse = await dramasRoute.request(`/${dramaId}/import-script-file`, {
    method: 'POST',
    body: form,
  })
  assert.equal(importResponse.status, 200)
  const importPayload = (await importResponse.json() as any).data
  assert.equal(importPayload.full_script_source_type, 'fdx')
  assert.match(importPayload.full_script_content, /INT\. GYM - NIGHT/)
  assert.match(importPayload.full_script_content, /CINDY：We start now\./)

  const episodeId = detail.episodes[0].id
  const createShotResponse = await storyboardsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_number: 1,
      title: 'Gym opener',
      description: 'Cindy enters the gym.',
      duration: 15,
      dialogue: 'CINDY: We start now.',
    }),
  })
  assert.equal(createShotResponse.status, 201)
  const shot = (await createShotResponse.json() as any).data
  assert.equal(shot.duration, 15)

  const tooLongResponse = await storyboardsRoute.request(`/${shot.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ duration: 16 }),
  })
  assert.equal(tooLongResponse.status, 400)
  const tooLongPayload = await tooLongResponse.json() as any
  assert.match(tooLongPayload.message, /1-15s/)

  const ts = now()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: 'Lucky Watch',
    imageUrl: 'static/props/lucky-watch.png',
    localPath: 'static/props/lucky-watch.png',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propId = Number(propRes.lastInsertRowid)
  const episodes = db.select().from(schema.episodes)
    .where(eq(schema.episodes.dramaId, dramaId))
    .all()
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
  for (const episode of episodes) {
    db.insert(schema.episodeProps).values({
      episodeId: episode.id,
      propId,
      createdAt: ts,
    }).run()
  }

  const scopeResponse = await assetsRoute.request(`/scope-candidates?drama_id=${dramaId}`)
  assert.equal(scopeResponse.status, 200)
  const scopePayload = await scopeResponse.json() as any
  const propCandidate = scopePayload.data.candidates.find((item: any) => item.kind === 'prop' && item.id === propId)
  assert.equal(propCandidate.reason, 'multi_episode_usage')
  assert.deepEqual(propCandidate.episode_numbers, [1, 2])

  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  assert.equal(prop.isGlobal, false)
})
