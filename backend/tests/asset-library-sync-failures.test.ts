import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, sql } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-asset-sync-failures-'))
process.env.DB_PATH = path.join(tempDir, 'asset-sync-failures.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const charactersRoute = (await import('../src/routes/characters.js')).default
const {
  applyImageGenerationToTarget,
} = await import('../src/services/generation-history.js')
const {
  refreshAssetLibraryOccurrencesAfterLegacyWrite,
} = await import('../src/services/asset-library-sync.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.assets).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedDrama() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '资产同步失败测试项目',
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
  return { dramaId, episodeId: Number(episodeRes.lastInsertRowid), ts }
}

function withBrokenAssetOccurrencesTable<T>(fn: () => T) {
  db.run(sql.raw('ALTER TABLE asset_occurrences RENAME TO asset_occurrences_broken'))
  try {
    return fn()
  } finally {
    db.run(sql.raw('ALTER TABLE asset_occurrences_broken RENAME TO asset_occurrences'))
  }
}

async function withBrokenAssetOccurrencesTableAsync<T>(fn: () => Promise<T>) {
  db.run(sql.raw('ALTER TABLE asset_occurrences RENAME TO asset_occurrences_broken'))
  try {
    return await fn()
  } finally {
    db.run(sql.raw('ALTER TABLE asset_occurrences_broken RENAME TO asset_occurrences'))
  }
}

test('critical character edits roll back when asset library sync fails', async () => {
  const { dramaId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    description: '初始描述',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  const response = withBrokenAssetOccurrencesTableAsync(() => charactersRoute.request(`/${characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '林雨-改名',
      description: '修改后的描述',
    }),
  }))

  const resolved = await response
  assert.equal(resolved.status, 400)

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.name, '林雨')
  assert.equal(character.description, '初始描述')
})

test('image apply keeps completed history but leaves current asset unchanged when asset library sync fails', () => {
  const { dramaId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '手术室医生',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const imageRes = db.insert(schema.imageGenerations).values({
    dramaId,
    characterId,
    prompt: '新角色定版图',
    localPath: 'static/images/doctor-final.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run()
  const generationId = Number(imageRes.lastInsertRowid)

  assert.throws(
    () => withBrokenAssetOccurrencesTable(() => applyImageGenerationToTarget(generationId)),
    /history retained but current target unchanged/,
  )

  const [character] = db.select().from(schema.characters)
    .where(eq(schema.characters.id, characterId)).all()
  assert.equal(character.imageUrl, null)
  assert.equal(character.selectedImageGenId, null)

  const [generation] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, generationId)).all()
  assert.equal(generation.status, 'completed')
  assert.equal(generation.localPath, 'static/images/doctor-final.png')
})

test('best-effort occurrence refresh marks drama stale when refresh fails', async () => {
  const { dramaId, ts } = seedDrama()
  db.insert(schema.characters).values({
    dramaId,
    name: '待处理角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const initialSync = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(initialSync.status, 200)

  const result = await withBrokenAssetOccurrencesTableAsync(async () => refreshAssetLibraryOccurrencesAfterLegacyWrite({ dramaId })) as any
  assert.equal(result.skipped, true)
  assert.equal(result.stale_marked, true)

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  const metadata = JSON.parse(drama.metadata || '{}')
  assert.equal(metadata.asset_library_stale?.stale, true)
  assert.equal(metadata.asset_library_stale?.reason, 'legacy_occurrence_refresh_failed')
})

test('/assets/library-sync clears an existing asset_library_stale marker after a successful resync', async () => {
  const { dramaId, ts } = seedDrama()
  db.insert(schema.characters).values({
    dramaId,
    name: '已存在角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.dramas)
    .set({
      metadata: JSON.stringify({
        asset_library_stale: {
          stale: true,
          reason: 'manual_library_sync_failed',
          last_error: 'broken before retry',
          updated_at: ts,
        },
      }),
      updatedAt: ts,
    })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  const metadata = JSON.parse(drama.metadata || '{}')
  assert.equal(Boolean(metadata.asset_library_stale), false)
})
