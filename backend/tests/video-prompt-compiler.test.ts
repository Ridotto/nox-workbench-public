import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-video-prompt-compiler-'))
process.env.DB_PATH = path.join(tempDir, 'video-prompt-compiler.db')
process.env.SKILLS_DIR = path.join(tempDir, 'skills')

const { db, schema, closeDb } = await import('../src/db/index.js')
const { now } = await import('../src/utils/response.js')
const {
  __getVideoPromptCompilerCacheSize_FOR_TESTS,
  __resetVideoPromptCompiler_FOR_TESTS,
  __setVideoPromptCompilerGenerateText_FOR_TESTS,
  __setVideoPromptCompilerTiming_FOR_TESTS,
  assertCleanCompiledPrompt,
  cancelVideoPromptCompile,
  compileVideoPrompt,
  getLatestVideoPromptCompile,
} = await import('../src/services/video-prompt-compiler.js')
const { __setSegmentStoryContextGenerateText_FOR_TESTS } = await import('../src/services/segment-story-context.js')
const promptCompileRoute = (await import('../src/routes/promptCompile.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS()
  __setVideoPromptCompilerTiming_FOR_TESTS()
  __setSegmentStoryContextGenerateText_FOR_TESTS()
  db.delete(schema.videoPromptCompileDiagnostics).run()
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
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
  rmSync(process.env.SKILLS_DIR!, { recursive: true, force: true })
  mkdirSync(path.join(process.env.SKILLS_DIR!, 'video_prompt'), { recursive: true })
  writeFileSync(path.join(process.env.SKILLS_DIR!, 'video_prompt', 'SKILL.md'), `---
name: video prompt
---

# Video Prompt

使用中文输出可直接给视频模型执行的提示词。`, 'utf-8')
})

function assertCompileError(error: unknown, code: string) {
  assert.equal((error as any)?.code || (error as Error).message, code)
}

