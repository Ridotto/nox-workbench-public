import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-reference-names-'))
process.env.DB_PATH = path.join(tempDir, 'reference-names.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsRoute = (await import('../src/routes/assets.js')).default
const assetGovernanceRoute = (await import('../src/routes/assetGovernance.js')).default
const charactersRoute = (await import('../src/routes/characters.js')).default
const scenesRoute = (await import('../src/routes/scenes.js')).default
const propsRoute = (await import('../src/routes/props.js')).default
const {
  linkCanonicalCharacterToEpisode,
  setCurrentCharacterVersionFromGeneration,
  setCanonicalStoryboardAssets,
  setCanonicalEpisodeProps,
  updateCanonicalCustomReferenceAsset,
} = await import('../src/services/canonical-asset-service.js')
const { invalidateCurrentVisualOutputsForDramaAssets } = await import('../src/services/asset-visual-invalidation.js')
const {
  assertUniqueReferenceName,
  listReferenceEntriesForDrama,
  buildStoryboardReferenceAssetsByPrompt,
  __getReferenceResolutionCacheStats_FOR_TESTS,
  __resetReferenceResolutionCache_FOR_TESTS,
  extractReferenceNamesFromPrompt,
  getSceneReferenceName,
  linkStoryboardVideoGlobalReferencesToEpisode,
  listReferenceEntriesForStoryboard,
  listReferenceEntriesForStoryboards,
} = await import('../src/services/asset-reference-names.js')
const { getSceneStorageLocation } = await import('../src/services/scene-reference.js')
const { validateReferences } = await import('../src/services/prompt-reference-validation.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  __resetReferenceResolutionCache_FOR_TESTS()
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedReferenceFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '引用名测试项目',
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
  const episodeId = Number(episodeRes.lastInsertRowid)

  const charRes = db.insert(schema.characters).values({
    dramaId,
    name: '哈桑',
    imageUrl: 'static/images/hasan.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const charId = Number(charRes.lastInsertRowid)

  const sceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '阿剌模忒堡',
    time: '日外',
    prompt: '冷冽石堡',
    imageUrl: 'static/images/castle.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sceneId = Number(sceneRes.lastInsertRowid)

  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '鹰',
    imageUrl: 'static/images/eagle.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propId = Number(propRes.lastInsertRowid)

  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '血迹袖口',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/images/sleeve.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    sceneId,
    storyboardNumber: 1,
    title: '首领现身',
    composedImage: 'static/images/storyboard-board.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)

  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId: charId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()

  return { dramaId, episodeId, storyboardId, ts, charId, sceneId, propId }
}

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceRoute.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

test('scene reference name combines location and time without mutating location', () => {
  assert.equal(
    getSceneReferenceName({ location: '阿剌模忒堡', time: '日外' }),
    '阿剌模忒堡（日外）',
  )
})

test('scene storage location strips matching time suffix even when time contains parentheses', () => {
  assert.equal(
    getSceneStorageLocation({
      location: "Spencer's Mansion / Office（Night (Later)）",
      time: 'Night (Later)',
    }),
    "Spencer's Mansion / Office",
  )
})

test('duplicate reference names across asset kinds are rejected', () => {
  const { dramaId } = seedReferenceFixture()
  assert.throws(() => {
    assertUniqueReferenceName({
      dramaId,
      refName: '哈桑',
      kind: 'prop',
    })
  }, /引用名「哈桑」已被角色占用/)
})

test('@ reference parsing uses longest registered match', () => {
  const parsed = extractReferenceNamesFromPrompt(
    '在 @哈桑 突然撞倒了 @哈桑国 的使者后离开',
    ['哈桑', '哈桑国'],
  )

  assert.deepEqual(parsed.matched, ['哈桑', '哈桑国'])
  assert.deepEqual(parsed.unknown, [])
})

test('@ reference parsing rejects Chinese text glued to a reference tag', () => {
  const parsed = extractReferenceNamesFromPrompt(
    '在@哈桑突然撞倒了@哈桑国的使者后离开',
    ['哈桑', '哈桑国'],
  )

  assert.deepEqual(parsed.matched, [])
  assert.deepEqual(parsed.unknown, ['哈桑突然撞倒了', '哈桑国的使者后离开'])
})

test('@ reference parsing accepts storyboard table separators after tags', () => {
  const parsed = extractReferenceNamesFromPrompt(
    '镜头 #01｜资产：@哈桑、@哈桑国｜剧情事实：交接证据',
    ['哈桑', '哈桑国'],
  )

  assert.deepEqual(parsed.matched, ['哈桑', '哈桑国'])
  assert.deepEqual(parsed.unknown, [])
})

test('@ reference parsing resolves generated short aliases from full asset names', () => {
  const parsed = extractReferenceNamesFromPrompt(
    '@下城区 和 @The Lower City 都指向同一个场景',
    ['下城区（The Lower City）贫民棚屋区/泥泞街区'],
  )

  assert.deepEqual(parsed.matched, ['下城区', 'The Lower City'])
  assert.deepEqual(parsed.matches.map(item => item.refName), [
    '下城区（The Lower City）贫民棚屋区/泥泞街区',
    '下城区（The Lower City）贫民棚屋区/泥泞街区',
  ])
  assert.deepEqual(parsed.unknown, [])
  assert.deepEqual(parsed.ambiguous, [])
})

test('@ reference parsing is case-insensitive but keeps typed token text', () => {
  const parsed = extractReferenceNamesFromPrompt(
    '@hannah 进入 @palace，随后 @Hannah 回头',
    ['HANNAH', 'PALACE'],
  )

  assert.deepEqual(parsed.matched, ['hannah', 'palace', 'Hannah'])
  assert.deepEqual(parsed.matches.map(item => item.refName), ['HANNAH', 'PALACE', 'HANNAH'])
  assert.deepEqual(parsed.unknown, [])
  assert.deepEqual(parsed.ambiguous, [])
})

test('storyboard prompt only resolves assets explicitly referenced with @', () => {
  const { storyboardId } = seedReferenceFixture()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '在 @阿剌模忒堡 里，@哈桑 接住了鹰',
  )

  assert.deepEqual(
    resolved.assets.map((asset) => asset.refName),
    ['哈桑', '阿剌模忒堡（日外）'],
  )
})

test('storyboard reference parsing reuses cache until the storyboard bindings change', () => {
  const { dramaId, episodeId, storyboardId, ts, charId, propId } = seedReferenceFixture()

  const first = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '在 @阿剌模忒堡 里，@哈桑 接住了 @鹰',
  )
  assert.deepEqual(first.assets.map((asset) => asset.refName), ['哈桑', '阿剌模忒堡（日外）', '鹰'])
  const afterFirst = __getReferenceResolutionCacheStats_FOR_TESTS()
  assert.equal(afterFirst.storyboardEntryBuilds, 1)
  assert.equal(afterFirst.promptReferenceBuilds, 1)

  const second = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '在 @阿剌模忒堡 里，@哈桑 接住了 @鹰',
  )
  assert.deepEqual(second.assets.map((asset) => asset.refName), ['哈桑', '阿剌模忒堡（日外）', '鹰'])
  assert.deepEqual(__getReferenceResolutionCacheStats_FOR_TESTS(), afterFirst)

  const newCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '尼扎姆',
    imageUrl: 'static/images/nizam.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const newCharId = Number(newCharRes.lastInsertRowid)
  setCanonicalStoryboardAssets({
    storyboardId,
    sceneId: null,
    characterIds: [charId, newCharId],
    propIds: [propId],
    source: 'cache_test_binding_update',
  })

  const afterBindingChange = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@尼扎姆 和 @哈桑 同框',
  )
  assert.deepEqual(afterBindingChange.assets.map((asset) => asset.refName), ['哈桑', '尼扎姆'])
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().storyboardEntryBuilds, 2)

  linkCanonicalCharacterToEpisode({
    episodeId,
    characterId: newCharId,
    source: 'cache_test_episode_link',
  })
  buildStoryboardReferenceAssetsByPrompt(storyboardId, '@尼扎姆 回头')
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().storyboardEntryBuilds, 3)
})

