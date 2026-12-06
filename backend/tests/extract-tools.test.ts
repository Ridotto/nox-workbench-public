import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { and, eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-extract-tools-'))
process.env.DB_PATH = path.join(tempDir, 'extract-tools.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const assetsApp = (await import('../src/routes/assets.js')).default
const assetGovernanceApp = (await import('../src/routes/assetGovernance.js')).default
const { createExtractTools } = await import('../src/agents/tools/extract-tools.js')
const { ensureEpisodeStoryboardVersion } = await import('../src/services/storyboard-versions.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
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
    title: '提取工具 canonical 测试',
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

async function syncDramaLibrary(dramaId: number) {
  const response = await assetGovernanceApp.request('/library-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drama_id: dramaId }),
  })
  assert.equal(response.status, 200)
}

function findAssetIdentity(dramaId: number, kind: string, canonicalName: string) {
  const identity = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .find(item => item.kind === kind && item.canonicalName === canonicalName)
  if (!identity) throw new Error(`Missing ${kind} identity: ${canonicalName}`)
  return identity
}

async function mergeIdentity(dramaId: number, kind: string, sourceName: string, targetName: string) {
  const source = findAssetIdentity(dramaId, kind, sourceName)
  const target = findAssetIdentity(dramaId, kind, targetName)
  const response = await assetGovernanceApp.request('/library/merge', {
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

test('extract tools reject deleted projects before reading or saving assets', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.update(schema.episodes)
    .set({ scriptContent: '待提取剧本', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()
  const tools = createExtractTools(episodeId, dramaId)

  const readBefore = await tools.readScriptForExtraction.execute({}) as any
  assert.equal(readBefore.script, '待提取剧本')

  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const readAfter = await tools.readScriptForExtraction.execute({}) as any
  assert.match(readAfter.error, /Episode not found/)

  const saveAfter = await tools.saveDedupCharacters.execute({
    characters: [{ name: '不应创建' }],
  }) as any
  assert.match(saveAfter.error, /Episode not found/)

  const characters = db.select().from(schema.characters).all()
  assert.equal(characters.length, 0)
})

test('extract save scenes keeps location pure when the same place has a different time', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const ep2 = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: '第2集',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episode2Id = Number(ep2.lastInsertRowid)

  const firstTools = createExtractTools(episodeId, dramaId)
  const firstSave = await firstTools.saveDedupScenes.execute({
    scenes: [{ location: '公寓天台', time: '夜', prompt: '雨夜天台' }],
  }) as any
  assert.equal(firstSave.created, 1)
  assert.equal(firstSave.reused, 0)

  const secondTools = createExtractTools(episode2Id, dramaId)
  const secondSave = await secondTools.saveDedupScenes.execute({
    scenes: [{ location: '公寓天台', time: '清晨', prompt: '清晨天台' }],
  }) as any
  assert.equal(secondSave.created, 1)
  assert.equal(secondSave.reused, 0)
  assert.equal(secondSave.pending, 0)

  const scenes = db.select().from(schema.scenes)
    .where(eq(schema.scenes.dramaId, dramaId))
    .all()
    .sort((a, b) => String(a.time).localeCompare(String(b.time)))
  assert.deepEqual(scenes.map(scene => `${scene.location}@${scene.time}`), [
    '公寓天台@夜',
    '公寓天台@清晨',
  ])

  const episode2Scenes = db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.episodeId, episode2Id))
    .all()
  assert.equal(episode2Scenes.length, 1)
  assert.equal(episode2Scenes[0].sceneId, scenes.find(scene => scene.time === '清晨')?.id)
})

test('extract tools read merged assets once and link legacy names without overwriting canonical rows', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const sourceCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    role: '旧角色',
    description: '旧描述',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetCharacterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨-定版',
    role: '定版角色',
    description: '定版描述',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourceSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧天台',
    time: '夜',
    prompt: '旧天台夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetSceneRes = db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '定版天台',
    time: '夜',
    prompt: '定版天台夜景',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const sourcePropRes = db.insert(schema.props).values({
    dramaId,
    name: '旧玉佩',
    type: '信物',
    description: '旧道具描述',
    prompt: '旧玉佩',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const targetPropRes = db.insert(schema.props).values({
    dramaId,
    name: '定版玉佩',
    type: '关键道具',
    description: '定版道具描述',
    prompt: '定版玉佩',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const sourceCharacterId = Number(sourceCharacterRes.lastInsertRowid)
  const targetCharacterId = Number(targetCharacterRes.lastInsertRowid)
  const sourceSceneId = Number(sourceSceneRes.lastInsertRowid)
  const targetSceneId = Number(targetSceneRes.lastInsertRowid)
  const sourcePropId = Number(sourcePropRes.lastInsertRowid)
  const targetPropId = Number(targetPropRes.lastInsertRowid)

  db.insert(schema.episodeCharacters).values({ episodeId, characterId: sourceCharacterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId: sourceSceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId: sourcePropId, createdAt: ts }).run()

  await syncDramaLibrary(dramaId)
  await mergeIdentity(dramaId, 'character', '林雨', '林雨-定版')
  await mergeIdentity(dramaId, 'scene', '旧天台（夜）', '定版天台（夜）')
  await mergeIdentity(dramaId, 'prop', '旧玉佩', '定版玉佩')

  const tools = createExtractTools(episodeId, dramaId)

  const charactersBefore = await tools.readExistingCharacters.execute({}) as any
  assert.deepEqual(charactersBefore.characters.map((item: any) => item.id), [targetCharacterId])
  assert.deepEqual(charactersBefore.current_episode_characters.map((item: any) => item.id), [targetCharacterId])

  const scenesBefore = await tools.readExistingScenes.execute({}) as any
  assert.deepEqual(scenesBefore.scenes.map((item: any) => item.id), [targetSceneId])
  assert.deepEqual(scenesBefore.current_episode_scenes.map((item: any) => item.id), [targetSceneId])

  const propsBefore = await tools.readExistingProps.execute({}) as any
  assert.deepEqual(propsBefore.props.map((item: any) => item.id), [targetPropId])
  assert.deepEqual(propsBefore.current_episode_props.map((item: any) => item.id), [targetPropId])

  const characterSave = await tools.saveDedupCharacters.execute({
    characters: [{
      name: '林雨',
      role: '女主更新',
      description: '从本集提取到的新描述',
      appearance: '白色风衣',
      personality: '克制',
    }],
  }) as any
  assert.equal(characterSave.created, 0)
  assert.equal(characterSave.merged, 1)

  const sceneSave = await tools.saveDedupScenes.execute({
    scenes: [{ location: '旧天台', time: '夜', prompt: '本集再次出现的天台' }],
  }) as any
  assert.equal(sceneSave.created, 0)
  assert.equal(sceneSave.reused, 1)

  const propSave = await tools.saveDedupProps.execute({
    props: [{ name: '旧玉佩', type: '信物更新', description: '本集关键线索', prompt: '玉佩特写' }],
  }) as any
  assert.equal(propSave.created, 0)
  assert.equal(propSave.merged, 1)

  const characters = db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId)).all()
  assert.equal(characters.length, 2)
  assert.equal(characters.find(item => item.id === targetCharacterId)?.role, '定版角色')
  assert.equal(characters.find(item => item.id === targetCharacterId)?.description, '定版描述')

  const props = db.select().from(schema.props)
    .where(eq(schema.props.dramaId, dramaId)).all()
  assert.equal(props.length, 2)
  assert.equal(props.find(item => item.id === targetPropId)?.type, '关键道具')
  assert.equal(props.find(item => item.id === targetPropId)?.description, '定版道具描述')

  const targetCharacterLink = db.select().from(schema.episodeCharacters)
    .where(and(
      eq(schema.episodeCharacters.episodeId, episodeId),
      eq(schema.episodeCharacters.characterId, targetCharacterId),
    )).all()
  assert.equal(targetCharacterLink.length, 1)

  const targetSceneLink = db.select().from(schema.episodeScenes)
    .where(and(
      eq(schema.episodeScenes.episodeId, episodeId),
      eq(schema.episodeScenes.sceneId, targetSceneId),
    )).all()
  assert.equal(targetSceneLink.length, 1)

  const targetPropLink = db.select().from(schema.episodeProps)
    .where(and(
      eq(schema.episodeProps.episodeId, episodeId),
      eq(schema.episodeProps.propId, targetPropId),
    )).all()
  assert.equal(targetPropLink.length, 1)

  const targetCharacterIdentity = findAssetIdentity(dramaId, 'character', '林雨-定版')
  const targetSceneIdentity = findAssetIdentity(dramaId, 'scene', '定版天台（夜）')
  const targetPropIdentity = findAssetIdentity(dramaId, 'prop', '定版玉佩')
  const occurrences = db.select().from(schema.assetOccurrences).all()
    .filter(item => item.episodeId === episodeId && !item.storyboardId)
  assert.equal(occurrences.filter(item => item.assetIdentityId === targetCharacterIdentity.id).length, 1)
  assert.equal(occurrences.filter(item => item.assetIdentityId === targetSceneIdentity.id).length, 1)
  assert.equal(occurrences.filter(item => item.assetIdentityId === targetPropIdentity.id).length, 1)
})

test('extract tools reuse accepted asset aliases instead of creating duplicate rows', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    role: '女主',
    description: '旧描述',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)

  await syncDramaLibrary(dramaId)
  const identity = findAssetIdentity(dramaId, 'character', '林雨')
  const candidateResp = await assetGovernanceApp.request(`/library/identities/${identity.id}/alias-candidates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias_name: '女主', episode_id: episodeId, source: 'ai_extraction' }),
  })
  assert.equal(candidateResp.status, 200)
  const resolveResp = await assetGovernanceApp.request(`/library/identities/${identity.id}/alias-candidates/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alias_name: '女主', status: 'accepted' }),
  })
  assert.equal(resolveResp.status, 200)

  const tools = createExtractTools(episodeId, dramaId)
  const result = await tools.saveDedupCharacters.execute({
    characters: [{ name: '女主', role: 'AI 输出别名' }],
  }) as any
  assert.equal(result.created, 0)
  assert.equal(result.merged, 1)

  const characters = db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId)).all()
  assert.equal(characters.length, 1)
  assert.equal(characters[0].name, '林雨')
  const links = db.select().from(schema.episodeCharacters)
    .where(and(
      eq(schema.episodeCharacters.episodeId, episodeId),
      eq(schema.episodeCharacters.characterId, characterId),
    )).all()
  assert.equal(links.length, 1)
})