function insertReferenceFixture() {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Video Prompt Compiler',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Stub Text',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    scriptContent: '林雨停在旧走廊门前，握紧旧钥匙，继续向门缝靠近并准备开门。',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧走廊',
    time: '夜',
    prompt: '冷色顶灯',
    imageUrl: 'static/images/hallway.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    imageUrl: 'static/images/linyu.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const propId = Number(db.insert(schema.props).values({
    dramaId,
    name: '旧钥匙',
    imageUrl: 'static/images/key.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const leftNecklaceId = Number(db.insert(schema.props).values({
    dramaId,
    name: '项链（左）',
    imageUrl: 'static/images/necklace-left.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const rightNecklaceId = Number(db.insert(schema.props).values({
    dramaId,
    name: '项链（右）',
    imageUrl: 'static/images/necklace-right.jpg',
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
    description: '林雨停在旧走廊门前',
    action: '她握紧旧钥匙',
    duration: 5,
    videoPrompt: '历史旧提示应进入编译输入',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const secondStoryboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: versionId,
    storyboardNumber: 2,
    sceneId,
    title: '门前掏卡',
    description: '林雨继续向门缝靠近',
    action: '她抬手贴近门锁',
    soundEffect: '钥匙碰到金属门锁的轻响',
    duration: 4,
    videoPrompt: '第二镜头旧提示也应进入片段编译输入',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  db.insert(schema.storyboardProps).values([
    { storyboardId, propId },
    { storyboardId, propId: leftNecklaceId },
    { storyboardId, propId: rightNecklaceId },
    { storyboardId: secondStoryboardId, propId },
  ]).run()

  const segmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: versionId,
    segmentNumber: 1,
    title: '走廊逼近',
    description: '两个镜头组成一次逼近',
    storyContext: '林雨已经在旧走廊停步，这一段是她逼近门锁并准备进入的前奏，结束后会接到真正的开门动作。',
    duration: 9,
    status: 'approved',
    videoPrompt: '旧片段提示应进入编译输入',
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
    description: '手指按下门把手',
    duration: 5,
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  return { customRepairShotId, dramaId, episodeId, sceneId, segmentId, storyboardId, versionId }
}

function insertHannahReferenceFixture() {
  const fixture = insertReferenceFixture()
  const ts = now()
  const hannahId = Number(db.insert(schema.characters).values({
    dramaId: fixture.dramaId,
    name: 'Hannah',
    imageUrl: 'static/images/hannah.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const [link] = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, fixture.segmentId))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  db.insert(schema.storyboardCharacters).values({
    storyboardId: link.storyboardId,
    characterId: hannahId,
  }).run()
  return fixture
}

test('assertCleanCompiledPrompt separates long prompts from dirty outputs', () => {
  assert.equal(assertCleanCompiledPrompt('  风格：写实短剧  '), '风格：写实短剧')
  assert.equal(assertCleanCompiledPrompt('x'.repeat(5001)), 'x'.repeat(5001))
  assert.throws(() => assertCleanCompiledPrompt(''), /llm_empty_output/)
  assert.throws(
    () => assertCleanCompiledPrompt('x'.repeat(20001)),
    (error) => {
      assertCompileError(error, 'llm_output_too_long')
      return true
    },
  )
  assert.throws(() => assertCleanCompiledPrompt('Sorry, as an AI, I cannot help.'), /llm_dirty_output/)
  assert.throws(() => assertCleanCompiledPrompt('画面：<location>旧走廊</location>，<role>林雨</role>停步。'), /llm_dirty_output/)
  assert.throws(() => assertCleanCompiledPrompt('0-3秒：林雨停步。<n>3-5秒：她抬头。'), /llm_dirty_output/)
})

test('compiles storyboard, segment and custom repair targets with compile evidence', async () => {
  const { customRepairShotId, dramaId, segmentId, storyboardId } = insertReferenceFixture()
  const generatedPrompts: string[] = []
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    generatedPrompts.push(prompt)
    return '风格：写实短剧\n\n镜头 1：\n时长：5秒\n画面：@林雨 在 @旧走廊 握住 @旧钥匙。\n对白：无\n音效：低频环境声'
  })

  const storyboard = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  const segment = await compileVideoPrompt({ drama_id: dramaId, target_type: 'segment', segment_id: segmentId })
  const repair = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'custom_shot_repair',
    custom_repair_shot_id: customRepairShotId,
  })

  assert.match(storyboard.prompt, /无字幕/)
  assert.equal(storyboard.evidence.schema_version, 'routea_video_prompt_compile_v2')
  assert.equal(storyboard.evidence.target_type, 'storyboard')
  assert.equal(storyboard.evidence.target_id, storyboardId)
  assert.equal(storyboard.evidence.model, 'stub-text')
  assert.equal(segment.evidence.target_type, 'segment')
  assert.equal(repair.evidence.target_type, 'custom_shot_repair')
  assert.equal(generatedPrompts.length, 3)
  assert.doesNotMatch(generatedPrompts[0], /历史旧提示应进入编译输入/)
  assert.doesNotMatch(generatedPrompts[1], /旧片段提示应进入编译输入/)
  assert.doesNotMatch(generatedPrompts[1], /第二镜头旧提示也应进入片段编译输入/)
  assert.match(generatedPrompts[1], /林雨继续向门缝靠近/)
  assert.match(generatedPrompts[1], /钥匙碰到金属门锁的轻响/)
  assert.match(generatedPrompts[1], /【剧情上下文】/)
  assert.match(generatedPrompts[1], /【拍摄单】/)

  const latest = getLatestVideoPromptCompile({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(latest.status, 'completed')
  assert.equal(latest.result?.prompt, storyboard.prompt)
})

test('compile prompt excludes episode fallback assets from its generation reference pool', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const ts = now()
  const unboundPropId = Number(db.insert(schema.props).values({
    dramaId,
    name: '门卡',
    imageUrl: 'static/images/access-card.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  db.insert(schema.episodeProps).values({
    episodeId: storyboard.episodeId,
    propId: unboundPropId,
    createdAt: ts,
  }).run()
  let compilerInput = ''
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    compilerInput = prompt
    return '风格：写实短剧\n\n镜头 1：\n画面：林雨 在 旧走廊 握住 旧钥匙，门卡留在旁白比喻里。'
  })

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.doesNotMatch(compilerInput, /【可用资产引用】/)
  assert.doesNotMatch(compilerInput, /@林雨（character）/)
  assert.doesNotMatch(compilerInput, /@旧走廊（scene）/)
  assert.doesNotMatch(compilerInput, /@旧钥匙（prop）/)
  assert.doesNotMatch(compilerInput, /门卡/)
  assert.match(result.prompt, /@林雨 在 @旧走廊（夜） 握住 @旧钥匙/)
  assert.match(result.prompt, /门卡留在旁白比喻里/)
  assert.doesNotMatch(result.prompt, /@门卡/)
})

test('prefixes known bare asset names in AI-generated prompt only once', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：林雨 在 旧走廊 握住 旧钥匙，旁边的普通门框保持不变。'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.match(result.prompt, /@林雨 在 @旧走廊（夜） 握住 @旧钥匙/)
  assert.match(result.prompt, /普通门框/)
  assert.doesNotMatch(result.prompt, /@@/)
})

