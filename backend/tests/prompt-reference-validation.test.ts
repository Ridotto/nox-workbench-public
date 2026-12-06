import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-prompt-reference-validation-'))
process.env.DB_PATH = path.join(tempDir, 'prompt-reference-validation.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const {
  extractReferenceTags,
  validateReferences,
} = await import('../src/services/prompt-reference-validation.js')
const {
  prefixBareReferenceNames,
  replaceReferenceTagsWithNames,
  stripLeadingReferenceBlock,
} = await import('../src/services/prompt-reference-parser.js')
const promptReferencesRoute = (await import('../src/routes/promptReferences.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.promptReferences).run()
  db.delete(schema.assets).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.segmentStoryboards).run()
  db.delete(schema.segments).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedValidationFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Prompt Reference Validation',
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

  const otherEpisodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧走廊',
    time: '夜',
    prompt: '冷色顶灯，地面潮湿',
    imageUrl: 'static/images/hallway.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const charId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    imageUrl: 'static/images/linyu.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const firstPropId = Number(db.insert(schema.props).values({
    dramaId,
    name: '旧钥匙',
    imageUrl: 'static/images/key.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const secondPropId = Number(db.insert(schema.props).values({
    dramaId,
    name: '门卡',
    imageUrl: 'static/images/card.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const englishPropId = Number(db.insert(schema.props).values({
    dramaId,
    name: 'RED KEY',
    imageUrl: 'static/images/red-key.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const versionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'v1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: versionId,
    storyboardNumber: 1,
    sceneId,
    title: '门前停步',
    composedImage: 'static/images/storyboard-1.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const secondStoryboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: versionId,
    storyboardNumber: 2,
    sceneId,
    title: '门前掏卡',
    composedImage: 'static/images/storyboard-2.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.storyboardCharacters).values({
    storyboardId,
    characterId: charId,
  }).run()

  db.insert(schema.storyboardProps).values([
    { storyboardId, propId: firstPropId },
    { storyboardId, propId: englishPropId },
    { storyboardId: secondStoryboardId, propId: secondPropId },
  ]).run()

  const segmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: versionId,
    segmentNumber: 1,
    title: '走廊逼近',
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.segmentStoryboards).values([
    { segmentId, storyboardId, position: 1, createdAt: ts },
    { segmentId, storyboardId: secondStoryboardId, position: 2, createdAt: ts },
  ]).run()

  const customRepairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: versionId,
    title: '门把手补拍',
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.assets).values([
    {
      dramaId,
      name: '通用徽记',
      category: 'custom_reference',
      type: 'image',
      localPath: 'static/images/global-emblem.jpg',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      dramaId,
      episodeId,
      name: '当前集袖口',
      category: 'custom_reference',
      type: 'image',
      localPath: 'static/images/current-sleeve.jpg',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      dramaId,
      episodeId: otherEpisodeId,
      name: '别集袖口',
      category: 'custom_reference',
      type: 'image',
      localPath: 'static/images/other-sleeve.jpg',
      createdAt: ts,
      updatedAt: ts,
    },
  ]).run()

  db.insert(schema.promptReferences).values([
    {
      dramaId,
      episodeId,
      storyboardId,
      name: '镜头构图参考',
      type: 'image',
      localPath: 'static/images/storyboard-frame.jpg',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      dramaId,
      episodeId,
      segmentId,
      name: '片段推镜参考',
      type: 'image',
      localPath: 'static/images/segment-push.jpg',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      dramaId,
      episodeId,
      customRepairShotId,
      name: '补拍手势参考',
      type: 'image',
      localPath: 'static/images/repair-hand.jpg',
      createdAt: ts,
      updatedAt: ts,
    },
  ]).run()

  return {
    dramaId,
    segmentId,
    customRepairShotId,
    storyboardId,
  }
}

test('extractReferenceTags keeps first occurrence order and removes duplicates', () => {
  assert.deepEqual(
    extractReferenceTags('@林雨 看向 @旧仓库，@林雨 再次出现'),
    ['林雨', '旧仓库'],
  )
})

