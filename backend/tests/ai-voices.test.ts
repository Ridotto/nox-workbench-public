import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-ai-voices-'))
const originalDbPath = process.env.DB_PATH
const originalEncryptionKey = process.env.HUOBAO_ENCRYPTION_KEY
process.env.DB_PATH = path.join(tempDir, 'ai-voices.db')
process.env.HUOBAO_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString('base64')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { default: aiVoices } = await import('../src/routes/aiVoices.js')
const { encryptSecret, __resetAppKeyCache_FOR_TESTS } = await import('../src/utils/crypto.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  if (originalDbPath === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = originalDbPath
  if (originalEncryptionKey === undefined) delete process.env.HUOBAO_ENCRYPTION_KEY
  else process.env.HUOBAO_ENCRYPTION_KEY = originalEncryptionKey
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.aiVoices).run()
  db.delete(schema.aiServiceConfigs).run()
  __resetAppKeyCache_FOR_TESTS()
})

function insertAudioConfig(values: Partial<typeof schema.aiServiceConfigs.$inferInsert> = {}) {
  const ts = now()
  const result = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'MiniMax Audio',
    baseUrl: 'https://api.minimax.io',
    apiKey: '',
    encryptedApiKey: encryptSecret('test-key-encrypted-minimax'),
    model: JSON.stringify(['speech-02']),
    settings: JSON.stringify({ protocol: 'minimax' }),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
    ...values,
  }).run()
  return Number(result.lastInsertRowid)
}

test('sync uses decrypted key for active MiniMax audio config and stores allowed voices only', async () => {
  insertAudioConfig()
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; authorization: string; body: any }> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url
    requests.push({
      url,
      authorization: String((init?.headers as Record<string, string>)?.Authorization || ''),
      body: JSON.parse(String(init?.body || '{}')),
    })
    return new Response(JSON.stringify({
      base_resp: { status_code: 0, status_msg: 'ok' },
      system_voice: [
        { voice_id: 'Chinese (Mandarin)_Warm_Girl', voice_name: '温暖少女', description: ['warm'] },
        { voice_id: 'English_Trustworthy_Man', voice_name: 'Trustworthy Man', description: ['calm'] },
        { voice_id: 'Japanese_CalmLady', voice_name: 'Calm Lady', description: ['jp'] },
        { voice_id: 'female-shaonv-jingpin', voice_name: '少女音色-beta', description: ['beta'] },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  try {
    const response = await aiVoices.request('/sync', { method: 'POST' })
    const payload = await response.json() as any

    assert.equal(response.status, 200)
    assert.equal(payload.data.count, 2)
    assert.equal(payload.data.message, 'Synced 2 voices')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, 'https://api.minimax.io/v1/get_voice')
    assert.equal(requests[0].authorization, 'Bearer test-key-encrypted-minimax')
    assert.deepEqual(requests[0].body, { voice_type: 'all' })

    const rows = db.select().from(schema.aiVoices).all()
    assert.deepEqual(rows.map(row => row.voiceId).sort(), [
      'Chinese (Mandarin)_Warm_Girl',
      'English_Trustworthy_Man',
    ])
    assert.deepEqual(rows.map(row => row.language).sort(), ['中文', '英语'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('sync returns 400 and does not call provider when no active MiniMax audio config exists', async () => {
  insertAudioConfig({
    serviceType: 'text',
    isActive: true,
  })
  const originalFetch = globalThis.fetch
  let fetchCount = 0
  globalThis.fetch = (async () => {
    fetchCount += 1
    return new Response('{}', { status: 200 })
  }) as typeof fetch

  try {
    const response = await aiVoices.request('/sync', { method: 'POST' })
    const payload = await response.json() as any

    assert.equal(response.status, 400)
    assert.match(payload.message, /No active minimax audio config found/)
    assert.equal(fetchCount, 0)
    assert.equal(db.select().from(schema.aiVoices).all().length, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