test('batch storyboard reference entries match single lookup and warm the cache', () => {
  const { episodeId, storyboardId, sceneId, ts } = seedReferenceFixture()
  const secondStoryboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    sceneId,
    storyboardNumber: 2,
    title: '第二镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const batch = listReferenceEntriesForStoryboards([storyboardId, secondStoryboardId])
  const firstBatchNames = batch.get(storyboardId)?.map(entry => entry.refName) || []
  const secondBatchNames = batch.get(secondStoryboardId)?.map(entry => entry.refName) || []

  assert.deepEqual(firstBatchNames, listReferenceEntriesForStoryboard(storyboardId).map(entry => entry.refName))
  assert.deepEqual(secondBatchNames, listReferenceEntriesForStoryboard(secondStoryboardId).map(entry => entry.refName))
  const afterBatch = __getReferenceResolutionCacheStats_FOR_TESTS()
  listReferenceEntriesForStoryboard(storyboardId)
  listReferenceEntriesForStoryboard(secondStoryboardId)
  assert.deepEqual(__getReferenceResolutionCacheStats_FOR_TESTS(), afterBatch)
})

test('episode asset changes do not invalidate unrelated storyboard reference caches', () => {
  const { dramaId, episodeId, storyboardId, ts, charId, propId } = seedReferenceFixture()
  const secondEpisodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondEpisodeId = Number(secondEpisodeRes.lastInsertRowid)
  const secondStoryboardRes = db.insert(schema.storyboards).values({
    episodeId: secondEpisodeId,
    sceneId: null,
    storyboardNumber: 1,
    title: '第二集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondStoryboardId = Number(secondStoryboardRes.lastInsertRowid)

  buildStoryboardReferenceAssetsByPrompt(storyboardId, '@哈桑 登场')
  buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@哈桑 登场')
  const afterWarmup = __getReferenceResolutionCacheStats_FOR_TESTS()
  assert.equal(afterWarmup.storyboardEntryBuilds, 2)

  const scopedCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '只在第一集新增',
    imageUrl: 'static/images/episode-only.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const scopedCharId = Number(scopedCharRes.lastInsertRowid)
  setCanonicalStoryboardAssets({
    storyboardId,
    sceneId: null,
    characterIds: [charId, scopedCharId],
    propIds: [propId],
    source: 'cache_test_scoped_update',
  })

  buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@哈桑 登场')
  assert.deepEqual(__getReferenceResolutionCacheStats_FOR_TESTS(), afterWarmup)

  const firstEpisodeResolved = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@只在第一集新增 登场')
  assert.deepEqual(firstEpisodeResolved.assets.map((asset) => asset.refName), ['只在第一集新增'])
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().storyboardEntryBuilds, 3)

  listReferenceEntriesForDrama(dramaId)
  const afterDramaList = __getReferenceResolutionCacheStats_FOR_TESTS()
  const globallyVisibleCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '全剧查重新增',
    imageUrl: 'static/images/global-visible.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  linkCanonicalCharacterToEpisode({
    episodeId,
    characterId: Number(globallyVisibleCharRes.lastInsertRowid),
    source: 'cache_test_episode_link',
  })
  listReferenceEntriesForDrama(dramaId)
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().dramaEntryBuilds, afterDramaList.dramaEntryBuilds + 1)
})

