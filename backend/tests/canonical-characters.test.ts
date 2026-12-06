import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, sql } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-canonical-characters-'))
process.env.DB_PATH = path.join(tempDir, 'canonical-characters.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const charactersRoute = (await import('../src/routes/characters.js')).default
const dramasRoute = (await import('../src/routes/dramas.js')).default
const {
  applyImageGenerationToTarget,
} = await import('../src/services/generation-history.js')
const {
  setCanonicalCharacterVoice,
  setCanonicalCharacterVoiceSample,
} = await import('../src/services/canonical-asset-service.js')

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
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.characters).run()
  db.delete(schema.assets).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedDrama() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Canonical characters 测试',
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
  return { dramaId, episodeId, ts }
}

function characterIdentity(dramaId: number, name: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .find(item => item.kind === 'character' && item.referenceName === name)
  assert.ok(identity, `missing character identity ${name}`)
  return identity!
}

test('character create writes canonical asset library and legacy projection', async () => {
  const { dramaId, episodeId } = seedDrama()

  const response = await charactersRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '林雨',
      role: '女主',
      description: '急诊医生',
      appearance: '白色风衣',
      personality: '冷静',
      image_prompt: '林雨定妆照',
      voice_style: 'nova',
      voice_provider: 'minimax',
      local_path: 'static/characters/linyu.png',
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as any
  assert.equal(body.data.name, '林雨')
  assert.equal(body.data.localPath, 'static/characters/linyu.png')

  const identity = characterIdentity(dramaId, '林雨')
  assert.equal(identity.scope, 'episode')
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.equal(metadata.role, '女主')
  assert.equal(metadata.voice_style, 'nova')
  assert.equal(metadata.voice_provider, 'minimax')

  const [version] = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identity.id)).all()
  assert.equal(version.isCurrent, true)
  assert.equal(version.localPath, 'static/characters/linyu.png')

  const [episodeLink] = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId)).all()
  assert.equal(episodeLink.characterId, body.data.id)
  const [occurrence] = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrence.episodeId, episodeId)
  assert.equal(occurrence.storyboardId, null)
})

test('custom character draft creation avoids placeholder name collisions and draft aliases', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const episode2Id = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const firstResponse = await charactersRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, is_custom: true, auto_name: true }),
  })
  assert.equal(firstResponse.status, 201)
  const first = (await firstResponse.json() as any).data
  assert.equal(first.name, '未命名角色-第1集-001')

  const secondResponse = await charactersRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, is_custom: true, auto_name: true }),
  })
  assert.equal(secondResponse.status, 201)
  const second = (await secondResponse.json() as any).data
  assert.equal(second.name, '未命名角色-第1集-002')

  const renameResponse = await charactersRoute.request(`/${first.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'QA自定义角色' }),
  })
  assert.equal(renameResponse.status, 200)
  const identity = characterIdentity(dramaId, 'QA自定义角色')
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.ok(!(metadata.aliases || []).includes('未命名角色-第1集-001'))

  const legacyPlaceholderResponse = await charactersRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episode2Id, name: '自定义角色', is_custom: true }),
  })
  assert.equal(legacyPlaceholderResponse.status, 201)
  const legacyPlaceholder = (await legacyPlaceholderResponse.json() as any).data
  assert.equal(legacyPlaceholder.name, '未命名角色-第2集-001')
})

test('character update keeps old name as alias and projects only primary legacy row after merge', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '林雨旧版',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const targetId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '林雨定版',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceId, createdAt: ts }).run()
  db.insert(schema.assetIdentities).values({
    id: 1001,
    dramaId,
    kind: 'character',
    canonicalName: '林雨定版',
    referenceName: '林雨定版',
    scope: 'episode',
    status: 'active',
    metadataJson: JSON.stringify({ voice_style: 'alloy' }),
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assetLegacyLinks).values({
    assetIdentityId: 1001,
    legacyKind: 'character',
    legacyId: targetId,
    isPrimary: true,
    createdAt: ts,
  }).run()
  db.insert(schema.assetLegacyLinks).values({
    assetIdentityId: 1001,
    legacyKind: 'character',
    legacyId: sourceId,
    isPrimary: false,
    createdAt: ts,
  }).run()

  const response = await charactersRoute.request(`/${sourceId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '林雨最终版', voice_style: 'nova' }),
  })
  assert.equal(response.status, 200)

  const [source] = db.select().from(schema.characters).where(eq(schema.characters.id, sourceId)).all()
  const [target] = db.select().from(schema.characters).where(eq(schema.characters.id, targetId)).all()
  assert.equal(source.name, '林雨旧版')
  assert.equal(source.voiceStyle, 'nova')
  assert.equal(target.name, '林雨最终版')
  assert.equal(target.voiceStyle, 'nova')

  const [identity] = db.select().from(schema.assetIdentities).where(eq(schema.assetIdentities.id, 1001)).all()
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.equal(identity.referenceName, '林雨最终版')
  assert.deepEqual(metadata.aliases, ['林雨定版'])
  assert.equal(metadata.alias_candidates[0].status, 'accepted')

  const links = db.select().from(schema.assetLegacyLinks)
    .where(eq(schema.assetLegacyLinks.assetIdentityId, 1001)).all()
  assert.equal(links.filter(item => item.isPrimary).length, 1)
  assert.equal(links.find(item => item.isPrimary)?.legacyId, targetId)
})

