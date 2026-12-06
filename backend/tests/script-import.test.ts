import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-script-import-'))
process.env.DB_PATH = path.join(tempDir, 'script-import.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  IMPORTED_SCRIPT_MAX_BYTES,
  __buildEpisodeSplitterSystemPrompt_FOR_TESTS,
  __setApplySplitWriteHook_FOR_TESTS,
  analyzeAndPersistSplitPreview,
  applySplitPreviewToDrama,
  buildEpisodeSplitLanguageInstruction,
  buildSplitPreviewFromBoundaryPayload,
  detectExplicitEpisodeSegments,
  extractFdxTextFromBuffer,
  extractPdfTextFromBuffer,
  extractPdfTextFromFile,
  formatEpisodeSplitAIError,
  generateSplitPreview,
  persistImportedScriptFile,
  resolveEpisodeSplitMaxTokens,
} = await import('../src/services/script-import.js')
const { now } = await import('../src/utils/response.js')
const dramasRoute = (await import('../src/routes/dramas.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  __setApplySplitWriteHook_FOR_TESTS()
  db.delete(schema.assets).run()
  db.delete(schema.promptReferences).run()
  db.delete(schema.videoComposes).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.customRepairShots).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.episodes).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.dramas).run()
})

function seedDrama(totalEpisodes = 1) {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '整剧导入测试',
    status: 'draft',
    totalEpisodes,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)
  const episodeIds: number[] = []
  for (let i = 1; i <= totalEpisodes; i++) {
    const episodeRes = db.insert(schema.episodes).values({
      dramaId,
      episodeNumber: i,
      title: `第${i}集`,
      status: 'draft',
      createdAt: ts,
      updatedAt: ts,
    }).run()
    episodeIds.push(Number(episodeRes.lastInsertRowid))
  }
  return { dramaId, episodeIds }
}