test('visual invalidation only refreshes storyboards that use the changed asset', () => {
  const { dramaId, episodeId, storyboardId, ts, charId } = seedReferenceFixture()
  const secondEpisodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondEpisodeId = Number(secondEpisodeRes.lastInsertRowid)
  const secondCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '第二集角色',
    imageUrl: 'static/images/second-character.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondCharId = Number(secondCharRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId: secondEpisodeId, characterId: secondCharId, createdAt: ts }).run()
  const secondStoryboardRes = db.insert(schema.storyboards).values({
    episodeId: secondEpisodeId,
    storyboardNumber: 1,
    title: '第二集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondStoryboardId = Number(secondStoryboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId: secondStoryboardId, characterId: secondCharId }).run()

  buildStoryboardReferenceAssetsByPrompt(storyboardId, '@哈桑 登场')
  buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@第二集角色 登场')
  const afterWarmup = __getReferenceResolutionCacheStats_FOR_TESTS()
  assert.equal(afterWarmup.storyboardEntryBuilds, 2)

  invalidateCurrentVisualOutputsForDramaAssets({
    dramaId,
    kind: 'character',
    assetIds: [charId],
    reason: 'cache_test_visual_invalidation',
  })

  buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@第二集角色 登场')
  assert.deepEqual(__getReferenceResolutionCacheStats_FOR_TESTS(), afterWarmup)

  buildStoryboardReferenceAssetsByPrompt(storyboardId, '@哈桑 登场')
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().storyboardEntryBuilds, 3)
  assert.equal(episodeId > 0, true)
})

test('visual version selection refreshes used storyboards without flushing unrelated cached storyboards', () => {
  const { dramaId, storyboardId, ts, charId } = seedReferenceFixture()
  const secondEpisodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondEpisodeId = Number(secondEpisodeRes.lastInsertRowid)
  const secondCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '第二集角色',
    imageUrl: 'static/images/second-character.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondCharId = Number(secondCharRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId: secondEpisodeId, characterId: secondCharId, createdAt: ts }).run()
  const secondStoryboardRes = db.insert(schema.storyboards).values({
    episodeId: secondEpisodeId,
    storyboardNumber: 1,
    title: '第二集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondStoryboardId = Number(secondStoryboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId: secondStoryboardId, characterId: secondCharId }).run()

  assert.equal(buildStoryboardReferenceAssetsByPrompt(storyboardId, '@哈桑 登场').assets[0].imageUrl, 'static/images/hasan.jpg')
  assert.equal(buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@第二集角色 登场').assets[0].imageUrl, 'static/images/second-character.jpg')
  const afterWarmup = __getReferenceResolutionCacheStats_FOR_TESTS()
  assert.equal(afterWarmup.storyboardEntryBuilds, 2)

  const generationRes = db.insert(schema.imageGenerations).values({
    dramaId,
    characterId: charId,
    imageType: 'character',
    status: 'completed',
    localPath: 'static/images/hasan-v2.jpg',
    imageUrl: 'static/images/hasan-v2.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  setCurrentCharacterVersionFromGeneration({
    characterId: charId,
    generationId: Number(generationRes.lastInsertRowid),
    imagePath: 'static/images/hasan-v2.jpg',
    prompt: '哈桑新版参考图',
  })

  assert.equal(
    buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@第二集角色 登场').assets[0].imageUrl,
    'static/images/second-character.jpg',
  )
  assert.deepEqual(__getReferenceResolutionCacheStats_FOR_TESTS(), afterWarmup)

  assert.equal(buildStoryboardReferenceAssetsByPrompt(storyboardId, '@哈桑 登场').assets[0].imageUrl, 'static/images/hasan-v2.jpg')
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().storyboardEntryBuilds, 3)
})

test('moving an episode custom reference invalidates both old and new episode caches', () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  const secondEpisodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondEpisodeId = Number(secondEpisodeRes.lastInsertRowid)
  const secondStoryboardRes = db.insert(schema.storyboards).values({
    episodeId: secondEpisodeId,
    storyboardNumber: 1,
    title: '第二集镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondStoryboardId = Number(secondStoryboardRes.lastInsertRowid)
  const movableRes = db.insert(schema.assets).values({
    dramaId,
    episodeId: null,
    name: '可移动参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/images/movable.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const movableId = Number(movableRes.lastInsertRowid)

  updateCanonicalCustomReferenceAsset({
    assetId: movableId,
    fields: { episodeId: secondEpisodeId, isGlobal: false },
  })
  assert.deepEqual(
    buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@可移动参考').assets.map(asset => asset.refName),
    ['可移动参考'],
  )
  assert.deepEqual(
    buildStoryboardReferenceAssetsByPrompt(storyboardId, '@可移动参考').unknown,
    ['可移动参考'],
  )
  const afterWarmup = __getReferenceResolutionCacheStats_FOR_TESTS()
  assert.equal(afterWarmup.storyboardEntryBuilds, 2)

  updateCanonicalCustomReferenceAsset({
    assetId: movableId,
    fields: { episodeId: null, isGlobal: true },
  })
  assert.deepEqual(
    buildStoryboardReferenceAssetsByPrompt(storyboardId, '@可移动参考').assets.map(asset => asset.refName),
    ['可移动参考'],
  )
  assert.deepEqual(
    buildStoryboardReferenceAssetsByPrompt(secondStoryboardId, '@可移动参考').assets.map(asset => asset.refName),
    ['可移动参考'],
  )
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().storyboardEntryBuilds, 4)
})

test('replacing episode prop list invalidates the episode reference cache', () => {
  const { dramaId, episodeId, storyboardId, ts, propId } = seedReferenceFixture()
  const secondPropRes = db.insert(schema.props).values({
    dramaId,
    name: '火把',
    imageUrl: 'static/images/torch.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const secondPropId = Number(secondPropRes.lastInsertRowid)

  setCanonicalEpisodeProps({ episodeId, propIds: [propId] })
  assert.deepEqual(
    buildStoryboardReferenceAssetsByPrompt(storyboardId, '@火把').unknown,
    ['火把'],
  )
  const afterWarmup = __getReferenceResolutionCacheStats_FOR_TESTS()
  assert.equal(afterWarmup.storyboardEntryBuilds, 1)

  setCanonicalEpisodeProps({ episodeId, propIds: [propId, secondPropId] })
  const resolved = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@火把 和 @鹰')
  assert.deepEqual(resolved.assets.map(asset => asset.refName), ['鹰', '火把'])
  assert.deepEqual(resolved.unknown, [])
  assert.equal(__getReferenceResolutionCacheStats_FOR_TESTS().storyboardEntryBuilds, 2)
})

test('storyboard prompt can resolve custom references in the current episode', () => {
  const { storyboardId } = seedReferenceFixture()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@哈桑 的袖口出现 @血迹袖口',
  )

  assert.deepEqual(
    resolved.assets.map((asset) => asset.refName),
    ['哈桑', '血迹袖口'],
  )
})

test('storyboard prompt resolves accepted asset aliases without widening storyboard scope', async () => {
  const { dramaId, episodeId, storyboardId, ts, charId } = seedReferenceFixture()
  await syncDramaLibrary(dramaId)
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .filter(item => item.kind === 'character' && item.canonicalName === '哈桑')

  const candidateResp = await assetGovernanceRoute.request(`/library/identities/${identity.id}/alias-candidates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias_name: '首领', episode_id: episodeId, source: 'ai_extraction' }),
  })
  assert.equal(candidateResp.status, 200)
  const resolveResp = await assetGovernanceRoute.request(`/library/identities/${identity.id}/alias-candidates/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias_name: '首领', status: 'accepted' }),
  })
  assert.equal(resolveResp.status, 200)

  const resolved = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@首领 看向 @阿剌模忒堡')
  assert.deepEqual(resolved.matched, ['首领', '阿剌模忒堡'])
  assert.equal(resolved.assets[0].id, charId)

  const offScopeCharRes = db.insert(schema.characters).values({
    dramaId,
    name: '旁观者',
    imageUrl: 'static/images/off-scope.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  await syncDramaLibrary(dramaId)
  const offScopeIdentity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .find(item => item.kind === 'character' && item.canonicalName === '旁观者')
  assert.ok(offScopeIdentity)
  const offScopeCandidateResp = await assetGovernanceRoute.request(`/library/identities/${offScopeIdentity!.id}/alias-candidates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias_name: '路人', source: 'ai_extraction' }),
  })
  assert.equal(offScopeCandidateResp.status, 200)
  const offScopeResolveResp = await assetGovernanceRoute.request(`/library/identities/${offScopeIdentity!.id}/alias-candidates/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias_name: '路人', status: 'accepted' }),
  })
  assert.equal(offScopeResolveResp.status, 200)

  const unresolved = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@路人 不在当前镜头范围内')
  assert.deepEqual(unresolved.matched, [])
  assert.deepEqual(unresolved.unknown, ['路人'])
  assert.equal(Number(offScopeCharRes.lastInsertRowid) > 0, true)
})

test('renaming a character keeps the previous name as an accepted reference alias', async () => {
  const { dramaId, storyboardId, charId } = seedReferenceFixture()
  await syncDramaLibrary(dramaId)

  const response = await charactersRoute.request(`/${charId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '哈桑改名' }),
  })
  assert.equal(response.status, 200)

  const byCurrentName = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@哈桑改名 登场')
  assert.deepEqual(byCurrentName.matched, ['哈桑改名'])
  assert.equal(byCurrentName.assets[0].id, charId)

  const byPreviousName = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@哈桑 登场')
  assert.deepEqual(byPreviousName.matched, ['哈桑'])
  assert.equal(byPreviousName.assets[0].id, charId)

  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .filter(item => item.kind === 'character' && item.canonicalName === '哈桑改名')
  assert.ok(identity)
  const metadata = JSON.parse(identity.metadataJson || '{}')
  assert.deepEqual(metadata.aliases, ['哈桑'])
  assert.equal(metadata.alias_candidates[0].alias_name, '哈桑')
  assert.equal(metadata.alias_candidates[0].status, 'accepted')
  assert.equal(metadata.alias_candidates[0].source, 'manual_rename')
})

test('renaming a scene or prop keeps the previous name as an accepted reference alias', async () => {
  const { dramaId, storyboardId, sceneId, propId } = seedReferenceFixture()
  await syncDramaLibrary(dramaId)

  const sceneResp = await scenesRoute.request(`/${sceneId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ location: '鹰堡' }),
  })
  assert.equal(sceneResp.status, 200)

  const propResp = await propsRoute.request(`/${propId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '猎鹰徽章' }),
  })
  assert.equal(propResp.status, 200)

  const sceneByCurrentName = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@鹰堡 远景')
  assert.deepEqual(sceneByCurrentName.matched, ['鹰堡'])
  assert.equal(sceneByCurrentName.assets[0].kind, 'scene')
  assert.equal(sceneByCurrentName.assets[0].id, sceneId)

  const sceneByPreviousName = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@阿剌模忒堡 远景')
  assert.deepEqual(sceneByPreviousName.matched, ['阿剌模忒堡'])
  assert.equal(sceneByPreviousName.assets[0].kind, 'scene')
  assert.equal(sceneByPreviousName.assets[0].id, sceneId)

  const propByCurrentName = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@猎鹰徽章 特写')
  assert.deepEqual(propByCurrentName.matched, ['猎鹰徽章'])
  assert.equal(propByCurrentName.assets[0].kind, 'prop')
  assert.equal(propByCurrentName.assets[0].id, propId)

  const propByPreviousName = buildStoryboardReferenceAssetsByPrompt(storyboardId, '@鹰 特写')
  assert.deepEqual(propByPreviousName.matched, ['鹰'])
  assert.equal(propByPreviousName.assets[0].kind, 'prop')
  assert.equal(propByPreviousName.assets[0].id, propId)

  const sceneIdentity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .find(item => item.kind === 'scene' && item.canonicalName === '鹰堡（日外）')
  assert.ok(sceneIdentity)
  assert.deepEqual(JSON.parse(sceneIdentity.metadataJson || '{}').aliases, ['阿剌模忒堡（日外）'])

  const propIdentity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .find(item => item.kind === 'prop' && item.canonicalName === '猎鹰徽章')
  assert.ok(propIdentity)
  assert.deepEqual(JSON.parse(propIdentity.metadataJson || '{}').aliases, ['鹰'])
})

test('storyboard prompt can resolve custom references uploaded for the current shot', () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  db.insert(schema.promptReferences).values({
    dramaId,
    episodeId,
    storyboardId,
    name: '镜头专用手势参考',
    type: 'image',
    localPath: 'static/images/shot-hand.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@镜头专用手势参考 只用于当前镜头',
  )

  assert.deepEqual(resolved.matched, ['镜头专用手势参考'])
  assert.deepEqual(resolved.unknown, [])
  assert.equal(resolved.assets[0].imageUrl, 'static/images/shot-hand.jpg')
})

test('storyboard prompt does not resolve custom references uploaded for another shot in the same episode', () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  const otherStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 2,
    title: '另一个镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    storyboardId: Number(otherStoryboardRes.lastInsertRowid),
    name: '另一个镜头专用参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/images/other-shot-ref.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@另一个镜头专用参考 不应该被当前镜头引用',
  )

  assert.deepEqual(resolved.matched, [])
  assert.deepEqual(resolved.unknown, ['另一个镜头专用参考'])
  assert.deepEqual(resolved.assets, [])
})

test('storyboard prompt does not resolve custom references uploaded for a segment', () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  const segmentRes = db.insert(schema.segments).values({
    episodeId,
    segmentNumber: 1,
    title: '片段一',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    segmentId: Number(segmentRes.lastInsertRowid),
    name: '片段专用疤痕参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/images/segment-scar.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@片段专用疤痕参考 不应该被镜头直接引用',
  )

  assert.deepEqual(resolved.matched, [])
  assert.deepEqual(resolved.unknown, ['片段专用疤痕参考'])
  assert.deepEqual(resolved.assets, [])
})

test('storyboard prompt does not resolve custom references from another episode', () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  const otherEpisodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.assets).values({
    dramaId,
    episodeId: Number(otherEpisodeRes.lastInsertRowid),
    name: '别集袖口',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/images/other-sleeve.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@哈桑 看到 @别集袖口',
  )

  assert.deepEqual(
    resolved.assets.map((asset) => asset.refName),
    ['哈桑'],
  )
  assert.deepEqual(resolved.unknown, ['别集袖口'])
})

test('storyboard prompt can resolve drama-level custom references', () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  db.insert(schema.assets).values({
    dramaId,
    episodeId: null,
    name: '通用伤痕参考',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/images/global-scar.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@通用伤痕参考 出现在 @哈桑 手上',
  )

  assert.deepEqual(
    resolved.assets.map((asset) => asset.refName),
    ['哈桑', '通用伤痕参考'],
  )
})

test('storyboard prompt does not resolve assets after the episode is deleted', () => {
  const { episodeId, storyboardId, ts } = seedReferenceFixture()
  db.update(schema.episodes)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@哈桑 的袖口出现 @血迹袖口',
  )

  assert.deepEqual(resolved.assets, [])
  assert.deepEqual(resolved.matched, [])
  assert.deepEqual(resolved.unknown, ['哈桑', '血迹袖口'])
})

test('storyboard prompt resolves merged canonical character names and images', async () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  const targetRes = db.insert(schema.characters).values({
    dramaId,
    name: '哈桑-定版',
    imageUrl: 'static/images/hasan-final.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetId = Number(targetRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({
    episodeId,
    characterId: targetId,
    createdAt: ts,
  }).run()

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find((item) => item.canonicalName === '哈桑')
  const targetIdentity = identities.find((item) => item.canonicalName === '哈桑-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResp.status, 200)

  const resolved = buildStoryboardReferenceAssetsByPrompt(
    storyboardId,
    '@哈桑-定版 在 @阿剌模忒堡 里现身',
  )

  assert.deepEqual(
    resolved.assets.map((asset) => asset.refName),
    ['哈桑-定版', '阿剌模忒堡（日外）'],
  )
  assert.equal(resolved.assets[0].id, targetId)
  assert.equal(resolved.assets[0].imageUrl, 'static/images/hasan-final.jpg')
})

test('video reference resolution resolves canonical custom references after merge', async () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  db.insert(schema.assets).values({
    dramaId,
    episodeId: null,
    name: '血迹袖口-定版',
    type: 'image',
    category: 'custom_reference',
    localPath: 'static/images/sleeve-final.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await syncDramaLibrary(dramaId)
  const identities = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
  const sourceIdentity = identities.find((item) => item.kind === 'custom_reference' && item.canonicalName === '血迹袖口')
  const targetIdentity = identities.find((item) => item.kind === 'custom_reference' && item.canonicalName === '血迹袖口-定版')
  assert.ok(sourceIdentity)
  assert.ok(targetIdentity)

  const mergeResp = await assetGovernanceRoute.request('/library/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      source_identity_id: sourceIdentity!.id,
      target_identity_id: targetIdentity!.id,
      confirm_same_visual_asset: true,
    }),
  })
  assert.equal(mergeResp.status, 200)

  const resolved = validateReferences('@血迹袖口-定版 作为手臂特写参考', { type: 'storyboard', storyboardId })

  assert.deepEqual(resolved.matched, ['血迹袖口-定版'])
  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(
    resolved.matchedAssets.map((asset) => asset.refName),
    ['血迹袖口-定版'],
  )
  assert.deepEqual(resolved.referenceImageUrls, ['static/images/sleeve-final.jpg'])
})

test('video reference resolution filters to @-matched assets and optional storyboard image', () => {
  const { storyboardId } = seedReferenceFixture()

  const resolved = validateReferences(
    '@哈桑 在 @阿剌模忒堡 里接住鹰',
    { type: 'storyboard', storyboardId },
    {
    referenceImageUrls: [
      'static/images/castle.jpg',
      'static/images/storyboard-board.jpg',
      'static/images/ignored.jpg',
    ],
    imageUrl: 'static/images/storyboard-board.jpg',
    },
  )

  assert.deepEqual(resolved.matched, ['哈桑', '阿剌模忒堡（日外）'])
  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(
    resolved.referenceImageUrls,
    ['static/images/castle.jpg', 'static/images/storyboard-board.jpg'],
  )
  assert.equal(resolved.imageUrl, 'static/images/storyboard-board.jpg')
  assert.equal(resolved.referenceMode, 'multiple')
})

test('video reference resolution does not use same-drama unbound generated scene aliases', () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  db.insert(schema.scenes).values({
    dramaId,
    episodeId: null,
    location: '下城区（The Lower City）贫民棚屋区/泥泞街区',
    time: '正午',
    prompt: '下城贫民区',
    imageUrl: 'static/images/lower-city.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const byChineseAlias = validateReferences('@下城区 的泥泞街道上，镜头缓慢推进', { type: 'storyboard', storyboardId })
  assert.deepEqual(byChineseAlias.matched, [])
  assert.deepEqual(byChineseAlias.unknown, ['下城区'])
  assert.deepEqual(byChineseAlias.ambiguous, [])
  assert.deepEqual(byChineseAlias.matchedAssets, [])
  assert.deepEqual(byChineseAlias.referenceImageUrls, [])

  const byEnglishAlias = validateReferences('@The Lower City 上空出现巨大阴影', { type: 'storyboard', storyboardId })
  assert.deepEqual(byEnglishAlias.matched, [])
  assert.deepEqual(byEnglishAlias.unknown, ['The'])
  assert.deepEqual(byEnglishAlias.referenceImageUrls, [])
})

test('video reference resolution can use current-episode generated scene aliases', () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '下城区（The Lower City）贫民棚屋区/泥泞街区',
    time: '正午',
    prompt: '下城贫民区',
    imageUrl: 'static/images/lower-city.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = validateReferences('@下城区 的泥泞街道上，镜头缓慢推进', { type: 'storyboard', storyboardId })

  assert.deepEqual(resolved.matched, ['下城区（The Lower City）贫民棚屋区/泥泞街区（正午）'])
  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.referenceImageUrls, ['static/images/lower-city.jpg'])
})

test('video reference validation normalizes mixed scene aliases to the canonical asset name', () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '林晚的旧书店(内部)',
    time: '夜晚，暴雨天气',
    prompt: '暴雨夜里的旧书店内部',
    imageUrl: 'static/images/bookstore-night.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.update(schema.storyboards)
    .set({ sceneId, updatedAt: ts })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  const resolved = validateReferences(
    '全景书店@林晚的旧书店(@林晚的旧书店(内部)) 中，@哈桑 走入。',
    { type: 'storyboard', storyboardId },
  )

  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.ambiguous, [])
  assert.match(resolved.normalizedPrompt, /全景书店@林晚的旧书店\(内部\)（夜晚，暴雨天气） 中/)
  assert.deepEqual(
    resolved.matchedAssets.map(asset => asset.refName),
    ['林晚的旧书店(内部)（夜晚，暴雨天气）', '哈桑'],
  )
})

test('video reference validation keeps short scene names ambiguous across same location and different times', () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  const nightSceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '林晚的旧书店(内部)',
    time: '夜晚，暴雨天气',
    prompt: '暴雨夜里的旧书店内部',
    imageUrl: 'static/images/bookstore-night.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '林晚的旧书店(内部)',
    time: '白天，午后',
    prompt: '午后旧书店内部',
    imageUrl: 'static/images/bookstore-day.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.storyboards)
    .set({ sceneId: nightSceneId, updatedAt: ts })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  const shortName = validateReferences('@林晚的旧书店 中，@哈桑 走入。', { type: 'storyboard', storyboardId })
  assert.deepEqual(shortName.unknown, [])
  assert.deepEqual(shortName.ambiguous, ['林晚的旧书店'])
  assert.doesNotMatch(shortName.normalizedPrompt, /@林晚的旧书店\(内部\)（夜晚，暴雨天气）/)

  const fullName = validateReferences('@林晚的旧书店(内部)（夜晚，暴雨天气） 中，@哈桑 走入。', { type: 'storyboard', storyboardId })
  assert.deepEqual(fullName.unknown, [])
  assert.deepEqual(fullName.ambiguous, [])
  assert.match(fullName.normalizedPrompt, /@林晚的旧书店\(内部\)（夜晚，暴雨天气）/)
})

test('video reference resolution links global assets to the current episode when used', async () => {
  const { dramaId, episodeId, storyboardId, ts } = seedReferenceFixture()
  const globalSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId: null,
    location: '通用王城',
    time: '夜',
    prompt: '王城全景',
    imageUrl: 'static/images/global-city.jpg',
    isGlobal: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const globalSceneId = Number(globalSceneRes.lastInsertRowid)

  const resolved = validateReferences('@通用王城 夜景推进', { type: 'storyboard', storyboardId })
  assert.deepEqual(resolved.matched, ['通用王城（夜）'])
  assert.deepEqual(resolved.referenceImageUrls, ['static/images/global-city.jpg'])
  assert.equal(
    db.select().from(schema.episodeScenes)
      .where(eq(schema.episodeScenes.sceneId, globalSceneId)).all().length,
    0,
  )

  const linked = linkStoryboardVideoGlobalReferencesToEpisode({
    storyboardId,
    matchedAssets: resolved.matchedAssets,
  })

  assert.deepEqual(linked.linked.map(item => item.refName), ['通用王城（夜）'])
  const rows = db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.episodeId, episodeId)).all()
  assert.equal(rows.some(row => row.sceneId === globalSceneId), true)
  const [sceneIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .filter(item => item.kind === 'scene' && item.referenceName === '通用王城（夜）')
  assert.ok(sceneIdentity)
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(eq(schema.assetOccurrences.assetIdentityId, sceneIdentity.id)).all()
      .some(row => row.episodeId === episodeId),
    true,
  )

  const characterResponse = await charactersRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      name: '通用游侠',
      image_url: 'static/images/global-ranger.jpg',
      is_global: true,
    }),
  })
  assert.equal(characterResponse.status, 201)
  const globalCharacterId = Number(((await characterResponse.json()) as any).data.id)
  const characterResolution = validateReferences('@通用游侠 穿过通用王城', { type: 'storyboard', storyboardId })

  const characterLinked = linkStoryboardVideoGlobalReferencesToEpisode({
    storyboardId,
    matchedAssets: characterResolution.matchedAssets,
  })

  assert.deepEqual(characterLinked.linked.map(item => item.refName), ['通用游侠'])
  assert.equal(
    db.select().from(schema.episodeCharacters)
      .where(eq(schema.episodeCharacters.characterId, globalCharacterId)).all()
      .some(row => row.episodeId === episodeId),
    true,
  )
  const [identity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .filter(item => item.kind === 'character' && item.referenceName === '通用游侠')
  assert.ok(identity)
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(eq(schema.assetOccurrences.assetIdentityId, identity.id)).all()
      .some(row => row.episodeId === episodeId),
    true,
  )

  const propResponse = await propsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      name: '通用罗盘',
      image_url: 'static/images/global-compass.jpg',
      is_global: true,
    }),
  })
  assert.equal(propResponse.status, 201)
  const globalPropId = Number(((await propResponse.json()) as any).data.id)
  const propResolution = validateReferences('@通用罗盘 被放在桌上', { type: 'storyboard', storyboardId })

  const propLinked = linkStoryboardVideoGlobalReferencesToEpisode({
    storyboardId,
    matchedAssets: propResolution.matchedAssets,
  })

  assert.deepEqual(propLinked.linked.map(item => item.refName), ['通用罗盘'])
  assert.equal(
    db.select().from(schema.episodeProps)
      .where(eq(schema.episodeProps.propId, globalPropId)).all()
      .some(row => row.episodeId === episodeId),
    true,
  )
  const [propIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .filter(item => item.kind === 'prop' && item.referenceName === '通用罗盘')
  assert.ok(propIdentity)
  assert.equal(
    db.select().from(schema.assetOccurrences)
      .where(eq(schema.assetOccurrences.assetIdentityId, propIdentity.id)).all()
      .some(row => row.episodeId === episodeId && row.storyboardId === null),
    true,
  )
})

test('video reference resolution keeps drama boundaries for aliases', () => {
  const { storyboardId, ts } = seedReferenceFixture()
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '另一个项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.scenes).values({
    dramaId: Number(otherDramaRes.lastInsertRowid),
    location: '下城区（The Lower City）贫民棚屋区/泥泞街区',
    time: '正午',
    prompt: '别的项目里的下城区',
    imageUrl: 'static/images/other-lower-city.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const resolved = validateReferences('@下城区 不能跨项目引用', { type: 'storyboard', storyboardId })

  assert.deepEqual(resolved.matched, [])
  assert.deepEqual(resolved.unknown, ['下城区'])
  assert.deepEqual(resolved.referenceImageUrls, [])
})

test('video reference resolution reports ambiguous short aliases within the same drama', () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  for (const [location, imageUrl] of [
    ['下城区（The Lower City）贫民棚屋区', 'static/images/lower-city-a.jpg'],
    ['下城区（Lower District）泥泞街区', 'static/images/lower-city-b.jpg'],
  ]) {
    db.insert(schema.scenes).values({
      dramaId,
      location,
      time: '正午',
      prompt: location,
      imageUrl,
      isGlobal: true,
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }

  const resolved = validateReferences('@下城区 出现在视频里', { type: 'storyboard', storyboardId })

  assert.deepEqual(resolved.matched, [])
  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(resolved.ambiguous, ['下城区'])
  assert.deepEqual(resolved.referenceImageUrls, [])
})

test('video reference resolution reports unknown @ names for route-level validation', () => {
  const { storyboardId } = seedReferenceFixture()

  const resolved = validateReferences('@不存在 的人出现在 @哈桑 身边', { type: 'storyboard', storyboardId })

  assert.deepEqual(resolved.matched, ['哈桑'])
  assert.deepEqual(resolved.unknown, ['不存在'])
  assert.deepEqual(resolved.referenceImageUrls, ['static/images/hasan.jpg'])
  assert.equal(resolved.imageUrl, 'static/images/hasan.jpg')
  assert.equal(resolved.referenceMode, 'single')
})

test('video reference resolution accepts no-image assets as text references', () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  const noImageCharacter = db.insert(schema.characters).values({
    dramaId,
    name: '无图角色',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.storyboardCharacters).values({
    storyboardId,
    characterId: Number(noImageCharacter.lastInsertRowid),
  }).run()

  const resolved = validateReferences('@无图角色 和 @哈桑 同时出现在画面里', { type: 'storyboard', storyboardId })

  assert.deepEqual(resolved.matched, ['无图角色', '哈桑'])
  assert.deepEqual(resolved.unknown, [])
  assert.deepEqual(
    resolved.matchedAssets.map((asset) => asset.refName),
    ['无图角色', '哈桑'],
  )
  assert.deepEqual(resolved.referenceImageUrls, ['static/images/hasan.jpg'])
})

test('video reference resolution does not expose storyboard images after the project is deleted', () => {
  const { dramaId, storyboardId, ts } = seedReferenceFixture()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const resolved = validateReferences(
    '@哈桑 在 @阿剌模忒堡 里接住鹰',
    { type: 'storyboard', storyboardId },
    {
    referenceImageUrls: [
      'static/images/hasan.jpg',
      'static/images/storyboard-board.jpg',
    ],
    imageUrl: 'static/images/storyboard-board.jpg',
    },
  )

  assert.deepEqual(resolved.matchedAssets, [])
  assert.deepEqual(resolved.matched, [])
  assert.deepEqual(resolved.referenceImageUrls, [])
  assert.equal(resolved.imageUrl, '')
  assert.equal(resolved.referenceMode, '')
})
