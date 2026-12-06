import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, sql } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-character-voice-sample-'))
process.env.DB_PATH = path.join(tempDir, 'character-voice-sample.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const charactersRoute = (await import('../src/routes/characters.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

async function withBrokenAssetOccurrencesTableAsync<T>(fn: () => Promise<T>) {
  db.run(sql.raw('ALTER TABLE asset_occurrences RENAME TO asset_occurrences_broken'))
  try {
    return await fn()
  } finally {
    db.run(sql.raw('ALTER TABLE asset_occurrences_broken RENAME TO asset_occurrences'))
  }
}

function findCharacterIdentity(dramaId: number, canonicalName: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.kind === 'character' && item.canonicalName === canonicalName)
  if (!identity) throw new Error(`Missing character identity: ${canonicalName}`)
  return identity
}

async function mergeCharacters(dramaId: number, sourceName: string, targetName: string) {
  const source = findCharacterIdentity(dramaId, sourceName)
  const target = findCharacterIdentity(dramaId, targetName)
  const response = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: source.id,
      target_identity_id: target.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(response.status, 200)
}

async function withMockedTTSProvider<T>(run: () => Promise<T>, onRequest?: () => void | Promise<void>) {
  const originalFetch = globalThis.fetch
  const requests: any[] = []
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body || '{}')))
    await onRequest?.()
    return new Response(JSON.stringify({
      base_resp: { status_code: 0, status_msg: 'ok' },
      data: {
        audio: Buffer.from('stub-audio').toString('hex'),
        extra_info: {
          audio_length: 1200,
          audio_format: 'mp3',
        },
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  try {
    const result = await run()
    return { result, requests }
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('voice sample generation uses the canonical merged character and syncs asset metadata', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '角色试听 canonical 测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Stub Audio',
    baseUrl: 'https://audio.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const audioConfigId = Number(audioConfigRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    audioConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const sourceRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    voiceStyle: 'nova',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceCharacterId = Number(sourceRes.lastInsertRowid)
  const targetCharacterId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceCharacterId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  await mergeCharacters(dramaId, '林雨', '林雨-定版')

  const { requests } = await withMockedTTSProvider(async () => {
    const response = await charactersRoute.request(`/${sourceCharacterId}/generate-voice-sample`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: episodeId }),
    })
    assert.equal(response.status, 200)
    const body = await response.json() as any
    assert.match(body.data.voice_sample_url, /^static\/audio\//)
  })

  assert.equal(requests.length, 1)
  assert.equal(requests[0].voice_setting.voice_id, 'nova')
  assert.match(requests[0].text, /林雨-定版/)

  const [sourceCharacter] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, sourceCharacterId)).all()
  const [targetCharacter] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, targetCharacterId)).all()
  assert.match(sourceCharacter.voiceSampleUrl || '', /^static\/audio\//)
  assert.match(targetCharacter.voiceSampleUrl || '', /^static\/audio\//)

  const activeIdentity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.status === 'active')
  assert.ok(activeIdentity)
  assert.match(JSON.parse(activeIdentity!.metadataJson || '{}').voice_sample_url || '', /^static\/audio\//)
})

test('voice sample text follows English project spoken language', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'English voice sample',
    language: 'en',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Stub Audio',
    baseUrl: 'https://audio.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const audioConfigId = Number(audioConfigRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: 'Episode 1',
    audioConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: 'Cindy',
    voiceStyle: 'nova',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  const { requests } = await withMockedTTSProvider(async () => {
    const response = await charactersRoute.request(`/${characterId}/generate-voice-sample`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: episodeId }),
    })
    assert.equal(response.status, 200)
  })

  assert.equal(requests.length, 1)
  assert.match(requests[0].text, /^Hello, I am Cindy/)
  assert.doesNotMatch(requests[0].text, /你好/)
})

