import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-episode-configs-'))
process.env.DB_PATH = path.join(tempDir, 'episode-configs.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { default: episodes } = await import('../src/routes/episodes.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  db.delete(schema.aiServiceConfigs).run()
})

test('episode update can persist default generation config ids', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '配置保存测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeRes = db.insert(schema.episodes).values({
    dramaId: Number(dramaRes.lastInsertRowid),
    episodeNumber: 1,
    title: '第1集',
    imageConfigId: 1,
    videoConfigId: 2,
    audioConfigId: 3,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const resp = await episodes.request(`/${episodeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_config_id: 11,
      video_config_id: 22,
      audio_config_id: 33,
    }),
  })

  assert.equal(resp.status, 200)
  const [row] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(row.imageConfigId, 11)
  assert.equal(row.videoConfigId, 22)
  assert.equal(row.audioConfigId, 33)
})

test('episode update rejects video output settings unsupported by the selected model', async () => {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '视频输出能力校验',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const configId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'minimax',
    name: 'Only vertical 720p',
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    model: JSON.stringify(['video-01']),
    settings: JSON.stringify({
      protocol: 'minimax',
      video_capabilities: {
        aspect_ratios: ['9:16'],
        resolutions: ['720p'],
      },
    }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    videoConfigId: configId,
    videoAspectRatio: '9:16',
    videoResolution: '720p',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const rejected = await episodes.request(`/${episodeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_aspect_ratio: '16:9' }),
  })
  assert.equal(rejected.status, 400)
  const rejectedBody = await rejected.json() as any
  assert.match(rejectedBody.message, /不支持 16:9 画幅/)

  const accepted = await episodes.request(`/${episodeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_resolution: '720p' }),
  })
  assert.equal(accepted.status, 200)

  const [row] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(row.videoAspectRatio, '9:16')
  assert.equal(row.videoResolution, '720p')
})

test('script save can invalidate current storyboard version and create a new empty version', async () => {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '剧本改动作废版本',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    scriptContent: '原剧本',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const versionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: versionId,
    storyboardNumber: 1,
    title: '旧镜头',
    imagePrompt: 'old image',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: versionId,
    segmentNumber: 1,
    title: '旧片段',
    storyContext: '旧剧情说明',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: versionId,
    title: '旧自定义镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  assert.ok(storyboardId > 0)

  const resp = await episodes.request(`/${episodeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ script_content: '新剧本' }),
  })

  assert.equal(resp.status, 200)
  const body = await resp.json() as any
  assert.equal(body.data.invalidated_storyboard_version, true)
  assert.equal(body.data.storyboard_version.version_number, 2)
  const versions = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.episodeId, episodeId))
    .all()
    .sort((a, b) => a.versionNumber - b.versionNumber)
  assert.equal(versions.length, 2)
  assert.equal(versions[1].sourceVersionId, versionId)
  const currentVersionStoryboards = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, versions[1].id))
    .all()
  assert.equal(currentVersionStoryboards.length, 0)
})

test('episode create rejects missing or deleted dramas before writing', async () => {
  const ts = now()
  const deletedDramaRes = db.insert(schema.dramas).values({
    title: '已删除项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
    deletedAt: ts,
  }).run()
  const deletedDramaId = Number(deletedDramaRes.lastInsertRowid)

  for (const dramaId of [999999, deletedDramaId]) {
    const resp = await episodes.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drama_id: dramaId,
        image_config_id: 1,
        video_config_id: 2,
        audio_config_id: 3,
      }),
    })

    assert.equal(resp.status, 404)
  }

  assert.equal(db.select().from(schema.episodes).all().length, 0)
  assert.equal(db.select().from(schema.episodeStageRuns).all().length, 0)
})

