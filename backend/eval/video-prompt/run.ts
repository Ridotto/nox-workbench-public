import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'

type FixtureTargetType = 'storyboard' | 'segment' | 'custom_shot_repair'

type Fixture = {
  id: string
  target_type: FixtureTargetType
  description: string
  duration: number
  expected_tags: string[]
}

type SeededFixture = Fixture & {
  dramaId: number
  storyboardId?: number
  segmentId?: number
  customRepairShotId?: number
}

const rootDir = path.resolve(import.meta.dirname, '../../..')
const defaultDbPath = path.resolve(rootDir, 'data/huobao_drama.db')
const sourceDbPath = process.env.HUOBAO_EVAL_SOURCE_DB || process.env.DB_PATH || defaultDbPath
const tempDir = path.join(os.tmpdir(), `huobao-video-prompt-eval-${Date.now()}`)
const evalDbPath = path.join(tempDir, 'video-prompt-eval.db')

process.env.DB_PATH = evalDbPath

const fixtures = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures.json'), 'utf-8')) as Fixture[]

const { db, schema, closeDb } = await import('../../src/db/index.js')
const { now } = await import('../../src/utils/response.js')
const { compileVideoPrompt } = await import('../../src/services/video-prompt-compiler.js')
const { validateReferences } = await import('../../src/services/prompt-reference-validation.js')
const { getTextConfig } = await import('../../src/services/ai.js')

function hashText(value: string, length = 16) {
  return createHash('sha256').update(value).digest('hex').slice(0, length)
}

function extractReferenceTags(prompt: string) {
  const tags = new Set<string>()
  for (const match of String(prompt || '').matchAll(/@([^\s@，,。；;：:、]+)/g)) {
    const tag = String(match[1] || '').trim()
    if (tag) tags.add(`@${tag}`)
  }
  return [...tags]
}

function copyActiveTextConfig() {
  if (!existsSync(sourceDbPath)) {
    throw new Error(`Source DB not found: ${sourceDbPath}`)
  }
  const source = new Database(sourceDbPath, { readonly: true })
  try {
    const row = source.prepare(`
      SELECT *
      FROM ai_service_configs
      WHERE service_type = 'text'
        AND is_active = 1
        AND deleted_at IS NULL
      ORDER BY COALESCE(priority, 0) DESC, id DESC
      LIMIT 1
    `).get() as Record<string, unknown> | undefined

    if (!row) {
      throw new Error(`No active text AI config in ${sourceDbPath}`)
    }

    const ts = now()
    db.insert(schema.aiServiceConfigs).values({
      serviceType: String(row.service_type || 'text'),
      provider: String(row.provider || ''),
      name: String(row.name || 'Eval Text Config'),
      baseUrl: String(row.base_url || ''),
      apiKey: String(row.api_key || ''),
      encryptedApiKey: row.encrypted_api_key ? String(row.encrypted_api_key) : null,
      model: row.model ? String(row.model) : null,
      endpoint: row.endpoint ? String(row.endpoint) : null,
      queryEndpoint: row.query_endpoint ? String(row.query_endpoint) : null,
      priority: Number(row.priority || 0),
      isDefault: Boolean(row.is_default),
      isActive: true,
      settings: row.settings ? String(row.settings) : null,
      createdAt: ts,
      updatedAt: ts,
    }).run()
  } finally {
    source.close()
  }
}

