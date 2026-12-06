import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-api-key-encryption-'))
const originalDbPath = process.env.DB_PATH
const originalEncryptionKey = process.env.HUOBAO_ENCRYPTION_KEY
process.env.DB_PATH = path.join(tempDir, 'encryption.db')
process.env.HUOBAO_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  __resetAppKeyCache_FOR_TESTS,
  decryptSecret,
  encryptSecret,
  isEncryptedPayload,
} = await import('../src/utils/crypto.js')
const { getActiveConfig, getConfigById } = await import('../src/services/ai.js')
const { default: aiConfigs } = await import('../src/routes/aiConfigs.js')
const { now } = await import('../src/utils/response.js')
const { migrateKeys } = await import('../scripts/migrate-encrypt-keys.js')

after(() => {
  closeDb()
  if (originalDbPath === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = originalDbPath
  if (originalEncryptionKey === undefined) delete process.env.HUOBAO_ENCRYPTION_KEY
  else process.env.HUOBAO_ENCRYPTION_KEY = originalEncryptionKey
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.aiServiceProviders).run()
  __resetAppKeyCache_FOR_TESTS()
})

function insertTextConfig(values: Partial<typeof schema.aiServiceConfigs.$inferInsert> = {}) {
  const ts = now()
  const result = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Encrypted Text',
    baseUrl: 'https://api.example.com',
    apiKey: 'plain-fallback',
    model: JSON.stringify(['gpt-4.1-mini']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
    ...values,
  }).run()

  return Number(result.lastInsertRowid)
}

test('encrypt/decrypt round trip keeps plaintext out of the payload', () => {
  const plain = 'test-key-very-secret-token-1234567890'
  const encrypted = encryptSecret(plain)

  assert.equal(isEncryptedPayload(encrypted), true)
  assert.notEqual(encrypted, plain)
  assert.equal(decryptSecret(encrypted), plain)
})

test('encryptSecret uses a random IV for the same input', () => {
  const first = encryptSecret('same-input')
  const second = encryptSecret('same-input')

  assert.notEqual(first, second)
  assert.equal(decryptSecret(first), 'same-input')
  assert.equal(decryptSecret(second), 'same-input')
})

test('decryptSecret rejects tampered ciphertext', () => {
  const encrypted = encryptSecret('hello')
  const tampered = encrypted.slice(0, -2) + 'XX'

  assert.throws(() => decryptSecret(tampered))
})

test('isEncryptedPayload distinguishes plain keys from encrypted values', () => {
  assert.equal(isEncryptedPayload('test-key-plain-key'), false)
  assert.equal(isEncryptedPayload(''), false)
  assert.equal(isEncryptedPayload(encryptSecret('x')), true)
})

test('getActiveConfig prefers encrypted_api_key when both columns are populated', () => {
  insertTextConfig({
    apiKey: 'plain-fallback',
    encryptedApiKey: encryptSecret('encrypted-correct'),
  })

  const config = getActiveConfig('text')

  assert.ok(config)
  assert.equal(config.apiKey, 'encrypted-correct')
})

test('getActiveConfig falls back to api_key when encrypted_api_key is empty', () => {
  insertTextConfig({
    apiKey: 'plain-only',
    encryptedApiKey: null,
  })

  const config = getActiveConfig('text')

  assert.ok(config)
  assert.equal(config.apiKey, 'plain-only')
})

test('getActiveConfig falls back to api_key when encrypted_api_key is corrupted', () => {
  insertTextConfig({
    apiKey: 'plain-fallback',
    encryptedApiKey: 'v1:garbage:garbage:garbage',
  })

  const config = getActiveConfig('text')

  assert.ok(config)
  assert.equal(config.apiKey, 'plain-fallback')
})

test('getConfigById decrypts encrypted_api_key', () => {
  const id = insertTextConfig({
    apiKey: 'plain-fallback',
    encryptedApiKey: encryptSecret('encrypted-by-id'),
  })

  const config = getConfigById(id)

  assert.ok(config)
  assert.equal(config.apiKey, 'encrypted-by-id')
})