test('episode splitter system prompt injects skill guidance without violating boundary-only output contract', () => {
  const systemPrompt = __buildEpisodeSplitterSystemPrompt_FOR_TESTS('zh')

  assert.match(systemPrompt, /## Skill: episode_splitter/)
  assert.doesNotMatch(systemPrompt, /AIYOU|Huobao|原文直迁|来源：|绑定|接口边界|\/Users\/jiakun/)
  assert.match(systemPrompt, /只判断分集边界，不生成正文/)
  assert.match(systemPrompt, /只能返回每集 `title`、`summary`、`start_quote`、`end_quote`/)
  assert.match(systemPrompt, /禁止返回 raw_content/)
  assert.match(systemPrompt, /正文将由系统根据 start_quote\/end_quote 从导入原文中切出/)
  assert.doesNotMatch(systemPrompt, /输出逐集原始内容/)
  assert.doesNotMatch(systemPrompt, /每集内容能独立成为后续 `script_rewriter` 的输入/)
})

test('detectExplicitEpisodeSegments parses sequential Chinese episode markers', () => {
  const text = [
    '第1集',
    '林雨发现父亲留下的线索。',
    '',
    '第2集',
    '阿峰现身，逼近真相。',
  ].join('\n')

  const detected = detectExplicitEpisodeSegments(text)

  assert.ok(detected)
  assert.equal(detected?.source_mode, 'explicit')
  assert.equal(detected?.detected_episode_count, 2)
  assert.equal(detected?.episodes.length, 2)
  assert.equal(detected?.episodes[0].episode_number, 1)
  assert.equal(detected?.episodes[0].title, '第1集')
  assert.match(detected?.episodes[0].raw_content || '', /林雨发现父亲留下的线索/)
  assert.equal(detected?.episodes[1].episode_number, 2)
})

test('detectExplicitEpisodeSegments accepts a single explicit episode marker', () => {
  const text = [
    '第1集',
    '林雨发现父亲留下的线索，决定追查真相。',
  ].join('\n')

  const detected = detectExplicitEpisodeSegments(text)

  assert.ok(detected)
  assert.equal(detected?.source_mode, 'explicit')
  assert.equal(detected?.detected_episode_count, 1)
  assert.equal(detected?.episodes[0].episode_number, 1)
  assert.equal(detected?.episodes[0].title, '第1集')
  assert.match(detected?.episodes[0].raw_content || '', /林雨发现父亲/)
})

test('detectExplicitEpisodeSegments parses 60 sequential Chinese episode markers', () => {
  const text = Array.from({ length: 60 }, (_, index) => {
    const episodeNumber = index + 1
    return [
      `第${episodeNumber}集`,
      `第${episodeNumber}集剧情正文开始。林雨发现第${episodeNumber}条线索，阿峰推动冲突升级。`,
      `第${episodeNumber}集剧情正文结束，留下下一集钩子。`,
    ].join('\n')
  }).join('\n\n')

  const detected = detectExplicitEpisodeSegments(text)

  assert.ok(detected)
  assert.equal(detected?.source_mode, 'explicit')
  assert.equal(detected?.detected_episode_count, 60)
  assert.equal(detected?.episodes.length, 60)
  assert.equal(detected?.episodes[0].episode_number, 1)
  assert.equal(detected?.episodes[59].episode_number, 60)
  assert.match(detected?.episodes[59].raw_content || '', /第60条线索/)
})

test('detectExplicitEpisodeSegments ignores compact EP references inside English scripts', () => {
  const text = [
    'EPISODE1',
    '   INT. PALACE - NIGHT',
    'Reference card: EP08',
    'A note says EP01: The king has the blue key.',
    '',
    'EPISODE 2',
    'EXT. STREET - DAY',
    'Another note says EP17: They shake hands.',
  ].join('\n')

  const detected = detectExplicitEpisodeSegments(text)

  assert.ok(detected)
  assert.equal(detected?.detected_episode_count, 2)
  assert.equal(detected?.episodes[0].episode_number, 1)
  assert.equal(detected?.episodes[1].episode_number, 2)
  assert.ok(detected?.episodes[0].raw_content.startsWith('   INT. PALACE'))
  assert.match(detected?.episodes[0].raw_content || '', /EP08/)
  assert.match(detected?.episodes[1].raw_content || '', /EP17/)
})

test('detectExplicitEpisodeSegments rejects non-sequential markers', () => {
  const text = [
    '第1集',
    '第一段正文。',
    '',
    '第3集',
    '第三段正文。',
  ].join('\n')

  const detected = detectExplicitEpisodeSegments(text)

  assert.equal(detected, null)
})

test('extractPdfTextFromBuffer supports legacy function-style pdf-parse exports', async () => {
  let called = false
  const text = await extractPdfTextFromBuffer(
    new TextEncoder().encode('stub').buffer,
    async () => ((input: Buffer) => {
      called = Buffer.isBuffer(input)
      return { text: ' legacy pdf text ' }
    }),
  )

  assert.equal(called, true)
  assert.equal(text, 'legacy pdf text')
})

test('extractPdfTextFromBuffer supports PDFParse class exports', async () => {
  let destroyed = false
  let receivedDataIsBuffer = false

  class FakePDFParse {
    constructor(options: { data: Buffer }) {
      receivedDataIsBuffer = Buffer.isBuffer(options.data)
    }

    async getText() {
      return { text: ' modern pdf text ' }
    }

    async destroy() {
      destroyed = true
    }
  }

  const text = await extractPdfTextFromBuffer(
    new TextEncoder().encode('stub').buffer,
    async () => ({ PDFParse: FakePDFParse }),
  )

  assert.equal(receivedDataIsBuffer, true)
  assert.equal(destroyed, true)
  assert.equal(text, 'modern pdf text')
})

test('extractPdfTextFromBuffer throws for unsupported pdf-parse export shapes', async () => {
  await assert.rejects(
    () => extractPdfTextFromBuffer(
      new TextEncoder().encode('stub').buffer,
      async () => ({ nope: true }),
    ),
    /pdf-parse 导出形态不受支持/,
  )
})

test('extractPdfTextFromFile prefers usable pdftotext output over pdf-parse', async () => {
  const filePath = path.join(tempDir, 'sample.pdf')
  writeFileSync(filePath, 'fake pdf')
  let pdfjsCalled = false
  let pdftotextCalled = false
  let pdfParseCalled = false

  const text = await extractPdfTextFromFile(
    filePath,
    new TextEncoder().encode('stub').buffer,
    {
      loadPdfJsModule: async () => ({
        getDocument: () => ({
          promise: Promise.resolve().then(() => {
            pdfjsCalled = true
            return {
              numPages: 1,
              getPage: async () => ({
                getTextContent: async () => ({
                  items: [{ str: '这是一个更长但不应抢占快路径的解析结果' }],
                }),
              }),
              destroy: async () => {},
            }
          }),
        }),
      }),
      runPdftotext: async () => {
        pdftotextCalled = true
        return '这是一个由 pdftotext 提取的可靠中文正文，应该优先作为 PDF 导入结果。'
      },
      loadPdfParseModule: async () => ((input: Buffer) => {
        pdfParseCalled = true
        assert.equal(Buffer.isBuffer(input), true)
        return { text: '一、世界观\n这是一个被翅膀定义的世界。数百年前，圣殿建立。' }
      }),
    },
  )

  assert.match(text, /pdftotext 提取/)
  assert.equal(pdfjsCalled, false)
  assert.equal(pdftotextCalled, true)
  assert.equal(pdfParseCalled, false)
})

test('extractPdfTextFromFile falls back to pdfjs when pdftotext is unusable', async () => {
  const filePath = path.join(tempDir, 'sample-fallback.pdf')
  writeFileSync(filePath, 'fake pdf')
  let pdfParseCalled = false

  const text = await extractPdfTextFromFile(
    filePath,
    new TextEncoder().encode('stub').buffer,
    {
      loadPdfJsModule: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 1,
            getPage: async () => ({
              getTextContent: async () => ({
                items: [{ str: '这是 pdfjs fallback 得到的可靠中文正文，可以继续完成 PDF 导入。' }],
              }),
            }),
            destroy: async () => {},
          }),
        }),
      }),
      runPdftotext: async () => 'Warning: TT: undefined function: 32\n短',
      loadPdfParseModule: async () => (() => {
        pdfParseCalled = true
        return { text: '一、世界观\n这是 pdf-parse 的结果，但 pdfjs 已经先通过。' }
      }),
    },
  )

  assert.match(text, /pdfjs fallback/)
  assert.doesNotMatch(text, /Warning: TT/)
  assert.equal(pdfParseCalled, false)
})