test('extract tools merge same-name assets and keep near-name aliases pending on the existing card', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.insert(schema.characters).values({
    dramaId,
    name: '阿明',
    role: '主角',
    description: '成年阿明，西装，沉稳',
    appearance: '成年男性，西装',
    personality: '沉稳',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await syncDramaLibrary(dramaId)
  const tools = createExtractTools(episodeId, dramaId)
  const result = await tools.saveDedupCharacters.execute({
    characters: [
      {
        name: '阿明',
        role: '少年主角',
        description: '少年阿明，校服，短发',
        appearance: '少年男性，校服',
        personality: '冲动',
      },
      {
        name: '少年阿明',
        role: '少年主角',
        description: '少年阿明，校服，短发',
        appearance: '少年男性，校服',
        personality: '冲动',
      },
    ],
  }) as any

  assert.equal(result.created, 0)
  assert.equal(result.merged, 1)
  assert.equal(result.pending, 1)

  const characters = db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId)).all()
  assert.deepEqual(characters.map(item => item.name).sort(), ['阿明'])

  const episodeLinks = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId)).all()
  assert.equal(episodeLinks.length, 1)
  const linkedCharacter = characters.find(item => item.id === episodeLinks[0].characterId)
  assert.equal(linkedCharacter?.name, '阿明')

  const [amingIdentity] = db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId)).all()
    .filter(item => item.kind === 'character' && item.canonicalName === '阿明')
  assert.ok(amingIdentity)
  const metadata = JSON.parse(amingIdentity.metadataJson || '{}')
  assert.deepEqual(
    metadata.alias_candidates.map((item: any) => [item.alias_name, item.status, item.source, item.conflict_reason]),
    [
      ['少年阿明', 'pending', 'ai_extraction_conflict', 'near_name_visual_conflict'],
    ],
  )
})