test('from scratch preserves bound image references when model localizes the name', async () => {
  const { dramaId, segmentId } = insertHannahReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：汉娜跟随林雨穿过旧走廊，握住旧钥匙。'
  ))

  const result = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'segment',
    segment_id: segmentId,
    mode: 'from_scratch',
  })

  assert.match(result.prompt, /参考图：@Hannah/)
  assert.match(result.prompt, /汉娜跟随@林雨 穿过@旧走廊（夜），握住@旧钥匙/)
})

test('optimize preserves references present in the input prompt even when model drops them', async () => {
  const { dramaId, segmentId } = insertHannahReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：汉娜跟随林雨穿过旧走廊，握住旧钥匙。'
  ))

  const result = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'segment',
    segment_id: segmentId,
    mode: 'optimize',
    current_prompt: '画面：@Hannah 跟随 @林雨 穿过 @旧走廊，握住 @旧钥匙。',
  })

  assert.match(result.prompt, /参考图：@Hannah/)
  assert.match(result.prompt, /@林雨/)
  assert.match(result.prompt, /@旧走廊/)
  assert.match(result.prompt, /@旧钥匙/)
})

test('optimize does not re-add a bound reference removed from the input prompt', async () => {
  const { dramaId, segmentId } = insertHannahReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：林雨穿过旧走廊，握住旧钥匙。'
  ))

  const result = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'segment',
    segment_id: segmentId,
    mode: 'optimize',
    current_prompt: '画面：@林雨 穿过 @旧走廊，握住 @旧钥匙。',
  })

  assert.doesNotMatch(result.prompt, /@Hannah/)
  assert.match(result.prompt, /@林雨 穿过@旧走廊（夜），握住@旧钥匙/)
})

test('does not auto-prefix unbound episode fallback assets for storyboard target', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const ts = now()
  const [storyboard] = db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.id, storyboardId))
    .all()
  const unboundPropId = Number(db.insert(schema.props).values({
    dramaId,
    name: '门卡',
    imageUrl: 'static/images/access-card.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeProps).values({
    episodeId: storyboard.episodeId,
    propId: unboundPropId,
    createdAt: ts,
  }).run()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：林雨 在 旧走廊 握住 旧钥匙，门卡没有出现在画面中。'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.match(result.prompt, /@林雨 在 @旧走廊（夜） 握住 @旧钥匙/)
  assert.match(result.prompt, /门卡没有出现在画面中/)
  assert.doesNotMatch(result.prompt, /@门卡/)
})

test('keeps bound missing-image assets as plain text without auto @ tags', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const ts = now()
  const missingPropId = Number(db.insert(schema.props).values({
    dramaId,
    name: '黑色手套',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.storyboardProps).values({ storyboardId, propId: missingPropId }).run()
  let compilerInput = ''
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    compilerInput = prompt
    return '风格：写实短剧\n\n镜头 1：\n画面：林雨 在 旧走廊 握住 旧钥匙，黑色手套从门缝伸入。'
  })

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.doesNotMatch(compilerInput, /@黑色手套/)
  assert.match(result.prompt, /黑色手套从门缝伸入/)
  assert.doesNotMatch(result.prompt, /@黑色手套/)
})

test('strips generated @ tags for missing-image bound assets', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const ts = now()
  const missingPropId = Number(db.insert(schema.props).values({
    dramaId,
    name: '黑色手套',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.storyboardProps).values({ storyboardId, propId: missingPropId }).run()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：@林雨 在 @旧走廊 握住 @旧钥匙，@黑色手套 从门缝伸入。'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.match(result.prompt, /@林雨 在 @旧走廊（夜） 握住 @旧钥匙/)
  assert.match(result.prompt, /黑色手套 从门缝伸入/)
  assert.doesNotMatch(result.prompt, /@黑色手套/)
})

test('strips generated reference blocks and avoids auto-prefixing dialogue lines', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => [
    '参考：@林雨 控制林雨身份；@旧钥匙 控制旧钥匙状态',
    '全局要求：写实短剧',
    '画面：林雨 在 旧走廊 握住 旧钥匙。',
    '台词1（林雨，惊呼）：林雨！',
  ].join('\n'))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.doesNotMatch(result.prompt, /^参考：/)
  assert.match(result.prompt, /画面：@林雨 在 @旧走廊（夜） 握住 @旧钥匙。/)
  assert.match(result.prompt, /台词1（林雨，惊呼）：林雨！/)
  assert.doesNotMatch(result.prompt, /台词1（@林雨/)
  assert.doesNotMatch(result.prompt, /：@林雨！/)
})