test('extractPdfTextFromFile preserves episode heading line breaks from pdftotext', async () => {
  const filePath = path.join(tempDir, 'sample-heading-lines.pdf')
  writeFileSync(filePath, 'fake pdf')

  const text = await extractPdfTextFromFile(
    filePath,
    new TextEncoder().encode('stub').buffer,
    {
      runPdftotext: async () => [
        '第1集',
        '第1集剧情正文开始。林雨发现第一条线索。',
        '',
        '第2集',
        '第2集剧情正文开始。阿峰逼近真相。',
      ].join('\n'),
      loadPdfJsModule: async () => {
        throw new Error('pdfjs should not run')
      },
      loadPdfParseModule: async () => {
        throw new Error('pdf-parse should not run')
      },
    },
  )
  const detected = detectExplicitEpisodeSegments(text)

  assert.doesNotMatch(text, /第1集第1集剧情/)
  assert.equal(detected?.detected_episode_count, 2)
  assert.match(detected?.episodes[1].raw_content || '', /阿峰逼近真相/)
})

test('extractPdfTextFromFile preserves screenplay punctuation and spacing from pdftotext', async () => {
  const filePath = path.join(tempDir, 'sample-screenplay-layout.pdf')
  writeFileSync(filePath, 'fake pdf')
  const rawText = [
    'EPISODE1',
    '1   INT. APARTMENT - NIGHT                                        1',
    '                         KING ARTHUR',
    '               My beloved daughter… the future of',
    '               this Kingdom now rests in your hands.',
    '\f',
  ].join('\n')

  const text = await extractPdfTextFromFile(
    filePath,
    new TextEncoder().encode('stub').buffer,
    {
      runPdftotext: async () => rawText,
      loadPdfJsModule: async () => {
        throw new Error('pdfjs should not run')
      },
      loadPdfParseModule: async () => {
        throw new Error('pdf-parse should not run')
      },
    },
  )

  assert.equal(text, rawText)
  assert.match(text, /daughter… the future/)
  assert.ok(text.includes('1   INT. APARTMENT - NIGHT                                        1'))
  assert.ok(text.includes('                         KING ARTHUR'))
})