test('extract tools attach parenthetical near-name pending alias to the explicit target asset', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const hannahRes = db.insert(schema.characters).values({
    dramaId,
    name: 'Hannah',
    role: '女主',
    description: 'Hannah herself',
    appearance: 'young woman in a white coat',
    personality: 'guarded',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const kingRes = db.insert(schema.characters).values({
    dramaId,
    name: 'King Arthur',
    role: '国王',
    description: 'Hannah father',
    appearance: 'old king with a crown',
    personality: 'noble',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const hannahId = Number(hannahRes.lastInsertRowid)
  const kingId = Number(kingRes.lastInsertRowid)

  await syncDramaLibrary(dramaId)
  const tools = createExtractTools(episodeId, dramaId)
  const result = await tools.saveDedupCharacters.execute({
    characters: [{
      name: "Hannah's Father (King Arthur)",
      role: '父亲',
      description: 'King Arthur is Hannah father in this episode.',
      appearance: 'older scarred king in battle armor',
      personality: 'desperate',
    }],
  }) as any

  assert.equal(result.created, 0)
  assert.equal(result.merged, 0)
  assert.equal(result.pending, 1)

  const episodeLinks = db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId))
    .all()
  assert.deepEqual(episodeLinks.map(item => item.characterId), [kingId])
  assert.equal(episodeLinks.some(item => item.characterId === hannahId), false)

  const hannahIdentity = findAssetIdentity(dramaId, 'character', 'Hannah')
  const kingIdentity = findAssetIdentity(dramaId, 'character', 'King Arthur')
  const hannahMetadata = JSON.parse(hannahIdentity.metadataJson || '{}')
  const kingMetadata = JSON.parse(kingIdentity.metadataJson || '{}')
  const aliasName = "Hannah's Father (King Arthur)"
  assert.equal((hannahMetadata.alias_candidates || []).some((item: any) => item.alias_name === aliasName), false)
  assert.equal(
    (kingMetadata.alias_candidates || []).some((item: any) =>
      item.alias_name === aliasName
      && item.status === 'pending'
      && item.conflict_reason === 'near_name_visual_conflict'
    ),
    true,
  )
})

test('extract tools treat explicit state suffix as a new asset instead of pending alias', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.insert(schema.characters).values({
    dramaId,
    name: 'Hannah',
    role: '主角',
    description: '原始角色',
    appearance: '深色外套',
    personality: '冷静',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await syncDramaLibrary(dramaId)
  const tools = createExtractTools(episodeId, dramaId)
  const result = await tools.saveDedupCharacters.execute({
    characters: [
      {
        name: 'Hannah(受伤)',
        role: '受伤状态',
        description: '镜子里满脸是血的 Hannah',
        appearance: '受伤流血',
        personality: '惊恐',
      },
    ],
  }) as any

  assert.equal(result.created, 1)
  assert.equal(result.pending, 0)

  const characters = db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId)).all()
  assert.deepEqual(characters.map(item => item.name).sort(), ['Hannah', 'Hannah(受伤)'])
})

