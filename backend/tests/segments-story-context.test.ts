import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-segment-story-context-'))
process.env.DB_PATH = path.join(tempDir, 'segment-story-context.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const segmentsRoute = (await import('../src/routes/segments.js')).default
const { __setSegmentStoryContextGenerateText_FOR_TESTS } = await import('../src/services/segment-story-context.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  __setSegmentStoryContextGenerateText_FOR_TESTS()
  db.delete(schema.promptReferences).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function insertSegmentStoryContextFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '片段剧情说明测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Stub Text',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    scriptContent: 'HANNAH hesitates in the hallway, then reaches for the key and decides to enter.',
    status: 'draft',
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

  db.insert(schema.storyboards).values([
    {
      episodeId,
      storyboardVersionId: versionId,
      storyboardNumber: 1,
      title: '停步',
      description: 'HANNAH停在走廊门前。',
      action: '她低头看钥匙。',
      imagePrompt: 'hallway close-up',
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      episodeId,
      storyboardVersionId: versionId,
      storyboardNumber: 2,
      title: '伸手',
      description: 'HANNAH把手伸向门锁。',
      action: '她深吸一口气。',
      imagePrompt: 'hallway reaching hand',
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    },
  ]).run()

  return { dramaId, episodeId, versionId }
}

function insertRearrangeFixture(options: { locked?: boolean } = {}) {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '片段拖拽测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    scriptContent: '连续五个镜头用于测试片段边界拖拽。',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const versionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    lockedAt: options.locked === false ? null : ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const storyboardIds = [1, 2, 3, 4, 5].map((num) => Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: versionId,
    storyboardNumber: num,
    title: `镜头 ${num}`,
    duration: 4,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid))
  const makeSegment = (segmentNumber: number, ids: number[], suffix = '') => {
    const segmentId = Number(db.insert(schema.segments).values({
      episodeId,
      storyboardVersionId: versionId,
      segmentNumber,
      title: `片段 ${segmentNumber}`,
      storyContext: `旧上下文${suffix}`,
      videoPrompt: `旧视频Prompt${suffix}`,
      videoUrl: `static/videos/old-${segmentNumber}.mp4`,
      selectedVideoGenId: 100 + segmentNumber,
      duration: ids.length * 4,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid)
    ids.forEach((storyboardId, index) => {
      db.insert(schema.segmentStoryboards).values({
        segmentId,
        storyboardId,
        position: index + 1,
        createdAt: ts,
      }).run()
    })
    return segmentId
  }
  const segmentIds = [
    makeSegment(1, storyboardIds.slice(0, 2), '-A'),
    makeSegment(2, storyboardIds.slice(2, 4), '-B'),
    makeSegment(3, storyboardIds.slice(4), '-C'),
  ]
  return { dramaId, episodeId, versionId, storyboardIds, segmentIds }
}

test('auto arrange saves segment structure without generating story_context', async () => {
  const { episodeId, versionId } = insertSegmentStoryContextFixture()

  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => {
    throw new Error('auto arrange should not call story context model')
  })

  const response = await segmentsRoute.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: versionId,
      force: true,
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as any
  assert.equal(body.data.length, 1)
  assert.equal(body.data[0].story_context || '', '')
  assert.equal(body.data[0].video_prompt, '')

  const [version] = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.id, versionId))
    .all()
  assert.equal(version.arrangementStatus, 'completed')
  assert.equal(version.arrangementError, null)
})

