import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-tts-generation-'))
process.env.DB_PATH = path.join(tempDir, 'tts-generation.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { generateTTS } = await import('../src/services/tts-generation.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.aiServiceConfigs).run()
})

test('generateTTS surfaces actionable provider context on network failures', async () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Broken Audio',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await assert.rejects(
    () => generateTTS({ text: '别过来。', voice: 'alloy' }),
    (error: any) => {
      assert.match(String(error?.message || ''), /音频服务连接失败/)
      assert.match(String(error?.message || ''), /minimax/i)
      assert.match(String(error?.message || ''), /127\.0\.0\.1:9/)
      return true
    },
  )
})

test('generateTTS rejects unsupported audio protocols without falling back to MiniMax', async () => {
  const ts = now()
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'openai',
    name: 'Unsupported Audio',
    baseUrl: 'https://api.openai.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['tts-1']),
    settings: JSON.stringify({ protocol: 'openai' }),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const originalFetch = globalThis.fetch
  let fetchCount = 0
  globalThis.fetch = (async () => {
    fetchCount += 1
    return new Response('{}', { status: 200 })
  }) as typeof fetch

  try {
    await assert.rejects(
      () => generateTTS({ text: '别过来。', voice: 'alloy' }),
      /协议「openai」不支持音频生成/,
    )
    assert.equal(fetchCount, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