test('extract tools do not invalidate downstream visuals when existing character or prop is only linked', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  const characterRes = db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    role: '女主',
    description: '旧描述',
    appearance: '黑色风衣',
    personality: '冷静',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const propRes = db.insert(schema.props).values({
    dramaId,
    name: '旧玉佩',
    type: '信物',
    description: '旧道具描述',
    prompt: '旧玉佩特写',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const characterId = Number(characterRes.lastInsertRowid)
  const propId = Number(propRes.lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()

  const version = ensureEpisodeStoryboardVersion(episodeId)
  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '当前镜头',
    firstFrameImage: 'static/frames/current-first.png',
    composedImage: 'static/images/current-grid.png',
    selectedImageGenId: 12,
    videoUrl: 'static/videos/current.mp4',
    selectedVideoGenId: 13,
    ttsAudioUrl: 'static/audio/current.mp3',
    subtitleUrl: 'static/subtitles/current.srt',
    composedVideoUrl: 'static/composed/current.mp4',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()
  const mergeRes = db.insert(schema.videoMerges).values({
    episodeId,
    dramaId,
    storyboardVersionId: version.id,
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/current.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoUrl: 'static/merged/current.mp4', updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const tools = createExtractTools(episodeId, dramaId)
  const characterSave = await tools.saveDedupCharacters.execute({
    characters: [{
      name: '林雨',
      description: '旧描述',
      appearance: '黑色风衣',
      personality: '冷静',
    }],
  }) as any
  assert.equal(characterSave.merged, 1)

  const propSave = await tools.saveDedupProps.execute({
    props: [{
      name: '旧玉佩',
      type: '信物',
      description: '旧道具描述',
      prompt: '旧玉佩特写',
    }],
  }) as any
  assert.equal(propSave.merged, 1)

  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  assert.equal(storyboard.firstFrameImage, 'static/frames/current-first.png')
  assert.equal(storyboard.composedImage, 'static/images/current-grid.png')
  assert.equal(storyboard.selectedImageGenId, 12)
  assert.equal(storyboard.videoUrl, 'static/videos/current.mp4')
  assert.equal(storyboard.selectedVideoGenId, 13)
  assert.equal(storyboard.composedVideoUrl, 'static/composed/current.mp4')
  assert.equal(storyboard.ttsAudioUrl, 'static/audio/current.mp3')
  assert.equal(storyboard.subtitleUrl, 'static/subtitles/current.srt')

  const [merge] = db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.id, Number(mergeRes.lastInsertRowid)))
    .all()
  assert.equal(merge.deletedAt, null)
  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeId))
    .all()
  assert.equal(episode.videoUrl, 'static/merged/current.mp4')
})