test('story-context endpoint generates only the selected segment context', async () => {
  const { episodeId, versionId } = insertSegmentStoryContextFixture()
  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => 'HANNAH刚刚停在门前犹豫，这一段是她下定决心进入之前的过渡，结束后会接到真正的开门动作。')

  const arrangeResponse = await segmentsRoute.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: versionId,
      force: true,
    }),
  })
  assert.equal(arrangeResponse.status, 201)
  const arrangeBody = await arrangeResponse.json() as any
  const segmentId = Number(arrangeBody.data[0].id)

  const response = await segmentsRoute.request(`/${segmentId}/story-context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  const body = await response.json() as any
  assert.equal(response.status, 200, body.message || body.error || JSON.stringify(body))
  assert.equal(body.data.story_context, 'HANNAH刚刚停在门前犹豫，这一段是她下定决心进入之前的过渡，结束后会接到真正的开门动作。')
  assert.equal(body.data.video_prompt, '')

  const [version] = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.id, versionId))
    .all()
  assert.equal(version.arrangementStatus, 'completed')
  assert.equal(version.arrangementError, null)

  const statusResponse = await segmentsRoute.request(`/arrangement-status?episode_id=${episodeId}&storyboard_version_id=${versionId}`)
  assert.equal(statusResponse.status, 200)
  const statusBody = await statusResponse.json() as any
  assert.equal(statusBody.data.status, 'completed')
  assert.equal(statusBody.data.error, null)
  assert.equal(statusBody.data.segment_count, 1)
  assert.equal(statusBody.data.story_context_count, 1)
})

test('story-context endpoint uses selected text config for model calls', async () => {
  const { episodeId, versionId } = insertSegmentStoryContextFixture()
  const ts = now()
  const selectedTextConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Selected Segment Context Text',
    baseUrl: 'https://selected-segment-context.example.com/v1',
    apiKey: 'selected-key',
    model: JSON.stringify(['selected-segment-context-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  __setSegmentStoryContextGenerateText_FOR_TESTS(async ({ model, textConfig }) => {
    assert.equal(model, 'selected-segment-context-text')
    assert.equal(textConfig?.id, selectedTextConfigId)
    return 'HANNAH刚刚停在门前犹豫，这一段使用当前片段审片文本模型生成剧情说明，并继续服务后续视频 Prompt。'
  })

  const arrangeResponse = await segmentsRoute.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: versionId,
      force: true,
    }),
  })
  assert.equal(arrangeResponse.status, 201)
  const arrangeBody = await arrangeResponse.json() as any
  const segmentId = Number(arrangeBody.data[0].id)

  const response = await segmentsRoute.request(`/${segmentId}/story-context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text_config_id: selectedTextConfigId }),
  })
  const body = await response.json() as any
  assert.equal(response.status, 200, body.message || body.error || JSON.stringify(body))
  assert.equal(body.data.story_context, 'HANNAH刚刚停在门前犹豫，这一段使用当前片段审片文本模型生成剧情说明，并继续服务后续视频 Prompt。')
})

test('story-context endpoint returns provider failure details instead of an empty message', async () => {
  const { episodeId, versionId } = insertSegmentStoryContextFixture()
  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => {
    const error: any = new Error('')
    error.statusCode = 403
    error.responseBody = JSON.stringify({
      code: 'INSUFFICIENT_BALANCE',
      message: 'Insufficient account balance',
    })
    throw error
  })

  const arrangeResponse = await segmentsRoute.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: versionId,
      force: true,
    }),
  })
  assert.equal(arrangeResponse.status, 201)
  const arrangeBody = await arrangeResponse.json() as any
  const segmentId = Number(arrangeBody.data[0].id)

  const response = await segmentsRoute.request(`/${segmentId}/story-context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  const body = await response.json() as any

  assert.equal(response.status, 400)
  assert.match(body.message, /文本模型「Stub Text」调用失败（HTTP 403）：Insufficient account balance/)
})

test('story-context endpoint ignores empty adjacent segments and still generates current segment context', async () => {
  const { episodeId, versionId } = insertSegmentStoryContextFixture()
  const ts = now()
  const storyboardRows = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, versionId))
    .all()
  const secondStoryboardId = Number(storyboardRows.find(row => Number(row.storyboardNumber) === 2)?.id || 0)
  assert.ok(secondStoryboardId)

  const emptySegmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: versionId,
    segmentNumber: 1,
    title: '空片段',
    description: '这个片段当前没有挂镜头',
    duration: 5,
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const targetSegmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: versionId,
    segmentNumber: 2,
    title: '目标片段',
    description: '应当正常生成剧情说明',
    duration: 5,
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.segmentStoryboards).values({
    segmentId: targetSegmentId,
    storyboardId: secondStoryboardId,
    position: 1,
    createdAt: ts,
  }).run()

  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => '尽管前一个片段暂时没有镜头，这个片段依然应该能正常补齐剧情说明。')

  const response = await segmentsRoute.request(`/${targetSegmentId}/story-context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  const body = await response.json() as any

  assert.equal(response.status, 200, body.message || body.error || JSON.stringify(body))
  assert.equal(body.data.id, targetSegmentId)
  assert.equal(body.data.story_context, '尽管前一个片段暂时没有镜头，这个片段依然应该能正常补齐剧情说明。')

  const [emptySegment] = db.select().from(schema.segments).where(eq(schema.segments.id, emptySegmentId)).all()
  const [targetSegment] = db.select().from(schema.segments).where(eq(schema.segments.id, targetSegmentId)).all()
  assert.equal(emptySegment.storyContext, null)
  assert.equal(targetSegment.storyContext, '尽管前一个片段暂时没有镜头，这个片段依然应该能正常补齐剧情说明。')
})