test('voice sample generation rejects an episode from another drama', async () => {
  const ts = now()
  const sourceDramaRes = db.insert(schema.dramas).values({
    title: '角色试听项目边界',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceDramaId = Number(sourceDramaRes.lastInsertRowid)
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '另一个项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Stub Audio',
    baseUrl: 'https://audio.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const audioConfigId = Number(audioConfigRes.lastInsertRowid)
  const otherEpisodeRes = db.insert(schema.episodes).values({
    dramaId: otherDramaId,
    episodeNumber: 1,
    title: '另一个项目第1集',
    audioConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherEpisodeId = Number(otherEpisodeRes.lastInsertRowid)
  const characterRes = db.insert(schema.characters).values({
    dramaId: sourceDramaId,
    name: '林雨',
    voiceStyle: 'nova',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  const { requests } = await withMockedTTSProvider(async () => {
    const response = await charactersRoute.request(`/${characterId}/generate-voice-sample`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: otherEpisodeId }),
    })
    assert.equal(response.status, 400)
    const body = await response.json() as any
    assert.match(body.message, /episode drama/)
  })

  assert.equal(requests.length, 0)
  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.voiceSampleUrl, null)
})

test('voice sample generation rechecks the project before writing back', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '试听写回目标失效测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Stub Audio',
    baseUrl: 'https://audio.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const audioConfigId = Number(audioConfigRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    audioConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'nova',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  await syncDramaLibrary(dramaId)

  const { requests } = await withMockedTTSProvider(async () => {
    const response = await charactersRoute.request(`/${characterId}/generate-voice-sample`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: episodeId }),
    })
    assert.equal(response.status, 400)
    const body = await response.json() as any
    assert.match(body.message, /音色试听目标已失效/)
  }, async () => {
    db.update(schema.dramas)
      .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
      .where(eq(schema.dramas.id, dramaId))
      .run()
  })

  assert.equal(requests.length, 1)
  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.voiceSampleUrl, null)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
  assert.equal(Boolean(JSON.parse(identity.metadataJson || '{}').voice_sample_url), false)
})

test('older voice sample completion is retained without replacing a newer voice intent', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '试听当前意图测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Stub Audio',
    baseUrl: 'https://audio.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const audioConfigId = Number(audioConfigRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    audioConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'nova',
    voiceSampleUrl: 'static/audio/current.mp3',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  await syncDramaLibrary(dramaId)

  const { requests } = await withMockedTTSProvider(async () => {
    const response = await charactersRoute.request(`/${characterId}/generate-voice-sample`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: episodeId }),
    })
    assert.equal(response.status, 200)
    const body = await response.json() as any
    assert.equal(body.data.retained_history_only, true)
    assert.match(body.data.reason, /晚于当前最新生成意图/)
    assert.match(body.data.voice_sample_url, /^static\/audio\//)
  }, async () => {
    db.update(schema.characters)
      .set({
        voiceStyle: 'alloy',
        voiceSampleUrl: 'static/audio/newer-current.mp3',
        updatedAt: now(),
      })
      .where(eq(schema.characters.id, characterId))
      .run()
  })

  assert.equal(requests.length, 1)
  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.voiceStyle, 'alloy')
  assert.equal(character.voiceSampleUrl, 'static/audio/newer-current.mp3')
})

test('voice sample generation does not write current character when asset sync fails', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '试听同步失败测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const audioConfigRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'audio',
    provider: 'minimax',
    name: 'Stub Audio',
    baseUrl: 'https://audio.example.com',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-audio']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const audioConfigId = Number(audioConfigRes.lastInsertRowid)
  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    audioConfigId,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    voiceStyle: 'nova',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  await syncDramaLibrary(dramaId)

  const { requests } = await withMockedTTSProvider(async () => {
    await withBrokenAssetOccurrencesTableAsync(async () => {
      const response = await charactersRoute.request(`/${characterId}/generate-voice-sample`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episode_id: episodeId }),
      })
      assert.equal(response.status, 400)
      const body = await response.json() as any
      assert.match(body.message, /保存到当前角色失败/)
    })
  })

  assert.equal(requests.length, 1)
  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.voiceSampleUrl, null)
  const identity = findCharacterIdentity(dramaId, '林雨')
  assert.equal(Boolean(JSON.parse(identity.metadataJson || '{}').voice_sample_url), false)
})