test('extractPdfTextFromFile uses pdf-parse only after pdftotext and pdfjs fail confidence checks', async () => {
  const filePath = path.join(tempDir, 'sample-pdfparse-last.pdf')
  writeFileSync(filePath, 'fake pdf')
  let pdfParseCalled = false

  const text = await extractPdfTextFromFile(
    filePath,
    new TextEncoder().encode('stub').buffer,
    {
      loadPdfJsModule: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 1,
            getPage: async () => ({
              getTextContent: async () => ({
                items: [{ str: '短' }],
              }),
            }),
            destroy: async () => {},
          }),
        }),
      }),
      runPdftotext: async () => '',
      loadPdfParseModule: async () => ((input: Buffer) => {
        pdfParseCalled = true
        assert.equal(Buffer.isBuffer(input), true)
        return { text: '这是最后兜底的 pdf-parse 可靠中文正文，只有前两个解析器不过线时才使用。' }
      }),
    },
  )

  assert.equal(pdfParseCalled, true)
  assert.match(text, /最后兜底/)
})

test('extractFdxTextFromBuffer converts Final Draft paragraphs into importable script text', () => {
  const fdx = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<FinalDraft>',
    '<Content>',
    '<Paragraph Type="Scene Heading"><Text>INT. GYM - NIGHT</Text></Paragraph>',
    '<Paragraph Type="Action"><Text>Cindy checks the empty room.</Text></Paragraph>',
    '<Paragraph Type="Character"><Text>CINDY</Text></Paragraph>',
    '<Paragraph Type="Parenthetical"><Text>(whispering)</Text></Paragraph>',
    '<Paragraph Type="Dialogue"><Text>We start now.</Text></Paragraph>',
    '</Content>',
    '</FinalDraft>',
  ].join('')

  const text = extractFdxTextFromBuffer(new TextEncoder().encode(fdx).buffer)

  assert.match(text, /INT\. GYM - NIGHT/)
  assert.match(text, /Cindy checks the empty room\./)
  assert.match(text, /CINDY：\(whispering\) We start now\./)
})

test('formatEpisodeSplitAIError explains non-json provider responses', () => {
  const error = formatEpisodeSplitAIError({
    message: 'Invalid JSON response',
    statusCode: 502,
    responseBody: '<html><body>Bad gateway</body></html>',
  }, {
    name: 'GPT',
    provider: 'IROBOT',
    model: 'gpt-5.2',
    baseUrl: 'https://ai.example.com/v1',
  })

  assert.match(error.message, /AI 拆集失败/)
  assert.match(error.message, /GPT/)
  assert.match(error.message, /gpt-5\.2/)
  assert.match(error.message, /HTTP 502/)
  assert.match(error.message, /Bad gateway/)
  assert.match(error.message, /协议、Base URL、模型名/)
})

test('buildEpisodeSplitLanguageInstruction forbids translation during split', () => {
  const instruction = buildEpisodeSplitLanguageInstruction('en')

  assert.match(instruction, /English/)
  assert.match(instruction, /不得翻译或改写/)
  assert.match(instruction, /Do not translate, rewrite/)
  assert.match(instruction, /AI 改写剧本阶段/)
})

test('buildSplitPreviewFromBoundaryPayload slices source text instead of using AI body text', () => {
  const source = [
    '林雨发现父亲留下的线索，决定追查真相。',
    '阿峰现身，逼近真相。',
    '祠堂灯火骤灭，旧案浮出水面。',
    '林雨握紧钥匙，决定进入密室。',
  ].join('\n')

  const preview = buildSplitPreviewFromBoundaryPayload({
    episodes: [
      {
        episode_number: 1,
        title: '第1集',
        summary: '发现线索。',
        start_quote: '林雨发现父亲留下的线索',
        end_quote: '阿峰现身，逼近真相。',
      },
      {
        episode_number: 2,
        title: '第2集',
        summary: '进入密室。',
        start_quote: '祠堂灯火骤灭',
        end_quote: '决定进入密室。',
      },
    ],
  }, source, 2)

  assert.equal(preview.source_mode, 'ai')
  assert.equal(preview.episodes.length, 2)
  assert.match(preview.episodes[0].raw_content, /林雨发现父亲/)
  assert.match(preview.episodes[0].raw_content, /阿峰现身/)
  assert.doesNotMatch(preview.episodes[0].raw_content, /祠堂灯火/)
  assert.match(preview.episodes[1].raw_content, /祠堂灯火骤灭/)
})