test('story-context endpoint rejects direct stale segment ids after storyboards are replaced', async () => {
  const { episodeId, versionId } = insertSegmentStoryContextFixture()
  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => {
    throw new Error('stale segment should not call story context model')
  })

  const arrangeResponse = await segmentsRoute.request('/auto-arrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: versionId,
      force: true,
    }),
  })
  assert.equal(arrangeResponse.status, 201)
  const arrangeBody = await arrangeResponse.json() as any
  const segmentId = Number(arrangeBody.data[0].id)
  const ts = now()

  db.delete(schema.storyboards)
    .where(eq(schema.storyboards.storyboardVersionId, versionId))
    .run()
  db.insert(schema.storyboards).values([
    {
      episodeId,
      storyboardVersionId: versionId,
      storyboardNumber: 1,
      title: '新镜头 1',
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      episodeId,
      storyboardVersionId: versionId,
      storyboardNumber: 2,
      title: '新镜头 2',
      duration: 5,
      createdAt: ts,
      updatedAt: ts,
    },
  ]).run()

  const response = await segmentsRoute.request(`/${segmentId}/story-context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  const body = await response.json() as any

  assert.equal(response.status, 400)
  assert.match(body.message, /片段分组已过期/)
  const [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(segment.status, 'outdated')
  assert.ok(segment.deletedAt)
})

test('rearrange saves boundary edits and preserves unchanged segment outputs', async () => {
  const { episodeId, versionId, storyboardIds, segmentIds } = insertRearrangeFixture()

  const response = await segmentsRoute.request('/rearrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: versionId,
      groups: [
        { storyboard_ids: [storyboardIds[0]] },
        { storyboard_ids: storyboardIds.slice(1, 4) },
        { storyboard_ids: [storyboardIds[4]] },
      ],
    }),
  })
  const body = await response.json() as any
  assert.equal(response.status, 200, body.message || body.error || JSON.stringify(body))
  assert.equal(body.data.segments.length, 3)
  assert.deepEqual(
    body.data.segments.map((segment: any) => segment.storyboards.map((shot: any) => shot.id)),
    [[storyboardIds[0]], storyboardIds.slice(1, 4), [storyboardIds[4]]],
  )
  assert.ok(body.data.warnings.length >= 1)

  const [oldFirst] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentIds[0])).all()
  const [oldSecond] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentIds[1])).all()
  const [oldThird] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentIds[2])).all()
  assert.equal(oldFirst.status, 'outdated')
  assert.equal(oldSecond.status, 'outdated')
  assert.equal(oldThird.status, 'active')
  assert.equal(oldThird.videoUrl, 'static/videos/old-3.mp4')
  assert.equal(oldThird.storyContext, '旧上下文-C')
  assert.equal(oldThird.videoPrompt, '旧视频Prompt-C')

  const changedSegments = db.select().from(schema.segments)
    .where(eq(schema.segments.storyboardVersionId, versionId))
    .all()
    .filter(row => !row.deletedAt && row.id !== segmentIds[2])
  assert.equal(changedSegments.length, 2)
  assert.deepEqual(changedSegments.map(row => row.videoUrl || ''), ['', ''])
  assert.deepEqual(changedSegments.map(row => row.storyContext || ''), ['', ''])
  assert.deepEqual(changedSegments.map(row => row.videoPrompt || ''), ['', ''])

  const [version] = db.select().from(schema.storyboardVersions)
    .where(eq(schema.storyboardVersions.id, versionId))
    .all()
  assert.equal(version.arrangementStatus, 'completed')
  assert.equal(version.arrangementError, null)
})

test('segment patch accepts camelCase videoPrompt and preserves outputs when requested', async () => {
  const { segmentIds } = insertRearrangeFixture()
  const segmentId = segmentIds[0]

  const response = await segmentsRoute.request(`/${segmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      videoPrompt: '新的 camelCase 视频 Prompt',
      preserveVideoOutputs: true,
    }),
  })
  const body = await response.json() as any

  assert.equal(response.status, 200, body.message || body.error || JSON.stringify(body))
  assert.equal(body.data.video_prompt, '新的 camelCase 视频 Prompt')
  assert.equal(body.data.video_url, 'static/videos/old-1.mp4')
  assert.equal(body.data.selected_video_gen_id, 101)

  const [row] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(row.videoPrompt, '新的 camelCase 视频 Prompt')
  assert.equal(row.videoUrl, 'static/videos/old-1.mp4')
  assert.equal(row.selectedVideoGenId, 101)
})