test('adds only missing negative guards to existing global requirement line', async () => {
  const { dramaId, segmentId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => [
    '全局要求: no subtitles, no captions, no watermark, no UI text',
    '',
    '画面（0-3秒）：林雨 在 旧走廊 握住 旧钥匙。',
  ].join('\n'))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'segment', segment_id: segmentId })
  const globalRequirementLines = result.prompt.split('\n').filter(line => /^全局要求\s*[:：]/.test(line.trim()))

  assert.equal(globalRequirementLines.length, 1)
  assert.match(globalRequirementLines[0], /no logo/)
  assert.match(globalRequirementLines[0], /no subtitles/)
  assert.doesNotMatch(result.prompt, /全局要求：无字幕，无水印，无logo，无UI文字。/)
})

test('prefixes bare asset names for segment target within its linked shot pool', async () => {
  const { dramaId, segmentId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：林雨 穿过 旧走廊，握住 旧钥匙，门卡没有出现。'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'segment', segment_id: segmentId })

  assert.match(result.prompt, /@林雨 穿过 @旧走廊（夜），握住 @旧钥匙/)
  assert.match(result.prompt, /门卡没有出现/)
  assert.doesNotMatch(result.prompt, /@门卡/)
})

test('segment compile normalizes mixed scene aliases before final validation', async () => {
  const { dramaId, sceneId, segmentId } = insertReferenceFixture()
  db.update(schema.scenes)
    .set({
      location: '林晚的旧书店(内部)',
      time: '夜晚，暴雨天气',
      imageUrl: 'static/images/bookstore-night.jpg',
      updatedAt: now(),
    })
    .where(eq(schema.scenes.id, sceneId))
    .run()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：全景书店@林晚的旧书店(@林晚的旧书店(内部)) 中，林雨握住旧钥匙。'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'segment', segment_id: segmentId })

  assert.match(result.prompt, /@林晚的旧书店\(内部\)（夜晚，暴雨天气） 中/)
  assert.doesNotMatch(result.prompt, /@林晚的旧书店\(@林晚的旧书店/)
})

test('optimize mode reads current prompt and uses a separate cache key', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const prompts: string[] = []
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    prompts.push(prompt)
    calls += 1
    return `画面：@林雨 握住 @旧钥匙。版本${calls}`
  })

  const fresh = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'storyboard',
    storyboard_id: storyboardId,
    mode: 'from_scratch',
  })
  const optimized = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'storyboard',
    storyboard_id: storyboardId,
    mode: 'optimize',
    current_prompt: '当前Prompt：保留旧走廊压迫感，但让动作更明确。',
  })

  assert.equal(calls, 2)
  assert.match(prompts[1], /【当前Prompt】/)
  assert.match(prompts[1], /保留旧走廊压迫感/)
  assert.notEqual(fresh.prompt, optimized.prompt)
})

test('optimize mode rejects missing current prompt even when saved prompt exists', async () => {
  const { dramaId, storyboardId, segmentId } = insertReferenceFixture()

  await assert.rejects(
    compileVideoPrompt({
      drama_id: dramaId,
      target_type: 'storyboard',
      storyboard_id: storyboardId,
      mode: 'optimize',
    }),
    (error) => {
      assertCompileError(error, 'current_prompt_required')
      return true
    },
  )

  await assert.rejects(
    compileVideoPrompt({
      drama_id: dramaId,
      target_type: 'segment',
      segment_id: segmentId,
      mode: 'optimize',
    }),
    (error) => {
      assertCompileError(error, 'current_prompt_required')
      return true
    },
  )
})

test('segment compile fills missing story context before prompt compile', async () => {
  const { dramaId, segmentId } = insertReferenceFixture()
  db.update(schema.segments)
    .set({ storyContext: null, updatedAt: now() })
    .where(eq(schema.segments.id, segmentId))
    .run()

  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => '林雨刚刚停在门前，这一段是她靠近门锁并准备进入的过渡。')
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    assert.match(prompt, /林雨刚刚停在门前/)
    return '风格：写实短剧\n\n镜头 1：\n画面：林雨握住旧钥匙。\n对白：无\n音效：低频环境声'
  })

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'segment', segment_id: segmentId })
  assert.match(result.prompt, /无字幕/)
  const [segment] = db.select().from(schema.segments).where(eq(schema.segments.id, segmentId)).all()
  assert.equal(segment.storyContext, '林雨刚刚停在门前，这一段是她靠近门锁并准备进入的过渡。')
})

