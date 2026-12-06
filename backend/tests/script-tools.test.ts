import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-script-tools-'))
process.env.DB_PATH = path.join(tempDir, 'script-tools.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const { createScriptTools } = await import('../src/agents/tools/script-tools.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedEpisode() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '脚本工具测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    content: '原始小说内容',
    scriptContent: '旧剧本',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return { dramaId, episodeId: Number(episodeRes.lastInsertRowid), ts }
}

test('script tools reject deleted projects before reading or saving', async () => {
  const { dramaId, episodeId, ts } = seedEpisode()
  const tools = createScriptTools(episodeId)

  const readBefore = await tools.readEpisodeScript.execute({}) as any
  assert.equal(readBefore.content, '原始小说内容')

  const saveBefore = await tools.saveScript.execute({ content: '新剧本' }) as any
  assert.equal(saveBefore.message, 'Script saved')

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const readAfter = await tools.readEpisodeScript.execute({}) as any
  assert.match(readAfter.error, /Episode not found/)

  const rewriteAfter = await tools.rewriteToScreenplay.execute({ instructions: '继续改写' }) as any
  assert.match(rewriteAfter.error, /Episode not found/)

  const saveAfter = await tools.saveScript.execute({ content: '不应保存' }) as any
  assert.match(saveAfter.error, /Episode not found/)

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.scriptContent, '新剧本')
})