test('segment patch accepts camelCase videoPrompt and invalidates outputs when preservation is not requested', async () => {
  const { segmentIds } = insertRearrangeFixture()
  const segmentId = segmentIds[0]

  const response = await segmentsRoute.request(`/${segmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      videoPrompt: '新的 camelCase 视频 Prompt',
    }),
  })
  const body = await response.json() as any

  assert.equal(response.status, 200, body.message || body.error || JSON.stringify(body))
  assert.equal(body.data.video_prompt, '新的 camelCase 视频 Prompt')
  assert.equal(body.data.video_url, null)
  assert.equal(body.data.selected_video_gen_id, null)
  assert.equal(body.data.status, 'pending')

  const [row] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(row.videoPrompt, '新的 camelCase 视频 Prompt')
  assert.equal(row.videoUrl, null)
  assert.equal(row.selectedVideoGenId, null)
  assert.equal(row.status, 'pending')
})

test('rearrange rejects invalid groups before changing segments', async () => {
  const { episodeId, versionId, storyboardIds, segmentIds } = insertRearrangeFixture()
  const invalidPayloads = [
    { groups: [{ storyboard_ids: [storyboardIds[0], storyboardIds[0]] }] },
    { groups: [{ storyboard_ids: storyboardIds.slice(0, 4) }] },
    { groups: [{ storyboard_ids: [storyboardIds[1], storyboardIds[0], ...storyboardIds.slice(2)] }] },
    { groups: [{ storyboard_ids: [] }, { storyboard_ids: storyboardIds }] },
    { groups: [{ storyboard_ids: storyboardIds.slice(0, 4) }, { storyboard_ids: [storyboardIds[4]] }] },
  ]

  for (const payload of invalidPayloads) {
    const response = await segmentsRoute.request('/rearrange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: episodeId,
        storyboard_version_id: versionId,
        ...payload,
      }),
    })
    assert.equal(response.status, 400)
  }

  const activeSegments = db.select().from(schema.segments)
    .where(eq(schema.segments.storyboardVersionId, versionId))
    .all()
    .filter(row => !row.deletedAt && row.status !== 'outdated')
  assert.deepEqual(activeSegments.map(row => row.id), segmentIds)
})

test('rearrange requires a locked storyboard version', async () => {
  const { episodeId, versionId, storyboardIds } = insertRearrangeFixture({ locked: false })

  const response = await segmentsRoute.request('/rearrange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episodeId,
      storyboard_version_id: versionId,
      groups: [{ storyboard_ids: storyboardIds }],
    }),
  })
  assert.equal(response.status, 400)
})