test('dialogue preservation allows wrapper changes and repairs rewritten body', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  db.update(schema.storyboards)
    .set({
      dialogue: '林雨（压低声音）：Don’t move.\n旁白：Stay hidden.',
      updatedAt: now(),
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  let firstCompilerInput = ''
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    firstCompilerInput = prompt
    return [
      '画面：@林雨 停在 @旧走廊 门前。',
      '台词1（林雨，压低声音）：Don’t move.',
      '画外音1（旁白，冷静）：Stay hidden.',
    ].join('\n')
  })

  const passed = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'storyboard',
    storyboard_id: storyboardId,
  })
  assert.match(firstCompilerInput, /【必须逐字保留的原文对白】/)
  assert.match(firstCompilerInput, /D1 \/ 林雨（压低声音）: Don’t move\./)
  assert.match(firstCompilerInput, /D2 \/ 旁白: Stay hidden\./)
  assert.match(passed.prompt, /Don’t move\./)
  assert.match(passed.prompt, /Stay hidden\./)

  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => [
    '画面：@林雨 停在 @旧走廊 门前。',
    '台词1（林雨，压低声音）：不要动。',
    '画外音1（旁白，冷静）：继续躲着。',
  ].join('\n'))

  const repaired = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'storyboard',
    storyboard_id: storyboardId,
  })
  assert.match(repaired.prompt, /【原文对白补充】/)
  assert.match(repaired.prompt, /台词补充1（林雨（压低声音），原文）：Don’t move\./)
  assert.match(repaired.prompt, /台词补充2（旁白，原文）：Stay hidden\./)
})

test('segment compile repairs missing original dialogue from shot sheet', async () => {
  const { dramaId, segmentId } = insertReferenceFixture()
  const links = db.select().from(schema.segmentStoryboards)
    .where(eq(schema.segmentStoryboards.segmentId, segmentId))
    .orderBy(schema.segmentStoryboards.position)
    .all()
  db.update(schema.storyboards)
    .set({
      dialogue: 'Hannah: Father, I’m not ready for this.',
      updatedAt: now(),
    })
    .where(eq(schema.storyboards.id, links[0].storyboardId))
    .run()
  db.update(schema.storyboards)
    .set({
      dialogue: 'King Arthur: It is the access to our nuclear weapons. I don’t have much time, Hannah.',
      updatedAt: now(),
    })
    .where(eq(schema.storyboards.id, links[1].storyboardId))
    .run()

  let compilerInput = ''
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    compilerInput = prompt
    return [
      '风格：写实短剧',
      '镜头1：Hannah抱紧红钥匙，向父亲说自己还没有准备好。',
      '镜头2：King Arthur催促她接过钥匙，强调时间紧迫。',
    ].join('\n')
  })

  const result = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'segment',
    segment_id: segmentId,
  })

  assert.match(compilerInput, /【必须逐字保留的原文对白】/)
  assert.match(compilerInput, /D1 \/ Hannah: Father, I’m not ready for this\./)
  assert.match(compilerInput, /D2 \/ King Arthur: It is the access to our nuclear weapons\./)
  assert.match(result.prompt, /【原文对白补充】/)
  assert.match(result.prompt, /Father, I’m not ready for this\./)
  assert.match(result.prompt, /It is the access to our nuclear weapons\. I don’t have much time, Hannah\./)
})

test('prefixes only allowed names for custom repair target', async () => {
  const { customRepairShotId, dramaId } = insertReferenceFixture()
  const ts = now()
  db.insert(schema.assets).values({
    dramaId,
    name: '补拍手势参考',
    category: 'custom_reference',
    type: 'image',
    localPath: 'static/images/repair-hand.jpg',
    storyboardNum: customRepairShotId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：林雨 参考 补拍手势参考 按下门把手，别集袖口不出现在画面中。'
  ))

  const result = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'custom_shot_repair',
    custom_repair_shot_id: customRepairShotId,
  })

  assert.match(result.prompt, /@林雨 参考 @补拍手势参考 按下门把手/)
  assert.match(result.prompt, /别集袖口不出现在画面中/)
  assert.doesNotMatch(result.prompt, /@别集袖口/)
})

test('prefixes English multi-word and hash asset names from AI output', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const ts = now()
  const englishCharacterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: 'HANNAH',
    imageUrl: 'static/images/hannah.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const guardCharacterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: 'ROYAL GUARD#1',
    imageUrl: 'static/images/guard-1.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const redKeyId = Number(db.insert(schema.props).values({
    dramaId,
    name: 'RED KEY',
    imageUrl: 'static/images/red-key.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.storyboardCharacters).values([
    { storyboardId, characterId: englishCharacterId },
    { storyboardId, characterId: guardCharacterId },
  ]).run()
  db.insert(schema.storyboardProps).values({ storyboardId, propId: redKeyId }).run()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：hannah grips RED KEY while ROYAL GUARD#1 watches; UNKNOWN SOLDIER stays outside.'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.match(result.prompt, /@HANNAH grips @RED KEY while @ROYAL GUARD#1 watches/)
  assert.match(result.prompt, /UNKNOWN SOLDIER/)
})

