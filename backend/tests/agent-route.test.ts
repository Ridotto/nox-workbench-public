import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-agent-route-'))
process.env.DB_PATH = path.join(tempDir, 'agent-route.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const agentRoute = (await import('../src/routes/agent.js')).default
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedTextConfig(ts: string) {
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Stub Text',
    baseUrl: 'https://text.example.com/v1',
    apiKey: 'test-key',
    model: JSON.stringify(['stub-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

test('agent chat rejects an episode from another drama before running any agent', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Agent 当前项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const otherDramaRes = db.insert(schema.dramas).values({
    title: 'Agent 其他项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const response = await agentRoute.request('/script_rewriter/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: otherDramaId,
      episode_id: episodeId,
      message: '不要跨项目运行 Agent',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /剧集不属于当前项目/)
  assert.equal(db.select().from(schema.episodeStageRuns).all().length, 0)
})

test('agent chat rejects deleted projects before running any agent', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Agent 已删除项目',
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
  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const response = await agentRoute.request('/script_rewriter/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      message: '删除项目不应进入 Agent',
    }),
  })

  assert.equal(response.status, 400)
  assert.equal(db.select().from(schema.episodeStageRuns).all().length, 0)
})

test('agent chat rejects a source storyboard version from another episode before running any agent', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Agent 分镜项目',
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
  const otherEpisodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherEpisodeId = Number(otherEpisodeRes.lastInsertRowid)
  const otherVersionRes = db.insert(schema.storyboardVersions).values({
    episodeId: otherEpisodeId,
    versionNumber: 1,
    label: 'V1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherVersionId = Number(otherVersionRes.lastInsertRowid)

  const response = await agentRoute.request('/storyboard_refiner/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      source_storyboard_version_id: otherVersionId,
      message: '不要读取其他集的分镜版本',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /不属于当前集/)
  assert.equal(db.select().from(schema.episodeStageRuns).all().length, 0)
})

test('storyboard breaker chat returns a background stage instead of waiting for long model output', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Agent 分镜后台项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    content: 'Wing enters the alley. Wing sees the silver key.',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  seedTextConfig(ts)

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Promise<Response>(() => {})) as typeof fetch
  try {
    const response = await withTimeout(agentRoute.request('/storyboard_breaker/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drama_id: dramaId,
        episode_id: episodeId,
        message: '请拆解分镜',
      }),
    }), 300)

    assert.equal(response.status, 200)
    const body = await response.json() as any
    assert.equal(body.data.queued, true)
    assert.equal(body.data.forced_background, true)
    assert.equal(body.data.stage_type, 'storyboard')
    assert.ok(body.data.storyboard_version_id)

    const [stageRun] = db.select().from(schema.episodeStageRuns)
      .where(eq(schema.episodeStageRuns.episodeId, episodeId))
      .all()
      .filter(item => item.stageType === 'storyboard')
    assert.equal(stageRun.status, 'processing')
    assert.match(stageRun.inputSnapshot || '', /storyboard_version_id/)
  } finally {
    globalThis.fetch = originalFetch
  }
})