test('episode create allows missing audio config for video-only production', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '无音频配置项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resp = await episodes.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: Number(dramaRes.lastInsertRowid),
      image_config_id: 1,
      video_config_id: 2,
    }),
  })

  assert.equal(resp.status, 200)
  const body = await resp.json() as any
  assert.equal(body.data.audio_config_id, null)

  const [row] = db.select().from(schema.episodes).all()
  assert.equal(row.audioConfigId, null)
  assert.equal(db.select().from(schema.episodeStageRuns).all().length, 10)
})

test('episode update rejects missing or deleted episodes without changing rows', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '剧集更新边界测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeRes = db.insert(schema.episodes).values({
    dramaId: Number(dramaRes.lastInsertRowid),
    episodeNumber: 1,
    title: '已删除集',
    imageConfigId: 1,
    videoConfigId: 2,
    audioConfigId: 3,
    deletedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const deletedEpisodeId = Number(episodeRes.lastInsertRowid)

  const missingResp = await episodes.request('/999999', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '不应写入' }),
  })
  assert.equal(missingResp.status, 404)

  const deletedResp = await episodes.request(`/${deletedEpisodeId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '不应改名', image_config_id: 11 }),
  })
  assert.equal(deletedResp.status, 404)

  const [row] = db.select().from(schema.episodes).where(eq(schema.episodes.id, deletedEpisodeId)).all()
  assert.equal(row.title, '已删除集')
  assert.equal(row.imageConfigId, 1)
})

test('deleted episodes cannot be read or mutated through production routes', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '已删除剧集路由测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeRes = db.insert(schema.episodes).values({
    dramaId: Number(dramaRes.lastInsertRowid),
    episodeNumber: 1,
    title: '已删除集',
    imageConfigId: 1,
    videoConfigId: 2,
    audioConfigId: 3,
    deletedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const requests = [
    episodes.request(`/${episodeId}/characters`),
    episodes.request(`/${episodeId}/scenes`),
    episodes.request(`/${episodeId}/storyboards`),
    episodes.request(`/${episodeId}/storyboard-versions`),
    episodes.request(`/${episodeId}/pipeline-status`),
    episodes.request(`/${episodeId}/stage-runs`),
    episodes.request(`/${episodeId}/retry-pipeline`, { method: 'POST' }),
    episodes.request(`/${episodeId}/rollback-stage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage_type: 'storyboard' }),
    }),
    episodes.request(`/${episodeId}`, { method: 'DELETE' }),
  ]

  for (const resp of await Promise.all(requests)) {
    assert.equal(resp.status, 404)
  }
})

test('episodes under deleted projects cannot be read or mutated through production routes', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '已删除项目下的剧集路由测试',
    status: 'deleted',
    deletedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeRes = db.insert(schema.episodes).values({
    dramaId: Number(dramaRes.lastInsertRowid),
    episodeNumber: 1,
    title: '项目已删除但集还在',
    imageConfigId: 1,
    videoConfigId: 2,
    audioConfigId: 3,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const requests = [
    episodes.request(`/${episodeId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '不应写入' }),
    }),
    episodes.request(`/${episodeId}/characters`),
    episodes.request(`/${episodeId}/scenes`),
    episodes.request(`/${episodeId}/storyboards`),
    episodes.request(`/${episodeId}/storyboard-versions`),
    episodes.request(`/${episodeId}/pipeline-status`),
    episodes.request(`/${episodeId}/stage-runs`),
    episodes.request(`/${episodeId}/retry-pipeline`, { method: 'POST' }),
    episodes.request(`/${episodeId}/pause`, { method: 'POST' }),
    episodes.request(`/${episodeId}/resume`, { method: 'POST' }),
    episodes.request(`/${episodeId}/force-release-queue`, { method: 'POST' }),
    episodes.request(`/${episodeId}/rollback-stage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage_type: 'storyboard' }),
    }),
    episodes.request(`/${episodeId}`, { method: 'DELETE' }),
  ]

  for (const resp of await Promise.all(requests)) {
    assert.equal(resp.status, 404)
  }

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.title, '项目已删除但集还在')
  assert.equal(episode.deletedAt, null)
})