test('stripLeadingReferenceBlock keeps time-window prompt body without blank separator', () => {
  const prompt = [
    '参考：',
    '@MAYA: 对应正文“MAYA”',
    '@LEO: 对应正文“LEO”',
    '0-3秒：MAYA 扶住 LEO 跨上窗台。',
  ].join('\n')

  assert.equal(stripLeadingReferenceBlock(prompt), '0-3秒：MAYA 扶住 LEO 跨上窗台。')
})

test('replaceReferenceTagsWithNames only strips complete @reference tags', () => {
  assert.equal(
    replaceReferenceTagsWithNames('画面：@MAYA 看向 @MAYA2。', ['MAYA']),
    '画面：MAYA 看向 @MAYA2。',
  )
  assert.equal(
    replaceReferenceTagsWithNames('画面：@MAYA蹲在房间中央，@RED KEY微微发红，@SMALL ROOM中景。', ['MAYA', 'RED KEY', 'SMALL ROOM']),
    '画面：@MAYA蹲在房间中央，@RED KEY微微发红，@SMALL ROOM中景。',
  )
  assert.equal(
    replaceReferenceTagsWithNames('画面：@MAYA 蹲在房间中央，@RED KEY 微微发红，@SMALL ROOM 中景。', ['MAYA', 'RED KEY', 'SMALL ROOM']),
    '画面：MAYA 蹲在房间中央，RED KEY 微微发红，SMALL ROOM 中景。',
  )
})

test('validation repairs @references followed directly by Chinese action text', () => {
  const { storyboardId } = seedValidationFixture()

  const resolved = validateReferences(
    '@林雨蹲在 @旧走廊中，@RED KEY微微发红，@旧钥匙被握紧。',
    { type: 'storyboard', storyboardId },
  )

  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.ambiguous, [])
  assert.equal(
    resolved.normalizedPrompt,
    '@林雨 蹲在 @旧走廊（夜） 中，@RED KEY 微微发红，@旧钥匙 被握紧。',
  )
  assert.deepEqual(
    resolved.matchedAssets.map(asset => asset.refName),
    ['林雨', '旧走廊（夜）', 'RED KEY', '旧钥匙'],
  )
})

test('prefixBareReferenceNames repairs LLM @references glued to Chinese action text', () => {
  const repaired = prefixBareReferenceNames(
    '@林雨蹲在 @旧走廊中，@RED KEY微微发红，@MAYA2仍是未知标签。',
    ['林雨', '旧走廊', 'RED KEY', 'MAYA'],
  )

  assert.equal(repaired, '@林雨 蹲在 @旧走廊 中，@RED KEY 微微发红，@MAYA2仍是未知标签。')
})

test('validation accepts @references with explicit separators before action text', () => {
  const { storyboardId } = seedValidationFixture()

  const resolved = validateReferences(
    '@林雨 蹲在 @旧走廊（夜），@RED KEY 微微发红，@旧钥匙 被握紧。',
    { type: 'storyboard', storyboardId },
  )

  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.ambiguous, [])
  assert.deepEqual(
    resolved.matchedAssets.map(asset => asset.refName),
    ['林雨', '旧走廊（夜）', 'RED KEY', '旧钥匙'],
  )
})

test('validation accepts @references followed by storyboard table separators', () => {
  const { storyboardId } = seedValidationFixture()

  const resolved = validateReferences(
    '镜头 #01｜资产：@林雨、@RED KEY｜剧情事实：林雨拿起 RED KEY。',
    { type: 'storyboard', storyboardId },
  )

  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.ambiguous, [])
  assert.deepEqual(
    resolved.matchedAssets.map(asset => asset.refName),
    ['林雨', 'RED KEY'],
  )
})

test('validation still does not split longer ascii @tags into shorter references', () => {
  const { storyboardId } = seedValidationFixture()

  const resolved = validateReferences(
    '@林雨2 看向 @RED KEYCARD。',
    { type: 'storyboard', storyboardId },
  )

  assert.deepEqual(resolved.matchedAssets.map(asset => asset.refName), [])
  assert.deepEqual(resolved.unknown, ['林雨2', 'RED'])
})