test('does not double-prefix references already written with @', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：@林雨 在 @旧走廊 握住 旧钥匙。'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.match(result.prompt, /@林雨 在 @旧走廊（夜） 握住 @旧钥匙/)
  assert.doesNotMatch(result.prompt, /@@/)
})

test('repairs LLM @references glued to Chinese action text before validation', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => (
    '风格：写实短剧\n\n镜头 1：\n画面：@林雨的脸靠近镜头，@旧钥匙被握紧，@旧走廊中灯光压低。'
  ))

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.match(result.prompt, /@林雨 的脸靠近镜头/)
  assert.match(result.prompt, /@旧钥匙 被握紧/)
  assert.match(result.prompt, /@旧走廊（夜） 中灯光压低/)
})

test('compile prompt refuses failed storyboard stage before calling the text model', async () => {
  const { dramaId, storyboardId, episodeId, versionId } = insertReferenceFixture()
  db.insert(schema.episodeStageRuns).values({
    episodeId,
    stageType: 'storyboard',
    status: 'failed',
    inputSnapshot: JSON.stringify({ storyboard_version_id: versionId }),
    errorMessage: 'AI 分镜拆解场景绑定明显不足',
    verificationStatus: 'failed',
    createdAt: now(),
    updatedAt: now(),
  }).run()
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 在 @旧走廊 握住 @旧钥匙。'
  })

  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    /场景绑定明显不足|分镜拆解/,
  )
  assert.equal(calls, 0)
})

test('compiler input tells the model to keep disambiguating reference suffixes', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  let compileInput = ''
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    compileInput = prompt
    return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 在 @旧走廊 握住 @项链（左）。'
  })

  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  assert.match(compileInput, /完整引用名/)
  assert.match(compileInput, /不要.*简写/)
})

test('rejects unknown and ambiguous references after LLM output', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => '风格：写实\n\n镜头 1：\n画面：@不存在 进入画面。')

  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'unknown_references')
      return true
    },
  )

  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => '风格：写实\n\n镜头 1：\n画面：@项链 被镜头捕捉。')

  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'ambiguous_references')
      return true
    },
  )
})

test('locks explicit placeholder inputs before calling the text model', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  db.update(schema.storyboards)
    .set({ description: '镜头描述 {{待补}}', updatedAt: now() })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    return '风格：写实'
  })

  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'placeholder_locked')
      return true
    },
  )
  assert.equal(calls, 0)
})

test('placeholder guard only scans creative fields and ignores loose TODO text', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  db.update(schema.storyboards)
    .set({
      description: 'TODO 待确定妆容，但不是机器占位符',
      videoPrompt: '{{历史旧提示不应参与检测}}',
      updatedAt: now(),
    })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。'
  })

  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(calls, 1)
})

test('maps empty, dirty and provider failures to stable error codes', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()

  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => '')
  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'llm_empty_output')
      return true
    },
  )

  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => '我不能帮助生成这个视频。')
  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'llm_dirty_output')
      return true
    },
  )

  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    throw new Error('upstream down')
  })
  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'llm_call_failed')
      return true
    },
  )
})

test('persists bounded diagnostics for dirty prompt compile output', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const dirtyOutput = `画面：<location>${'旧走廊'.repeat(240)}</location>，<role>林雨</role>停步。`

  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => dirtyOutput)
  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'llm_dirty_output')
      return true
    },
  )

  const rows = db.select().from(schema.videoPromptCompileDiagnostics).all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].dramaId, dramaId)
  assert.equal(rows[0].targetType, 'storyboard')
  assert.equal(rows[0].targetId, storyboardId)
  assert.equal(rows[0].storyboardId, storyboardId)
  assert.equal(rows[0].segmentId, null)
  assert.equal(rows[0].errorCode, 'llm_dirty_output')
  assert.equal(rows[0].reason, 'xml_or_html_tag')
  assert.equal(rows[0].stage, 'raw_model_output')
  assert.equal(rows[0].outputLength, dirtyOutput.length)
  assert.ok(String(rows[0].outputHash || '').length > 0)
  assert.ok(String(rows[0].outputHead || '').includes('<location>'))
  assert.ok(String(rows[0].outputTail || '').includes('</location>'))
  assert.ok(String(rows[0].outputHead || '').length <= 500)
  assert.ok(String(rows[0].outputTail || '').length <= 500)
  assert.ok(Number(rows[0].inputChars || 0) > 0)
  assert.equal(rows[0].model, 'stub-text')
  assert.ok(rows[0].createdAt)
})

