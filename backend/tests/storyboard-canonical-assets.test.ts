import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, isNull } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-storyboard-canonical-assets-'))
process.env.DB_PATH = path.join(tempDir, 'storyboard-canonical-assets.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const storyboardsRoute = (await import('../src/routes/storyboards.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.dramas).run()
})

function seedAssetFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: '分镜资产同步测试',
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
  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧仓库',
    time: '夜',
    prompt: '旧仓库夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '阿青',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const propId = Number(db.insert(schema.props).values({
    dramaId,
    name: '银钥匙',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()
  return { dramaId, episodeId, sceneId, characterId, propId }
}

function activeOccurrenceRoles(storyboardId: number) {
  return db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.storyboardId, storyboardId)).all()
    .map(item => item.roleInScene)
    .sort()
}

test('storyboard create writes scene character and prop occurrences together', async () => {
  const fixture = seedAssetFixture()

  const response = await storyboardsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: fixture.episodeId,
      storyboard_number: 1,
      title: '入场',
      scene_id: fixture.sceneId,
      character_ids: [fixture.characterId],
      prop_ids: [fixture.propId],
      duration: 8,
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as any
  const storyboardId = Number(body.data.id)
  assert.deepEqual(activeOccurrenceRoles(storyboardId), ['character', 'prop', 'scene'])
  assert.deepEqual(
    db.select().from(schema.storyboardCharacters)
      .where(eq(schema.storyboardCharacters.storyboardId, storyboardId)).all()
      .map(item => item.characterId),
    [fixture.characterId],
  )
  assert.deepEqual(
    db.select().from(schema.storyboardProps)
      .where(eq(schema.storyboardProps.storyboardId, storyboardId)).all()
      .map(item => item.propId),
    [fixture.propId],
  )
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.sceneId, fixture.sceneId)
})

test('storyboard update clears only changed asset kinds', async () => {
  const fixture = seedAssetFixture()
  const createResponse = await storyboardsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: fixture.episodeId,
      storyboard_number: 1,
      title: '入场',
      scene_id: fixture.sceneId,
      character_ids: [fixture.characterId],
      prop_ids: [fixture.propId],
      duration: 8,
    }),
  })
  assert.equal(createResponse.status, 201)
  const storyboardId = Number(((await createResponse.json()) as any).data.id)

  const updateResponse = await storyboardsRoute.request(`/${storyboardId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prop_ids: [] }),
  })

  assert.equal(updateResponse.status, 200)
  assert.deepEqual(activeOccurrenceRoles(storyboardId), ['character', 'scene'])
  assert.equal(
    db.select().from(schema.storyboardProps)
      .where(eq(schema.storyboardProps.storyboardId, storyboardId)).all().length,
    0,
  )
  assert.equal(
    db.select().from(schema.storyboardCharacters)
      .where(eq(schema.storyboardCharacters.storyboardId, storyboardId)).all().length,
    1,
  )
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId)).all()
  assert.equal(storyboard.sceneId, fixture.sceneId)
})

test('storyboard binding confirms episode occurrence without deleting it on unbind', async () => {
  const fixture = seedAssetFixture()
  db.delete(schema.assetOccurrences).run()

  const createResponse = await storyboardsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: fixture.episodeId,
      storyboard_number: 1,
      title: '入场',
      scene_id: fixture.sceneId,
      character_ids: [fixture.characterId],
      prop_ids: [fixture.propId],
      duration: 8,
    }),
  })

  assert.equal(createResponse.status, 201)
  const storyboardId = Number(((await createResponse.json()) as any).data.id)
  assert.deepEqual(activeOccurrenceRoles(storyboardId), ['character', 'prop', 'scene'])
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(isNull(schema.assetOccurrences.storyboardId)).all().length,
    3,
  )

  const updateResponse = await storyboardsRoute.request(`/${storyboardId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scene_id: null, character_ids: [], prop_ids: [] }),
  })

  assert.equal(updateResponse.status, 200)
  assert.deepEqual(activeOccurrenceRoles(storyboardId), [])
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(isNull(schema.assetOccurrences.storyboardId)).all().length,
    3,
  )
})
