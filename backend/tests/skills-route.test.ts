import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-skills-route-'))
process.env.SKILLS_DIR = path.join(tempDir, 'skills')

const skillsRoute = (await import('../src/routes/skills.js')).default

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function writeSkillFile(skillId: string, content: string) {
  const skillDir = path.join(process.env.SKILLS_DIR || '', ...skillId.split('/'))
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(path.join(skillDir, 'SKILL.md'), content, 'utf-8')
}

function lockedPlaceholderContent(name = 'locked placeholder') {
  return `---
name: ${name}
description: future placeholder
enabled: false
status: placeholder
locked: true
lock_reason: Runtime chain not implemented yet
unlock_requires: Route, backend action, provider/tool call, UI entry, and tests must exist before this can be enabled
---

# ${name}

This is a future capability placeholder.`
}

test('skill delete removes the selected skill directory', async () => {
  const createResponse = await skillsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'script_rewriter/test_delete',
      name: '删除测试',
      description: '删除后不可见',
    }),
  })
  assert.equal(createResponse.status, 200)

  const skillPath = path.join(process.env.SKILLS_DIR || '', 'script_rewriter', 'test_delete', 'SKILL.md')
  assert.equal(existsSync(skillPath), true)

  const deleteResponse = await skillsRoute.request('/api/v1/skills/script_rewriter/test_delete', { method: 'DELETE' })
  assert.equal(deleteResponse.status, 200)
  const deleteBody = await deleteResponse.json() as any
  assert.equal(deleteBody.data.deleted, true)
  assert.equal(existsSync(skillPath), false)

  const listResponse = await skillsRoute.request('/')
  assert.equal(listResponse.status, 200)
  const listBody = await listResponse.json() as any
  assert.equal(listBody.data.some((item: any) => item.id.includes('test_delete')), false)
})

test('skill delete rejects parent skills that still contain child skills', async () => {
  const parentResponse = await skillsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'storyboard_breaker/parent',
      name: '父级 Skill',
      description: '包含子 Skill',
    }),
  })
  assert.equal(parentResponse.status, 200)

  const childResponse = await skillsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'storyboard_breaker/parent/child',
      name: '子 Skill',
      description: '需要先删除',
    }),
  })
  assert.equal(childResponse.status, 200)

  const deleteResponse = await skillsRoute.request('/api/v1/skills/storyboard_breaker/parent', { method: 'DELETE' })
  assert.equal(deleteResponse.status, 400)
  const deleteBody = await deleteResponse.json() as any
  assert.match(deleteBody.message, /child skills/i)

  const parentPath = path.join(process.env.SKILLS_DIR || '', 'storyboard_breaker', 'parent', 'SKILL.md')
  const childPath = path.join(process.env.SKILLS_DIR || '', 'storyboard_breaker', 'parent', 'child', 'SKILL.md')
  assert.equal(existsSync(parentPath), true)
  assert.equal(existsSync(childPath), true)
})

test('skill enabled flag can be toggled without deleting content', async () => {
  const createResponse = await skillsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'extractor/toggle_test',
      name: '开关测试',
      description: '开关状态',
    }),
  })
  assert.equal(createResponse.status, 200)

  const disableResponse = await skillsRoute.request('/api/v1/skills/extractor/toggle_test', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  })
  assert.equal(disableResponse.status, 200)

  const readResponse = await skillsRoute.request('/api/v1/skills/extractor/toggle_test')
  assert.equal(readResponse.status, 200)
  const readBody = await readResponse.json() as any
  assert.equal(readBody.data.enabled, false)
  assert.match(readBody.data.content, /enabled: false/)
  assert.match(readBody.data.content, /开关测试/)

  const enableResponse = await skillsRoute.request('/api/v1/skills/extractor/toggle_test', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  })
  assert.equal(enableResponse.status, 200)

  const listResponse = await skillsRoute.request('/')
  const listBody = await listResponse.json() as any
  const listedSkill = listBody.data.find((item: any) => item.id === 'extractor/toggle_test')
  assert.equal(listedSkill.enabled, true)
})

test('skill routes reject path traversal ids', async () => {
  const createResponse = await skillsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: '../escape', name: 'escape' }),
  })
  assert.equal(createResponse.status, 400)

  const readResponse = await skillsRoute.request('/api/v1/skills/../escape')
  assert.equal(readResponse.status, 400)
})