test('buildSplitPreviewFromBoundaryPayload rejects AI-generated raw_content', () => {
  assert.throws(
    () => buildSplitPreviewFromBoundaryPayload({
      episodes: [{
          episode_number: 1,
          title: '第1集',
          summary: '不可信正文',
          start_quote: '第一场',
          end_quote: '结束',
          raw_content: 'AI 自己写的新正文',
      }],
    }, '第一场\n原文内容\n结束', 1),
    /返回了 raw_content/,
  )
})

test('resolveEpisodeSplitMaxTokens grows with target episode count and respects configured capability', () => {
  assert.equal(resolveEpisodeSplitMaxTokens(1), 4000)
  assert.equal(resolveEpisodeSplitMaxTokens(10), 5200)
  assert.equal(resolveEpisodeSplitMaxTokens(60), 16000)
  assert.equal(resolveEpisodeSplitMaxTokens(60, {
    max_output_tokens: 24000,
  }), 21200)
  assert.equal(resolveEpisodeSplitMaxTokens(60, {
    text_capabilities: { max_output_tokens: 8000 },
  }), 8000)
  assert.equal(resolveEpisodeSplitMaxTokens(60, {
    max_output_tokens: 2048,
  }), 2048)
})

test('script import service helpers reject deleted projects before persisting', async () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const ts = now()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  await assert.rejects(
    () => generateSplitPreview({
      dramaId,
      fullScriptContent: '第1集\n林雨发现父亲留下的线索，决定追查真相。',
    }),
    /剧本不存在/,
  )
  assert.throws(() => applySplitPreviewToDrama(dramaId, [{
    episode_number: 1,
    title: '第1集',
    summary: '不应写入',
    raw_content: '删除项目后不应覆盖剧集',
  }]), /剧本不存在/)
  await assert.rejects(
    () => persistImportedScriptFile({
      dramaId,
      fileName: 'story.txt',
      data: new TextEncoder().encode('这是一份长度足够的整剧文本，删除项目后不应保存。').buffer,
    }),
    /剧本不存在/,
  )
  await assert.rejects(
    () => analyzeAndPersistSplitPreview({
      dramaId,
      fullScriptContent: '第1集\n林雨发现父亲留下的线索，决定追查真相。',
    }),
    /剧本不存在/,
  )

  const [episode] = db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, episodeIds[0]))
    .all()
  assert.equal(episode.content, null)
  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(drama.fullScriptContent, null)
  assert.equal(drama.splitStatus, 'pending')
})

test('script import rejects oversized files before persisting', async () => {
  const { dramaId } = seedDrama(1)
  await assert.rejects(
    () => persistImportedScriptFile({
      dramaId,
      fileName: 'oversized.txt',
      contentType: 'text/plain',
      size: IMPORTED_SCRIPT_MAX_BYTES + 1,
      data: new TextEncoder().encode('这是一份长度足够的整剧文本，但声明大小超限。').buffer,
    }),
    /不能超过 50MB/,
  )

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(drama.fullScriptContent, null)
})

test('script import rejects mismatched content types', async () => {
  const { dramaId } = seedDrama(1)
  await assert.rejects(
    () => persistImportedScriptFile({
      dramaId,
      fileName: 'fake.pdf',
      contentType: 'image/png',
      data: new TextEncoder().encode('not really a pdf').buffer,
    }),
    /文件类型与扩展名不匹配/,
  )
})

test('script import accepts normal text files with matching content type', async () => {
  const { dramaId } = seedDrama(1)
  const result = await persistImportedScriptFile({
    dramaId,
    fileName: 'story.txt',
    contentType: 'text/plain;charset=utf-8',
    data: new TextEncoder().encode('第1集\n林雨发现父亲留下的线索，决定追查真相。这是一份长度足够的整剧文本。').buffer,
  })

  assert.equal(result.full_script_source_type, 'txt')
  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(drama.fullScriptSourceName, 'story.txt')
  assert.match(drama.fullScriptContent || '', /林雨发现父亲/)
})