test('character image history selection switches asset_versions current and projects primary legacy current fields', () => {
  const { dramaId, ts } = seedDrama()
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '顾川',
    imagePrompt: '顾川用户定妆提示',
    imageUrl: 'static/images/gu-v1.png',
    localPath: 'static/images/gu-v1.png',
    selectedImageGenId: 1001,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const firstGenId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    characterId,
    prompt: '顾川旧版本',
    localPath: 'static/images/gu-v1.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run().lastInsertRowid)
  db.update(schema.characters)
    .set({ selectedImageGenId: firstGenId, updatedAt: ts })
    .where(eq(schema.characters.id, characterId))
    .run()
  const secondGenId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    characterId,
    prompt: '生产动作：角色图生成（character_image）\n【本环节 Skill 规则】\n## Skill: character_image',
    localPath: 'static/images/gu-v2.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run().lastInsertRowid)

  const result = applyImageGenerationToTarget(secondGenId)
  assert.equal(result.target, 'character')
  assert.equal(result.target_id, characterId)

  const identity = characterIdentity(dramaId, '顾川')
  const versions = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identity.id)).all()
  assert.equal(versions.filter(item => item.isCurrent).length, 1)
  const version = versions.find(item => item.isCurrent)!
  assert.equal(version.imageGenerationId, secondGenId)
  assert.equal(version.localPath, 'static/images/gu-v2.png')
  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.selectedImageGenId, secondGenId)
  assert.equal(character.imageUrl, 'static/images/gu-v2.png')
  assert.equal(character.localPath, 'static/images/gu-v2.png')
  assert.equal(character.imagePrompt, '顾川用户定妆提示')
  assert.equal(version.prompt, '顾川用户定妆提示')
})

test('character voice helpers write identity metadata and legacy voice projection', () => {
  const { dramaId, ts } = seedDrama()
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '陈默',
    voiceStyle: 'alloy',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  setCanonicalCharacterVoice({
    characterId,
    voiceStyle: 'nova',
    voiceProvider: 'minimax',
    voiceSampleUrl: null,
  })
  setCanonicalCharacterVoiceSample({
    characterId,
    voiceSampleUrl: 'static/audio/chenmo.mp3',
  })

  const identity = characterIdentity(dramaId, '陈默')
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.equal(metadata.voice_style, 'nova')
  assert.equal(metadata.voice_provider, 'minimax')
  assert.equal(metadata.voice_sample_url, 'static/audio/chenmo.mp3')
  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.voiceStyle, 'nova')
  assert.equal(character.voiceProvider, 'minimax')
  assert.equal(character.voiceSampleUrl, 'static/audio/chenmo.mp3')
})

test('unlinking a character from an episode only removes episode membership', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '跨集角色',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()

  const response = await charactersRoute.request(`/${characterId}/episodes/${episodeId}`, { method: 'DELETE' })
  assert.equal(response.status, 200)

  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.deletedAt, null)
  assert.equal(db.select().from(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, episodeId)).all().length, 0)
  const identity = characterIdentity(dramaId, '跨集角色')
  assert.equal(db.select().from(schema.assetOccurrences).where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all().length, 0)
})

test('archived character keeps its name reserved and projects deletedAt without physical delete', async () => {
  const { dramaId } = seedDrama()
  const createResponse = await charactersRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, name: '沈青' }),
  })
  assert.equal(createResponse.status, 201)
  const created = (await createResponse.json() as any).data

  const deleteResponse = await charactersRoute.request(`/${created.id}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 200)

  const [character] = db.select().from(schema.characters).where(eq(schema.characters.id, created.id)).all()
  assert.ok(character.deletedAt)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.status, 'archived')
  assert.ok(identity.deletedAt)

  const recreateResponse = await charactersRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, name: '沈青' }),
  })
  assert.equal(recreateResponse.status, 400)
})

test('legacy projection failure rolls back canonical character creation', async () => {
  const { dramaId } = seedDrama()
  db.run(sql.raw('ALTER TABLE characters RENAME TO characters_broken'))
  try {
    const response = await charactersRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drama_id: dramaId, name: '坏投影角色' }),
    })
    assert.equal(response.status, 400)
    assert.equal(db.select().from(schema.assetIdentities).all().length, 0)
  } finally {
    db.run(sql.raw('ALTER TABLE characters_broken RENAME TO characters'))
  }
})

test('drama character batch save rolls back earlier canonical writes when a later character fails', async () => {
  const { dramaId } = seedDrama()
  const firstResponse = await dramasRoute.request(`/${dramaId}/characters`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      characters: [
        { name: '批量新增A', role: '医生' },
        { name: '' },
      ],
    }),
  })

  assert.equal(firstResponse.status, 400)
  assert.equal(
    db.select().from(schema.characters)
      .where(eq(schema.characters.dramaId, dramaId)).all().length,
    0,
  )
  assert.equal(db.select().from(schema.assetIdentities).all().length, 0)
})