test('locked placeholder skills expose metadata and reject mutations', async () => {
  writeSkillFile('script_rewriter/use/script_generation', lockedPlaceholderContent('script generation'))

  const listResponse = await skillsRoute.request('/')
  assert.equal(listResponse.status, 200)
  const listBody = await listResponse.json() as any
  const listedSkill = listBody.data.find((item: any) => item.id === 'script_rewriter/use/script_generation')
  assert.equal(listedSkill.status, 'placeholder')
  assert.equal(listedSkill.locked, true)
  assert.equal(listedSkill.enabled, false)
  assert.equal(listedSkill.editable, false)
  assert.equal(listedSkill.toggleable, false)
  assert.equal(listedSkill.deletable, false)
  assert.equal(listedSkill.lock_reason, 'Runtime chain not implemented yet')
  assert.match(listedSkill.unlock_requires, /Route, backend action/)

  const detailResponse = await skillsRoute.request('/api/v1/skills/script_rewriter/use/script_generation')
  assert.equal(detailResponse.status, 200)
  const detailBody = await detailResponse.json() as any
  assert.equal(detailBody.data.status, 'placeholder')
  assert.equal(detailBody.data.locked, true)
  assert.equal(detailBody.data.enabled, false)
  assert.equal(detailBody.data.editable, false)
  assert.equal(detailBody.data.toggleable, false)
  assert.equal(detailBody.data.deletable, false)
  assert.equal(detailBody.data.lock_reason, 'Runtime chain not implemented yet')
  assert.match(detailBody.data.unlock_requires, /Route, backend action/)

  const putResponse = await skillsRoute.request('/api/v1/skills/script_rewriter/use/script_generation', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '# changed' }),
  })
  assert.equal(putResponse.status, 403)
  const putBody = await putResponse.json() as any
  assert.match(putBody.message, /Skill is locked/)

  const patchResponse = await skillsRoute.request('/api/v1/skills/script_rewriter/use/script_generation', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  })
  assert.equal(patchResponse.status, 403)
  const patchBody = await patchResponse.json() as any
  assert.match(patchBody.message, /Skill is locked/)

  const deleteResponse = await skillsRoute.request('/api/v1/skills/script_rewriter/use/script_generation', {
    method: 'DELETE',
  })
  assert.equal(deleteResponse.status, 403)
  const deleteBody = await deleteResponse.json() as any
  assert.match(deleteBody.message, /Skill is locked/)
})

test('locked delete check runs before child skill checks', async () => {
  writeSkillFile('video_prompt/use/image_restoration', lockedPlaceholderContent('image restoration'))
  writeSkillFile('video_prompt/use/image_restoration/child_skill', `---
name: child skill
description: child
enabled: true
---

# child`)

  const deleteResponse = await skillsRoute.request('/api/v1/skills/video_prompt/use/image_restoration', {
    method: 'DELETE',
  })
  assert.equal(deleteResponse.status, 403)
  const deleteBody = await deleteResponse.json() as any
  assert.match(deleteBody.message, /Skill is locked/)
})

test('settings cannot create style or use skills directly', async () => {
  const useResponse = await skillsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'script_rewriter/use/script_generation',
      name: 'Script generation',
      description: 'should fail',
    }),
  })
  assert.equal(useResponse.status, 400)
  const useBody = await useResponse.json() as any
  assert.match(useBody.message, /style\/use/i)

  const styleResponse = await skillsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'character_image/style/cinematic',
      name: 'Cinematic',
      description: 'should fail',
    }),
  })
  assert.equal(styleResponse.status, 400)
  const styleBody = await styleResponse.json() as any
  assert.match(styleBody.message, /style\/use/i)

  rmSync(path.join(process.env.SKILLS_DIR || '', 'script_rewriter', 'use', 'script_generation'), { recursive: true, force: true })
  const putResponse = await skillsRoute.request('/api/v1/skills/script_rewriter/use/script_generation', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '# bypass attempt' }),
  })
  assert.equal(putResponse.status, 400)
  const putBody = await putResponse.json() as any
  assert.match(putBody.message, /style\/use/i)
  const putPath = path.join(process.env.SKILLS_DIR || '', 'script_rewriter', 'use', 'script_generation', 'SKILL.md')
  assert.equal(existsSync(putPath), false)
})