test('single-episode import creates preview without AI split', async () => {
  const { dramaId } = seedDrama(1)
  const result = await persistImportedScriptFile({
    dramaId,
    fileName: 'single.txt',
    contentType: 'text/plain',
    data: new TextEncoder().encode('没有分集标记，但这是单集项目的完整原文内容，应该直接作为第一集预览。').buffer,
  })

  assert.equal(result.split_mode, 'explicit')
  assert.equal(result.requires_target_episode_count, false)
  assert.equal(result.preview?.detected_episode_count, 1)
  assert.match(result.preview?.episodes[0].raw_content || '', /单集项目的完整原文内容/)

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(drama.splitStatus, 'completed')
})

test('generateSplitPreview returns a local single-episode preview without text AI config', async () => {
  const { dramaId } = seedDrama(1)
  const result = await generateSplitPreview({
    dramaId,
    targetEpisodeCount: 1,
    fullScriptContent: '这是一集完整原文，不应该为了拆集调用文本 AI。',
  })

  assert.equal(result.source_mode, 'explicit')
  assert.equal(result.requires_target_episode_count, false)
  assert.equal(result.preview?.episodes.length, 1)
  assert.match(result.preview?.episodes[0].raw_content || '', /不应该为了拆集调用文本 AI/)
})

test('applySplitPreviewToDrama writes content and creates missing episodes with inherited config', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.update(schema.episodes).set({
    imageConfigId: 11,
    videoConfigId: 12,
    audioConfigId: 13,
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  const result = applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 起',
      summary: '第一集梗概',
      raw_content: '第一集原始内容',
    },
    {
      episode_number: 2,
      title: '第2集 承',
      summary: '第二集梗概',
      raw_content: '第二集原始内容',
    },
  ])

  assert.equal(result.blocked_episode_numbers.length, 0)
  assert.equal(result.created_episode_numbers.length, 1)
  assert.equal(result.created_episode_numbers[0], 2)

  const episodes = db.select().from(schema.episodes)
    .where(eq(schema.episodes.dramaId, dramaId))
    .all()
    .sort((a, b) => a.episodeNumber - b.episodeNumber)

  assert.equal(episodes.length, 2)
  assert.equal(episodes[0].title, '第1集 起')
  assert.equal(episodes[0].content, '第一集原始内容')
  assert.equal(episodes[1].title, '第2集 承')
  assert.equal(episodes[1].content, '第二集原始内容')
  assert.equal(episodes[1].imageConfigId, 11)
  assert.equal(episodes[1].videoConfigId, 12)
  assert.equal(episodes[1].audioConfigId, 13)
  assert.equal(episodes[1].videoAspectRatio, '9:16')
  assert.equal(episodes[1].videoResolution, '720p')
  assert.equal(episodes[1].videoFps, 24)

  for (const episode of episodes) {
    const stageRuns = db.select().from(schema.episodeStageRuns)
      .where(eq(schema.episodeStageRuns.episodeId, episode.id))
      .all()
    assert.equal(stageRuns.length, 10)
    assert.ok(stageRuns.every((run) => run.status === 'pending'))
  }

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(drama.totalEpisodes, 2)
})

test('applySplitPreviewToDrama rejects changing total episode count for an existing multi-episode project', () => {
  const { dramaId } = seedDrama(2)

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '新的第一集原始内容',
    },
  ]), /检测到目标集数变化，请新建项目导入/)
})

test('applySplitPreviewToDrama blocks changed raw_content with production progress and asks to export assets first', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '已有分镜',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '已经改掉的第一集原始内容',
    },
  ]), /请先导出当前所有资产/)
})

test('applySplitPreviewToDrama resets downstream stage runs when raw_content changes without production progress', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()
  db.update(schema.episodes).set({
    content: '旧的第一集原始内容',
    scriptContent: null,
    status: 'draft',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()
  db.update(schema.episodeStageRuns).set({
    status: 'completed',
    retryCount: 2,
    errorMessage: 'stale',
    verificationStatus: 'completed',
    verificationReport: '{"ok":true}',
    inputSnapshot: '{"stage":"old"}',
    outputSnapshot: '{"stage":"old"}',
    startedAt: ts,
    completedAt: ts,
    updatedAt: ts,
  }).where(eq(schema.episodeStageRuns.episodeId, episodeId)).run()

  applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '新的第一集原始内容',
    },
  ])

  const runs = db.select().from(schema.episodeStageRuns)
    .where(eq(schema.episodeStageRuns.episodeId, episodeId))
    .all()
  const stageMap = new Map(runs.map((item) => [item.stageType, item]))
  for (const stageType of ['script_rewrite', 'extract_assets', 'voice_assignment', 'storyboard', 'dubbing', 'shot_frames', 'video_generation', 'compose', 'merge']) {
    const row = stageMap.get(stageType)
    assert.equal(row?.status, 'pending')
    assert.equal(row?.retryCount, 0)
    assert.equal(row?.errorMessage, null)
    assert.equal(row?.verificationStatus, 'pending')
    assert.equal(row?.verificationReport, null)
    assert.equal(row?.inputSnapshot, null)
    assert.equal(row?.outputSnapshot, null)
    assert.equal(row?.startedAt, null)
    assert.equal(row?.completedAt, null)
  }
})