test('segment validation uses linked storyboard assets plus segment-scoped prompt references', () => {
  const { segmentId } = seedValidationFixture()

  const resolved = validateReferences(
    '@林雨 穿过 @旧走廊，掏出 @门卡，按照 @镜头构图参考 的构图节奏接上 @片段推镜参考',
    { type: 'segment', segmentId },
  )

  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.ambiguous, [])
  assert.deepEqual(
    resolved.matchedAssets.map((asset) => asset.refName),
    ['林雨', '旧走廊（夜）', '门卡', '镜头构图参考', '片段推镜参考'],
  )
  assert.deepEqual(resolved.referenceImageUrls, [
    'static/images/linyu.jpg',
    'static/images/hallway.jpg',
    'static/images/card.jpg',
    'static/images/storyboard-frame.jpg',
    'static/images/segment-push.jpg',
  ])
  assert.equal(resolved.referenceMode, 'multiple')
})

test('segment validation resolves @ references without case sensitivity', () => {
  const { segmentId } = seedValidationFixture()

  const resolved = validateReferences(
    '@red key 被 @林雨 交给守卫',
    { type: 'segment', segmentId },
  )

  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.ambiguous, [])
  assert.deepEqual(
    resolved.matchedAssets.map((asset) => asset.refName),
    ['RED KEY', '林雨'],
  )
})

test('custom repair validation stays inside project and current-shot scope', () => {
  const { customRepairShotId } = seedValidationFixture()

  const resolved = validateReferences(
    '@林雨 戴着 @通用徽记，捏住 @当前集袖口，按下门把时参考 @补拍手势参考，并误碰 @别集袖口 和 @片段推镜参考',
    { type: 'custom_shot_repair', customRepairShotId },
    {
      referenceImageUrls: [
        'static/images/current-sleeve.jpg',
        'static/images/other-sleeve.jpg',
      ],
      imageUrl: 'static/images/other-sleeve.jpg',
    },
  )

  assert.deepEqual(
    resolved.matchedAssets.map((asset) => asset.refName),
    ['林雨', '通用徽记', '当前集袖口', '补拍手势参考'],
  )
  assert.deepEqual(resolved.unknown, ['别集袖口', '片段推镜参考'])
  assert.deepEqual(resolved.ambiguous, [])
  assert.deepEqual(resolved.referenceImageUrls, ['static/images/current-sleeve.jpg'])
  assert.equal(resolved.imageUrl, 'static/images/current-sleeve.jpg')
  assert.equal(resolved.referenceMode, 'single')
})

test('prompt references validate route exposes backend reference authority', async () => {
  const { dramaId, storyboardId } = seedValidationFixture()

  const response = await promptReferencesRoute.request('/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      target_type: 'storyboard',
      storyboard_id: storyboardId,
      prompt: '@林雨 在 @旧走廊 参考 @镜头构图参考',
    }),
  })

  assert.equal(response.status, 200)
  const body = await response.json() as any
  assert.deepEqual(body.data.unknown, [])
  assert.deepEqual(body.data.ambiguous, [])
  assert.deepEqual(body.data.matched, ['林雨', '旧走廊（夜）', '镜头构图参考'])
  assert.deepEqual(body.data.reference_image_urls, [
    'static/images/linyu.jpg',
    'static/images/hallway.jpg',
    'static/images/storyboard-frame.jpg',
  ])
  const cardsByName = new Map(body.data.cards.map((card: any) => [card.ref_name, card]))
  assert.equal(cardsByName.get('林雨')?.status, 'ready')
  assert.equal(cardsByName.get('旧钥匙')?.status, 'unreferenced')
  assert.equal(cardsByName.get('镜头构图参考')?.status, 'ready')
})

test('prompt references validate route rejects outdated segment before parsing references', async () => {
  const { dramaId, segmentId } = seedValidationFixture()
  db.update(schema.segments)
    .set({ status: 'outdated', deletedAt: now(), updatedAt: now() })
    .where(eq(schema.segments.id, segmentId))
    .run()

  const response = await promptReferencesRoute.request('/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      target_type: 'segment',
      segment_id: segmentId,
      prompt: '@林雨 @门卡',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /Segment not found/)
})
