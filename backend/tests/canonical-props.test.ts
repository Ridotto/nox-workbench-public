import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq, sql } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-canonical-props-'))
process.env.DB_PATH = path.join(tempDir, 'canonical-props.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const propsRoute = (await import('../src/routes/props.js')).default
const {
  applyImageGenerationToTarget,
} = await import('../src/services/generation-history.js')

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
  db.delete(schema.episodeProps).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.assets).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedDrama() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Canonical props 测试',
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

function propIdentity(dramaId: number, name: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .find(item => item.kind === 'prop' && item.referenceName === name)
  assert.ok(identity, `missing prop identity ${name}`)
  return identity!
}

function currentVersion(identityId: number) {
  return db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identityId)).all()
    .find(item => item.isCurrent && !item.deletedAt)
}

test('prop create writes canonical asset library and legacy projection in one response shape', async () => {
  const { dramaId, episodeId } = seedDrama()

  const response = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      episode_id: episodeId,
      name: '怀表',
      type: '关键道具',
      description: '父亲留下的旧怀表',
      prompt: '金属怀表特写',
      image_url: 'static/images/watch-v1.png',
      local_path: 'static/images/watch-v1.png',
      is_global: false,
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as any
  assert.equal(body.data.name, '怀表')
  assert.equal(body.data.image_url, 'static/images/watch-v1.png')

  const identity = propIdentity(dramaId, '怀表')
  assert.equal(identity.kind, 'prop')
  assert.equal(identity.scope, 'episode')
  assert.equal(JSON.parse(identity.metadataJson || '{}').type, '关键道具')
  const version = currentVersion(identity.id)
  assert.equal(version?.localPath, 'static/images/watch-v1.png')
  const [link] = db.select().from(schema.assetLegacyLinks)
    .where(eq(schema.assetLegacyLinks.assetIdentityId, identity.id)).all()
  assert.equal(link.legacyKind, 'prop')
  assert.equal(link.legacyId, body.data.id)
  assert.equal(link.isPrimary, true)
  const [episodeLink] = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, episodeId)).all()
  assert.equal(episodeLink.propId, body.data.id)
  const [occurrence] = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrence.episodeId, episodeId)
  assert.equal(occurrence.storyboardId, null)
})

test('custom prop draft creation avoids placeholder name collisions and draft aliases', async () => {
  const { dramaId, episodeId } = seedDrama()

  const firstResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, is_custom: true, auto_name: true }),
  })
  assert.equal(firstResponse.status, 201)
  const first = (await firstResponse.json() as any).data
  assert.equal(first.name, '未命名道具-第1集-001')

  const secondResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, name: '自定义道具', is_custom: true }),
  })
  assert.equal(secondResponse.status, 201)
  const second = (await secondResponse.json() as any).data
  assert.equal(second.name, '未命名道具-第1集-002')

  const renameResponse = await propsRoute.request(`/${first.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'QA自定义道具' }),
  })
  assert.equal(renameResponse.status, 200)
  const identity = propIdentity(dramaId, 'QA自定义道具')
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.ok(!(metadata.aliases || []).includes('未命名道具-第1集-001'))
})

test('prop update writes asset identity first and projects legacy prop fields', async () => {
  const { dramaId, episodeId } = seedDrama()
  const createResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, name: '药瓶', type: '医疗道具' }),
  })
  assert.equal(createResponse.status, 201)
  const created = (await createResponse.json() as any).data

  const updateResponse = await propsRoute.request(`/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '蓝色药瓶',
      type: '线索道具',
      description: '蓝色玻璃小瓶',
      prompt: '蓝色玻璃药瓶',
      is_global: true,
    }),
  })
  assert.equal(updateResponse.status, 200)

  const identity = propIdentity(dramaId, '蓝色药瓶')
  assert.equal(identity.scope, 'global')
  assert.equal(identity.description, '蓝色玻璃小瓶')
  assert.equal(JSON.parse(identity.metadataJson || '{}').type, '线索道具')
  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, created.id)).all()
  assert.equal(prop.name, '蓝色药瓶')
  assert.equal(prop.type, '线索道具')
  assert.equal(prop.prompt, '蓝色玻璃药瓶')
  assert.equal(prop.isGlobal, true)
})