test('applySplitPreviewToDrama preserves explicit split source mode when applying preview', () => {
  const { dramaId } = seedDrama(1)

  applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集',
      summary: '梗概',
      raw_content: '第一集原始内容',
    },
  ], { sourceMode: 'explicit' })

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  const storedPreview = JSON.parse(drama.splitPreview || '{}')
  assert.equal(storedPreview.source_mode, 'explicit')
})

test('applySplitPreviewToDrama falls back to stored split source mode', () => {
  const { dramaId } = seedDrama(1)
  db.update(schema.dramas).set({
    splitPreview: JSON.stringify({
      source_mode: 'explicit',
      detected_episode_count: 1,
      episodes: [{
        episode_number: 1,
        title: '第1集',
        summary: '梗概',
        raw_content: '旧预览内容',
      }],
    }),
  }).where(eq(schema.dramas.id, dramaId)).run()

  applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '新的第一集原始内容',
    },
  ])

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  const storedPreview = JSON.parse(drama.splitPreview || '{}')
  assert.equal(storedPreview.source_mode, 'explicit')
})

test('deleted dramas reject production route entry points', async () => {
  const { dramaId } = seedDrama(1)
  const ts = now()
  db.update(schema.dramas)
    .set({ deletedAt: ts, status: 'deleted', updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const requests = [
    dramasRoute.request(`/${dramaId}`),
    dramasRoute.request(`/${dramaId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '不应更新' }),
    }),
    dramasRoute.request(`/${dramaId}`, { method: 'DELETE' }),
    dramasRoute.request(`/${dramaId}/import-script-file`, { method: 'POST' }),
    dramasRoute.request(`/${dramaId}/split-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_script_content: '第1集\n内容' }),
    }),
    dramasRoute.request(`/${dramaId}/apply-split`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodes: [{ episode_number: 1, raw_content: '内容' }] }),
    }),
    dramasRoute.request(`/${dramaId}/run-pipeline`, { method: 'POST' }),
    dramasRoute.request(`/${dramaId}/stop-pipeline`, { method: 'POST' }),
    dramasRoute.request(`/${dramaId}/characters`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ characters: [] }),
    }),
  ]

  const responses = await Promise.all(requests)
  responses.forEach(response => assert.equal(response.status, 404))

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(drama.title, '整剧导入测试')
  assert.equal(drama.deletedAt, ts)
})

test('applySplitPreviewToDrama blocks when target episode already has storyboard progress', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '已制作镜头',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集',
      summary: '梗概',
      raw_content: '新的原始内容',
    },
  ]), /导出当前所有资产/)
})

test('applySplitPreviewToDrama blocks when target episode already has compose history', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.insert(schema.videoComposes).values({
    storyboardId: 9999,
    episodeId,
    dramaId,
    status: 'completed',
    sourceVideoUrl: 'static/videos/source.mp4',
    composedVideoUrl: 'static/composed/composed.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集',
      summary: '梗概',
      raw_content: '新的原始内容',
    },
  ]), /导出当前所有资产/)
})

test('applySplitPreviewToDrama blocks when target episode only has episode-scoped custom references', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '本集血迹袖口',
    category: 'custom_reference',
    localPath: 'static/images/blood-cuff.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集',
      summary: '梗概',
      raw_content: '新的原始内容',
    },
  ]), /导出当前所有资产/)
})

test('applySplitPreviewToDrama blocks when target episode only has prompt references', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.insert(schema.promptReferences).values({
    dramaId,
    episodeId,
    name: '本集临时参考',
    type: 'image',
    localPath: 'static/images/prompt-ref.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集',
      summary: '梗概',
      raw_content: '新的原始内容',
    },
  ]), /导出当前所有资产/)
})