test('coalesces identical pending requests and supports cancellation', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ abortSignal }) => {
    calls += 1
    await delay(50, undefined, { signal: abortSignal })
    return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。'
  })

  const first = compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  const second = compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  const [a, b] = await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.equal(a.prompt, b.prompt)

  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ abortSignal }) => {
    calls += 1
    await delay(5_000, undefined, { signal: abortSignal })
    return '风格：不会返回'
  })
  const pending = compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(getLatestVideoPromptCompile({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }).status, 'pending')
  const cancelResult = cancelVideoPromptCompile({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(cancelResult.cancelled, true)
  await assert.rejects(pending, (error) => {
    assertCompileError(error, 'compile_cancelled')
    return true
  })
})

test('reuses completed cache until TTL expires', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  let currentNow = 1000
  let calls = 0
  __setVideoPromptCompilerTiming_FOR_TESTS({ ttlMs: 100, now: () => currentNow })
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    return `风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。版本${calls}`
  })

  const first = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  const cached = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(calls, 1)
  assert.equal(cached.prompt, first.prompt)

  currentNow += 101
  const refreshed = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(calls, 2)
  assert.notEqual(refreshed.prompt, first.prompt)
})

test('separates compile cache and latest by selected text config', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  const ts = now()
  const selectedTextConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Selected Text',
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'stub-key-2',
    model: JSON.stringify(['selected-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const seenConfigIds: Array<number | null | undefined> = []
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ textConfig }) => {
    seenConfigIds.push(textConfig?.id)
    return `风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。配置${seenConfigIds.length}`
  })

  const defaultResult = await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  const selectedResult = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'storyboard',
    storyboard_id: storyboardId,
    text_config_id: selectedTextConfigId,
  })
  const selectedCached = await compileVideoPrompt({
    drama_id: dramaId,
    target_type: 'storyboard',
    storyboard_id: storyboardId,
    text_config_id: selectedTextConfigId,
  })

  assert.equal(seenConfigIds.length, 2)
  assert.equal(seenConfigIds[1], selectedTextConfigId)
  assert.notEqual(selectedResult.prompt, defaultResult.prompt)
  assert.equal(selectedCached.prompt, selectedResult.prompt)
  assert.equal(__getVideoPromptCompilerCacheSize_FOR_TESTS(), 2)
  assert.equal(getLatestVideoPromptCompile({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }).status, 'idle')
  assert.equal(getLatestVideoPromptCompile({
    drama_id: dramaId,
    target_type: 'storyboard',
    storyboard_id: storyboardId,
    text_config_id: selectedTextConfigId,
  }).status, 'completed')
})

test('invalidates cache when structured target fields change', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    return `风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。版本${calls}`
  })

  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(calls, 1)

  db.update(schema.storyboards)
    .set({ action: '她把旧钥匙藏进袖口', updatedAt: now() })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(calls, 2)
})

test('cache key changes when text output settings change', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    return `风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。版本${calls}`
  })

  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(calls, 1)

  db.update(schema.aiServiceConfigs)
    .set({ settings: JSON.stringify({ protocol: 'openai', temperature: 0.8 }), updatedAt: now() })
    .where(eq(schema.aiServiceConfigs.serviceType, 'text'))
    .run()
  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(calls, 2)
})

test('compile timeout fails pending jobs even if provider ignores abort', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerTiming_FOR_TESTS({ compileTimeoutMs: 20 })
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    await delay(200)
    return '风格：太晚了'
  })

  await assert.rejects(
    compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId }),
    (error) => {
      assertCompileError(error, 'compile_timeout')
      return true
    },
  )
  const latest = getLatestVideoPromptCompile({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(latest.status, 'failed')
  assert.equal(latest.errorCode, 'compile_timeout')
})

test('segment compile evidence records story context and prompt compile timings', async () => {
  const { dramaId, segmentId } = insertReferenceFixture()
  let currentTime = 1_000
  __setVideoPromptCompilerTiming_FOR_TESTS({ now: () => currentTime })
  db.update(schema.segments)
    .set({ storyContext: null, updatedAt: now() })
    .where(eq(schema.segments.id, segmentId))
    .run()
  __setSegmentStoryContextGenerateText_FOR_TESTS(async () => {
    currentTime += 25
    return '林雨已经在旧走廊停步，这一段是她逼近门锁并准备进入的前奏，结束后会接到真正的开门动作。'
  })
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ prompt }) => {
    assert.ok(prompt.length > 0)
    currentTime += 40
    return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 在 @旧走廊 握住 @旧钥匙。'
  })

  const result = await compileVideoPrompt({ drama_id: dramaId, target_type: 'segment', segment_id: segmentId })

  assert.equal(result.evidence.timing_ms?.story_context, 25)
  assert.equal(result.evidence.timing_ms?.prompt_compile, 40)
  assert.equal(result.evidence.timing_ms?.total, 65)
  assert.ok((result.evidence.input_chars || 0) > 0)
})