test('POST /ai-configs stores keys only in encrypted_api_key without exposing encrypted payload', async () => {
  const response = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: 'openai',
      name: 'Route Config',
      base_url: 'https://api.example.com',
      api_key: 'test-key-route-secret',
      model: ['gpt-4.1-mini'],
      settings: { protocol: 'openai' },
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 201)
  assert.equal(payload.data.has_encrypted_key, true)
  assert.equal(payload.data.has_api_key, true)
  assert.equal('api_key' in payload.data, false)
  assert.equal('encrypted_api_key' in payload.data, false)

  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, payload.data.id)).all()
  assert.equal(stored.apiKey, '')
  assert.ok(stored.encryptedApiKey)
  assert.equal(decryptSecret(String(stored.encryptedApiKey)), 'test-key-route-secret')
})

test('PUT /ai-configs replaces legacy plaintext with encrypted storage', async () => {
  const id = insertTextConfig({
    apiKey: 'legacy-plain-before-update',
    encryptedApiKey: null,
  })

  const response = await aiConfigs.request(`/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: 'openai',
      name: 'Updated Route Config',
      base_url: 'https://api.example.com',
      api_key: 'test-key-updated-secret',
      model: ['gpt-4.1-mini'],
      settings: { protocol: 'openai' },
    }),
  })

  assert.equal(response.status, 200)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, id)).all()
  assert.equal(stored.apiKey, '')
  assert.ok(stored.encryptedApiKey)
  assert.equal(decryptSecret(String(stored.encryptedApiKey)), 'test-key-updated-secret')
})

test('provider profile encrypted key can be reused by service configs', async () => {
  const ts = now()
  const profile = db.insert(schema.aiServiceProviders).values({
    serviceType: 'text',
    name: 'encrypted-profile',
    displayName: 'Encrypted Profile',
    provider: 'openai',
    defaultUrl: 'https://relay.example.com',
    queryEndpoint: '/models',
    apiKey: '',
    encryptedApiKey: encryptSecret('test-key-profile-encrypted'),
    presetModels: JSON.stringify([]),
    isCustom: true,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await aiConfigs.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'text',
      provider: 'Encrypted Profile',
      name: 'Config From Encrypted Profile',
      model: ['gpt-4.1-mini'],
      settings: {
        protocol: 'openai',
        provider_profile_id: Number(profile.lastInsertRowid),
      },
    }),
  })
  const payload = await response.json() as any

  assert.equal(response.status, 201)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, payload.data.id)).all()
  assert.equal(stored.apiKey, '')
  assert.ok(stored.encryptedApiKey)
  assert.equal(decryptSecret(String(stored.encryptedApiKey)), 'test-key-profile-encrypted')
})

test('key migration verifies encrypted keys before clearing legacy plaintext', () => {
  const id = insertTextConfig({
    apiKey: 'legacy-plain-key',
    encryptedApiKey: 'v1:garbage:garbage:garbage',
  })

  const result = migrateKeys()

  assert.equal(result.configs.encrypted, 1)
  assert.equal(result.configs.cleared, 1)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, id)).all()
  assert.equal(stored.apiKey, '')
  assert.ok(stored.encryptedApiKey)
  assert.equal(decryptSecret(String(stored.encryptedApiKey)), 'legacy-plain-key')
})

test('key migration keeps verified encrypted values while clearing duplicate plaintext', () => {
  const encrypted = encryptSecret('already-encrypted-key')
  const id = insertTextConfig({
    apiKey: 'already-encrypted-key',
    encryptedApiKey: encrypted,
  })

  const result = migrateKeys()

  assert.equal(result.configs.encrypted, 0)
  assert.equal(result.configs.cleared, 1)
  const [stored] = db.select().from(schema.aiServiceConfigs)
    .where(eq(schema.aiServiceConfigs.id, id)).all()
  assert.equal(stored.apiKey, '')
  assert.equal(stored.encryptedApiKey, encrypted)
  assert.equal(decryptSecret(String(stored.encryptedApiKey)), 'already-encrypted-key')
})