function seedBaseWorld() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Video Prompt Eval Baseline',
    description: 'Synthetic baseline fixtures for video prompt compilation',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: 'Eval Episode',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const storyboardVersionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'eval-v1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const sceneIds = {
    hallway: Number(db.insert(schema.scenes).values({
      dramaId,
      episodeId,
      location: '旧走廊',
      time: '夜',
      prompt: '冷色顶灯，狭窄走廊，门缝漏光',
      imageUrl: 'static/eval/old-hallway.jpg',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid),
    store: Number(db.insert(schema.scenes).values({
      dramaId,
      episodeId,
      location: '便利店雨夜',
      time: '夜',
      prompt: '雨夜玻璃反光，便利店暖色灯箱',
      imageUrl: 'static/eval/rain-store.jpg',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid),
    livingRoom: Number(db.insert(schema.scenes).values({
      dramaId,
      episodeId,
      location: '空客厅',
      time: '夜',
      prompt: '空荡客厅，窗外闪电，冷暖反差',
      imageUrl: 'static/eval/living-room.jpg',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid),
  }

  const characterIds = {
    linYu: Number(db.insert(schema.characters).values({
      dramaId,
      name: '林雨',
      role: '女主',
      description: '二十多岁，疲惫但强撑镇定',
      appearance: '深色风衣，湿发贴脸',
      imageUrl: 'static/eval/lin-yu.jpg',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid),
    guChen: Number(db.insert(schema.characters).values({
      dramaId,
      name: '顾沉',
      role: '男主/对峙对象',
      description: '沉默克制，眼神压抑',
      appearance: '黑色大衣，手背有旧伤',
      imageUrl: 'static/eval/gu-chen.jpg',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid),
  }

  const propIds = {
    oldKey: Number(db.insert(schema.props).values({
      dramaId,
      name: '旧钥匙',
      description: '带划痕的黄铜钥匙',
      imageUrl: 'static/eval/old-key.jpg',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid),
    frame: Number(db.insert(schema.props).values({
      dramaId,
      name: '旧相框',
      description: '玻璃有裂纹的木质相框',
      imageUrl: 'static/eval/old-frame.jpg',
      createdAt: ts,
      updatedAt: ts,
    }).run().lastInsertRowid),
  }

  return { characterIds, dramaId, episodeId, propIds, sceneIds, storyboardVersionId, ts }
}

function sceneForFixture(fixture: Fixture, sceneIds: Record<string, number>) {
  if (/便利店|车窗|雨/.test(fixture.description)) return sceneIds.store
  if (/客厅|相框|闪电/.test(fixture.description)) return sceneIds.livingRoom
  return sceneIds.hallway
}

function charactersForFixture(fixture: Fixture, characterIds: Record<string, number>) {
  const ids = [characterIds.linYu]
  if (/男主|顾沉|反派|两人/.test(fixture.description)) ids.push(characterIds.guChen)
  return ids
}

function propsForFixture(fixture: Fixture, propIds: Record<string, number>) {
  const ids: number[] = []
  if (/钥匙|门锁/.test(fixture.description)) ids.push(propIds.oldKey)
  if (/相框|裂纹/.test(fixture.description)) ids.push(propIds.frame)
  return ids
}

function insertStoryboardFixture(
  fixture: Fixture,
  world: ReturnType<typeof seedBaseWorld>,
  storyboardNumber: number,
) {
  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId: world.episodeId,
    storyboardVersionId: world.storyboardVersionId,
    storyboardNumber,
    sceneId: sceneForFixture(fixture, world.sceneIds),
    title: fixture.id,
    description: fixture.description,
    action: fixture.description,
    result: '情绪压力继续升级',
    dialogue: /对视|争执/.test(fixture.description) ? '无明确台词，保留呼吸与停顿' : '',
    atmosphere: '短剧质感，真实表演，克制但有张力',
    duration: fixture.duration,
    createdAt: world.ts,
    updatedAt: world.ts,
  }).run().lastInsertRowid)

  for (const characterId of charactersForFixture(fixture, world.characterIds)) {
    db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  }
  for (const propId of propsForFixture(fixture, world.propIds)) {
    db.insert(schema.storyboardProps).values({ storyboardId, propId }).run()
  }

  return storyboardId
}

function seedFixtures(fixturesToSeed: Fixture[]): SeededFixture[] {
  copyActiveTextConfig()
  const world = seedBaseWorld()
  let storyboardNumber = 1

  return fixturesToSeed.map((fixture) => {
    if (fixture.target_type === 'storyboard') {
      return {
        ...fixture,
        dramaId: world.dramaId,
        storyboardId: insertStoryboardFixture(fixture, world, storyboardNumber++),
      }
    }

    if (fixture.target_type === 'segment') {
      const firstStoryboardId = insertStoryboardFixture(
        { ...fixture, id: `${fixture.id}-beat-01`, description: `${fixture.description}，第一拍` },
        world,
        storyboardNumber++,
      )
      const secondStoryboardId = insertStoryboardFixture(
        { ...fixture, id: `${fixture.id}-beat-02`, description: `${fixture.description}，第二拍` },
        world,
        storyboardNumber++,
      )
      const segmentId = Number(db.insert(schema.segments).values({
        episodeId: world.episodeId,
        storyboardVersionId: world.storyboardVersionId,
        segmentNumber: storyboardNumber,
        title: fixture.id,
        description: fixture.description,
        duration: fixture.duration,
        status: 'approved',
        createdAt: world.ts,
        updatedAt: world.ts,
      }).run().lastInsertRowid)
      db.insert(schema.segmentStoryboards).values([
        { segmentId, storyboardId: firstStoryboardId, position: 1, createdAt: world.ts },
        { segmentId, storyboardId: secondStoryboardId, position: 2, createdAt: world.ts },
      ]).run()
      return { ...fixture, dramaId: world.dramaId, segmentId }
    }

    const customRepairShotId = Number(db.insert(schema.customRepairShots).values({
      episodeId: world.episodeId,
      storyboardVersionId: world.storyboardVersionId,
      title: fixture.id,
      description: fixture.description,
      duration: fixture.duration,
      referenceMode: 'first_last',
      firstFrameUrl: 'static/eval/repair-first.jpg',
      lastFrameUrl: 'static/eval/repair-last.jpg',
      status: 'approved',
      createdAt: world.ts,
      updatedAt: world.ts,
    }).run().lastInsertRowid)
    return { ...fixture, dramaId: world.dramaId, customRepairShotId }
  })
}

function compileRequestForFixture(fixture: SeededFixture) {
  if (fixture.target_type === 'storyboard') {
    return {
      drama_id: fixture.dramaId,
      target_type: fixture.target_type,
      storyboard_id: fixture.storyboardId,
      duration: fixture.duration,
    }
  }
  if (fixture.target_type === 'segment') {
    return {
      drama_id: fixture.dramaId,
      target_type: fixture.target_type,
      segment_id: fixture.segmentId,
      duration: fixture.duration,
    }
  }
  return {
    drama_id: fixture.dramaId,
    target_type: fixture.target_type,
    custom_repair_shot_id: fixture.customRepairShotId,
    duration: fixture.duration,
    reference_mode: 'first_last',
  }
}

function validationTargetForFixture(fixture: SeededFixture) {
  if (fixture.target_type === 'storyboard') {
    return { type: 'storyboard' as const, storyboardId: fixture.storyboardId! }
  }
  if (fixture.target_type === 'segment') {
    return { type: 'segment' as const, segmentId: fixture.segmentId! }
  }
  return { type: 'custom_shot_repair' as const, customRepairShotId: fixture.customRepairShotId! }
}

function resultPath() {
  const dir = path.join(import.meta.dirname, 'results')
  mkdirSync(dir, { recursive: true })
  return path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`)
}

mkdirSync(tempDir, { recursive: true })

try {
  const seededFixtures = seedFixtures(fixtures)
  const outputPath = resultPath()
  const config = getTextConfig()
  const rows: string[] = []

  for (const fixture of seededFixtures) {
    const result = await compileVideoPrompt(compileRequestForFixture(fixture))
    const validation = validateReferences(result.prompt, validationTargetForFixture(fixture))
    const prompt = result.prompt.trim()
    const tags = extractReferenceTags(prompt)
    rows.push(JSON.stringify({
      fixture_id: fixture.id,
      target_type: fixture.target_type,
      model: config.model,
      skill_hash: result.evidence.skill_version,
      prompt_hash: hashText(prompt),
      prompt_length: prompt.length,
      reference_tags: tags,
      expected_tags: fixture.expected_tags,
      dirty_output: false,
      validation: {
        unknown: validation.unknown,
        ambiguous: validation.ambiguous,
        matched_count: validation.matchedAssets.length,
      },
      prompt_excerpt: prompt.slice(0, 280),
    }))
  }

  writeFileSync(outputPath, `${rows.join('\n')}\n`, 'utf-8')
  console.log(`Wrote ${rows.length} rows to ${outputPath}`)
} finally {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
}