test('latest returns failed for invalid current target instead of stale cache', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。')
  await compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })

  db.update(schema.storyboards)
    .set({ deletedAt: now(), updatedAt: now() })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  const latest = getLatestVideoPromptCompile({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(latest.status, 'failed')
  assert.equal(latest.errorCode, 'target_not_found')
})

test('cancelled old job cannot delete a newer pending job for same target', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  let releaseFirst: (() => void) | null = null
  let releaseSecond: (() => void) | null = null
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    if (calls === 1) {
      await new Promise<void>(resolve => { releaseFirst = resolve })
      return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。旧任务'
    }
    await new Promise<void>(resolve => { releaseSecond = resolve })
    return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。新任务'
  })

  const oldJob = compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  await delay(10)
  db.update(schema.storyboards)
    .set({ action: '她把旧钥匙递给镜头', updatedAt: now() })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  const newJob = compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  await delay(10)
  releaseFirst?.()

  await assert.rejects(oldJob, (error) => {
    assertCompileError(error, 'compile_cancelled')
    return true
  })
  const latest = getLatestVideoPromptCompile({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  assert.equal(latest.status, 'pending')
  releaseSecond?.()
  const completed = await newJob
  assert.match(completed.prompt, /新任务/)
})

test('superseded pending job is removed from compile cache after it settles', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  let releaseFirst: (() => void) | null = null
  let releaseSecond: (() => void) | null = null
  let calls = 0
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => {
    calls += 1
    if (calls === 1) {
      await new Promise<void>(resolve => { releaseFirst = resolve })
      return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。旧任务'
    }
    await new Promise<void>(resolve => { releaseSecond = resolve })
    return '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。新任务'
  })

  const oldJob = compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  await delay(10)
  db.update(schema.storyboards)
    .set({ action: '她把旧钥匙递给镜头', updatedAt: now() })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()
  const newJob = compileVideoPrompt({ drama_id: dramaId, target_type: 'storyboard', storyboard_id: storyboardId })
  await delay(10)
  assert.equal(__getVideoPromptCompilerCacheSize_FOR_TESTS(), 2)

  releaseFirst?.()
  await assert.rejects(oldJob, (error) => {
    assertCompileError(error, 'compile_cancelled')
    return true
  })
  assert.equal(__getVideoPromptCompilerCacheSize_FOR_TESTS(), 1)

  releaseSecond?.()
  await newJob
  assert.equal(__getVideoPromptCompilerCacheSize_FOR_TESTS(), 1)
})

test('prompt compile route exposes compile, latest and cancel endpoints', async () => {
  const { dramaId, storyboardId } = insertReferenceFixture()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async () => '风格：写实短剧\n\n镜头 1：\n画面：@林雨 握住 @旧钥匙。')

  const compileResponse = await promptCompileRoute.request('/compile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      target_type: 'storyboard',
      storyboard_id: storyboardId,
    }),
  })
  assert.equal(compileResponse.status, 200)
  const compileBody = await compileResponse.json() as any
  assert.equal(compileBody.data.evidence.target_type, 'storyboard')

  const latestResponse = await promptCompileRoute.request(
    `/compile/latest?drama_id=${dramaId}&target_type=storyboard&storyboard_id=${storyboardId}`,
  )
  assert.equal(latestResponse.status, 200)
  const latestBody = await latestResponse.json() as any
  assert.equal(latestBody.data.status, 'completed')

  __resetVideoPromptCompiler_FOR_TESTS()
  __setVideoPromptCompilerGenerateText_FOR_TESTS(async ({ abortSignal }) => {
    await delay(5_000, undefined, { signal: abortSignal })
    return '风格：不会返回'
  })
  const pending = promptCompileRoute.request('/compile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: dramaId,
      target_type: 'storyboard',
      storyboard_id: storyboardId,
    }),
  })
  await delay(10)
  const cancelResponse = await promptCompileRoute.request(
    `/compile?drama_id=${dramaId}&target_type=storyboard&storyboard_id=${storyboardId}`,
    { method: 'DELETE' },
  )
  assert.equal(cancelResponse.status, 200)
  const cancelBody = await cancelResponse.json() as any
  assert.equal(cancelBody.data.cancelled, true)
  const pendingResponse = await pending
  assert.equal(pendingResponse.status, 400)
  const pendingBody = await pendingResponse.json() as any
  assert.equal(pendingBody.error_code, 'compile_cancelled')
})
