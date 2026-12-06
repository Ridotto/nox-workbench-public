import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-prompts-'))
process.env.DB_PATH = path.join(tempDir, 'prompts.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  compactPromptText,
  getDefaultPromptTemplate,
  looksLikeFinalVideoPrompt,
  renderPromptTemplate,
  resolvePromptTemplate,
  upsertPromptTemplate,
} = await import('../src/services/prompt-templates.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.promptTemplates).run()
  db.delete(schema.dramas).run()
})

test('resolvePromptTemplate without provider only matches providerless templates', () => {
  const ts = now()
  db.insert(schema.promptTemplates).values({
    scopeType: 'global',
    scopeId: null,
    templateType: 'video',
    provider: 'volcengine',
    content: 'provider specific',
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.insert(schema.promptTemplates).values({
    scopeType: 'global',
    scopeId: null,
    templateType: 'video',
    provider: null,
    content: 'generic',
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  assert.equal(resolvePromptTemplate('video'), 'generic')
  assert.equal(resolvePromptTemplate('video', { provider: 'volcengine' }), 'provider specific')
  assert.equal(resolvePromptTemplate('video', { provider: 'ali' }), 'generic')
})

test('renderPromptTemplate replaces variables and compacts separators', () => {
  const rendered = renderPromptTemplate('角色：{{name}}；道具：{{props}}；风格：{{style}}', {
    name: '小雨',
    props: '',
    style: 'cinematic',
  })
  assert.equal(rendered, '角色：小雨；道具：；风格：cinematic'.replace(/[；\s]*；+/g, '；').replace(/^；|；$/g, '').trim())
})

test('compactPromptText trims prompt separators without changing content order', () => {
  assert.equal(compactPromptText('  镜头标题：对峙；；动作：后退半步；  '), '镜头标题：对峙；动作：后退半步')
})

test('looksLikeFinalVideoPrompt detects fully rendered prompts and ignores segmented drafts', () => {
  assert.equal(looksLikeFinalVideoPrompt('镜头标题：怀表对峙；画面描述：废弃工厂夜晚；动作：后退半步；请输出适合 Stub Video 的视频提示词'), true)
  assert.equal(looksLikeFinalVideoPrompt('0-3秒：<location>废弃工厂</location>，<role>林雨</role>后退。<n>3-5秒：阿峰逼近。'), false)
})

test('drama scoped prompt template overrides global default', () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Drama scoped',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  upsertPromptTemplate({
    templateType: 'scene_image',
    scopeType: 'global',
    content: 'global scene template',
  })
  upsertPromptTemplate({
    templateType: 'scene_image',
    scopeType: 'drama',
    scopeId: dramaId,
    content: 'drama scene template',
  })

  assert.equal(resolvePromptTemplate('scene_image'), 'global scene template')
  assert.equal(resolvePromptTemplate('scene_image', { dramaId }), 'drama scene template')
  assert.equal(getDefaultPromptTemplate('scene_image').length > 0, true)
})