test('prop promotion to global keeps existing episode membership and occurrence', async () => {
  const { dramaId, episodeId } = seedDrama()
  const createResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, episode_id: episodeId, name: '银钥匙' }),
  })
  assert.equal(createResponse.status, 201)
  const created = (await createResponse.json() as any).data

  const promoteResponse = await propsRoute.request(`/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_global: true }),
  })
  assert.equal(promoteResponse.status, 200)

  const identity = propIdentity(dramaId, '银钥匙')
  assert.equal(identity.scope, 'global')
  const [episodeLink] = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, episodeId)).all()
  assert.equal(episodeLink.propId, created.id)
  const occurrences = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrences.filter(item => item.episodeId === episodeId && !item.storyboardId && !item.deletedAt).length, 1)
})

test('same-drama cross-kind duplicate names are rejected before legacy projection', async () => {
  const { dramaId, ts } = seedDrama()
  db.insert(schema.characters).values({
    dramaId,
    name: '铜镜',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const response = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, name: '铜镜' }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /已被角色占用/)
  assert.equal(db.select().from(schema.props).all().length, 0)
  assert.equal(db.select().from(schema.assetIdentities).all().length, 0)
})

test('archived prop keeps its name reserved and projects deletedAt without physical delete', async () => {
  const { dramaId } = seedDrama()
  const createResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, name: '玉佩' }),
  })
  assert.equal(createResponse.status, 201)
  const created = (await createResponse.json() as any).data

  const deleteResponse = await propsRoute.request(`/${created.id}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 200)

  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, created.id)).all()
  assert.ok(prop.deletedAt)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  assert.equal(identity.status, 'archived')
  assert.ok(identity.deletedAt)
  assert.equal(db.select().from(schema.props).all().length, 1)

  const recreateResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, name: '玉佩' }),
  })
  assert.equal(recreateResponse.status, 400)
  const body = await recreateResponse.json() as any
  assert.match(body.message, /已被道具占用/)
})

test('episode prop binding writes canonical occurrence and legacy episode_props', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const otherEpisodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const createResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId, name: '手电筒', is_global: true }),
  })
  assert.equal(createResponse.status, 201)
  const prop = (await createResponse.json() as any).data

  const response = await propsRoute.request(`/episodes/${otherEpisodeId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prop_ids: [prop.id] }),
  })
  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.deepEqual(body.data.map((item: any) => item.id), [prop.id])

  const identity = propIdentity(dramaId, '手电筒')
  const episodeLinks = db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, otherEpisodeId)).all()
  assert.deepEqual(episodeLinks.map(item => item.propId), [prop.id])
  const occurrences = db.select().from(schema.assetOccurrences)
    .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
  assert.equal(occurrences.some(item => item.episodeId === otherEpisodeId && !item.storyboardId), true)
  assert.equal(occurrences.some(item => item.episodeId === episodeId && !item.storyboardId), false)
})

test('prop image history selection switches asset_versions current and projects legacy current fields', () => {
  const { dramaId, ts } = seedDrama()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '怀表',
    prompt: '怀表用户提示',
    imageUrl: 'static/images/watch-v1.png',
    localPath: 'static/images/watch-v1.png',
    selectedImageGenId: 1001,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propId = Number(propRes.lastInsertRowid)
  const firstGenId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    propId,
    prompt: '怀表旧版本',
    localPath: 'static/images/watch-v1.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run().lastInsertRowid)
  db.update(schema.props)
    .set({ selectedImageGenId: firstGenId, updatedAt: ts })
    .where(eq(schema.props.id, propId))
    .run()
  const secondGenId = Number(db.insert(schema.imageGenerations).values({
    dramaId,
    propId,
    prompt: '生产动作：道具图生成（prop_image）\n【本环节 Skill 规则】\n## Skill: prop_image',
    localPath: 'static/images/watch-v2.png',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run().lastInsertRowid)

  const result = applyImageGenerationToTarget(secondGenId)
  assert.equal(result.target, 'prop')
  assert.equal(result.target_id, propId)

  const identity = propIdentity(dramaId, '怀表')
  const versions = db.select().from(schema.assetVersions)
    .where(eq(schema.assetVersions.assetIdentityId, identity.id)).all()
  assert.equal(versions.filter(item => item.isCurrent).length, 1)
  const version = versions.find(item => item.isCurrent)!
  assert.equal(version.imageGenerationId, secondGenId)
  assert.equal(version.localPath, 'static/images/watch-v2.png')
  const [prop] = db.select().from(schema.props).where(eq(schema.props.id, propId)).all()
  assert.equal(prop.selectedImageGenId, secondGenId)
  assert.equal(prop.imageUrl, 'static/images/watch-v2.png')
  assert.equal(prop.localPath, 'static/images/watch-v2.png')
  assert.equal(prop.prompt, '怀表用户提示')
  assert.equal(version.prompt, '怀表用户提示')
})

test('legacy projection failure rolls back canonical prop creation', async () => {
  const { dramaId } = seedDrama()
  db.run(sql.raw('ALTER TABLE props RENAME TO props_broken'))
  try {
    const response = await propsRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drama_id: dramaId, name: '坏投影道具' }),
    })
    assert.equal(response.status, 400)
    assert.equal(db.select().from(schema.assetIdentities).all().length, 0)
  } finally {
    db.run(sql.raw('ALTER TABLE props_broken RENAME TO props'))
  }
})