test('applySplitPreviewToDrama blocks when target episode only has custom repair prompt references', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()
  const versionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 1,
    label: 'V1',
    lockedAt: ts,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const repairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: versionId,
    title: '补救镜头',
    status: 'pending',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.promptReferences).values({
    dramaId,
    episodeId: null,
    customRepairShotId: repairShotId,
    name: '补救临时参考',
    type: 'image',
    localPath: 'static/images/repair-prompt-ref.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集',
      summary: '梗概',
      raw_content: '新的原始内容',
    },
  ]), /导出当前所有资产/)
})

test('applySplitPreviewToDrama does not block on drama-wide custom references', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.insert(schema.assets).values({
    dramaId,
    name: '全剧通用雨夜色调',
    category: 'custom_reference',
    localPath: 'static/images/rain-style.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const result = applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '新的原始内容',
    },
  ])

  assert.equal(result.blocked_episode_numbers.length, 0)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.content, '新的原始内容')
})

test('applySplitPreviewToDrama rolls back all episode writes when applying split fails mid-transaction', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds

  __setApplySplitWriteHook_FOR_TESTS((event) => {
    if (event === 'episode-updated') throw new Error('模拟拆集应用中途失败')
  })

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '第一集新内容',
    },
    {
      episode_number: 2,
      title: '第2集 新',
      summary: '新梗概',
      raw_content: '第二集新内容',
    },
  ]), /模拟拆集应用中途失败/)

  __setApplySplitWriteHook_FOR_TESTS()

  const episodes = db.select().from(schema.episodes)
    .where(eq(schema.episodes.dramaId, dramaId))
    .all()
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
  assert.equal(episodes.length, 1)
  assert.equal(episodes[0].id, episodeId)
  assert.equal(episodes[0].title, '第1集')
  assert.equal(episodes[0].content, null)

  const stageRuns = db.select().from(schema.episodeStageRuns)
    .where(eq(schema.episodeStageRuns.episodeId, episodeId))
    .all()
  assert.equal(stageRuns.length, 0)

  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.equal(drama.totalEpisodes, 1)
  assert.equal(drama.splitPreview, null)
  assert.equal(drama.splitStatus, 'pending')
})

test('applySplitPreviewToDrama rolls back when post-write consistency validation fails', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()
  db.update(schema.episodes).set({
    content: '旧内容',
    updatedAt: ts,
  }).where(eq(schema.episodes.id, episodeId)).run()

  __setApplySplitWriteHook_FOR_TESTS((event) => {
    if (event !== 'drama-updated') return
    db.update(schema.episodes).set({
      content: null,
      updatedAt: now(),
    }).where(eq(schema.episodes.id, episodeId)).run()
  })

  assert.throws(() => applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '第一集新内容',
    },
  ]), /拆集应用后校验失败/)

  __setApplySplitWriteHook_FOR_TESTS()

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.content, '旧内容')
  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  assert.notEqual(drama.splitStatus, 'completed')
})

test('applySplitPreviewToDrama ignores cross-drama compose and merge history on the same episode id', () => {
  const { dramaId, episodeIds } = seedDrama(1)
  const [episodeId] = episodeIds
  const ts = now()

  db.insert(schema.videoComposes).values({
    storyboardId: 9999,
    episodeId,
    dramaId: dramaId + 999,
    status: 'completed',
    sourceVideoUrl: 'static/videos/source.mp4',
    composedVideoUrl: 'static/composed/wrong-drama.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()
  db.insert(schema.videoMerges).values({
    episodeId,
    dramaId: dramaId + 999,
    title: '串项目成片',
    provider: 'ffmpeg',
    model: 'ffmpeg-concat-h264-aac',
    status: 'completed',
    mergedUrl: 'static/merged/wrong-drama.mp4',
    createdAt: ts,
    completedAt: ts,
  }).run()

  const result = applySplitPreviewToDrama(dramaId, [
    {
      episode_number: 1,
      title: '第1集 新',
      summary: '新梗概',
      raw_content: '新的原始内容',
    },
  ])

  assert.equal(result.blocked_episode_numbers.length, 0)
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.title, '第1集 新')
  assert.equal(episode.content, '新的原始内容')
})