test('extract tools roll back character batch when a later item fails', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '冲突引用名',
    time: '',
    prompt: '已有场景占用引用名',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const tools = createExtractTools(episodeId, dramaId)

  await assert.rejects(
    () => tools.saveDedupCharacters.execute({
      characters: [
        { name: '应回滚的新角色' },
        { name: '冲突引用名' },
      ],
    }),
    /引用名/,
  )

  assert.equal(db.select().from(schema.characters)
    .where(eq(schema.characters.dramaId, dramaId))
    .all().length, 0)
  assert.equal(db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId))
    .all().length, 0)
})

test('extract tools roll back scene batch when a later item fails', async () => {
  const { dramaId, episodeId, ts } = seedDrama()
  db.insert(schema.characters).values({
    dramaId,
    name: '冲突引用名',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const tools = createExtractTools(episodeId, dramaId)

  await assert.rejects(
    () => tools.saveDedupScenes.execute({
      scenes: [
        { location: '应回滚的新场景', time: '夜' },
        { location: '冲突引用名', time: '' },
      ],
    }),
    /引用名/,
  )

  assert.equal(
    db.select().from(schema.scenes)
      .where(eq(schema.scenes.dramaId, dramaId))
      .all()
      .filter(item => item.location === '应回滚的新场景').length,
    0,
  )
  assert.equal(db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.episodeId, episodeId))
    .all().length, 0)
  assert.equal(db.select().from(schema.assetIdentities)
    .where(eq(schema.assetIdentities.dramaId, dramaId))
    .all()
    .filter(item => item.kind === 'scene').length, 0)
})
