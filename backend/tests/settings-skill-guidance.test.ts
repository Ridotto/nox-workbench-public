import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const repoRoot = path.resolve(process.cwd(), '..')
const settingsSource = readFileSync(path.join(repoRoot, 'frontend/app/pages/settings.vue'), 'utf-8')

test('settings page marks style/use child skills as reserved and not auto-injected', () => {
  assert.match(settingsSource, /function isReservedStyleUseSkill/)
  assert.match(settingsSource, /function autoInjectedSkillFilesForAgent/)
  assert.match(settingsSource, /function reservedSkillFilesForAgent/)
  assert.match(settingsSource, /segments\.slice\(1\)\.some/)
  assert.match(settingsSource, /当前不会自动注入/)
  assert.match(settingsSource, /后续选择器/)
  assert.match(settingsSource, /skill-inert-note/)
  assert.match(settingsSource, /isReservedStyleUseSkill\(s\.id\)/)
  assert.match(settingsSource, /const files = autoInjectedSkillFilesForAgent\(type\)/)
  assert.match(settingsSource, /return autoInjectedSkillFilesForAgent\(type\)\.length/)
  assert.match(settingsSource, /reservedSkillFilesForAgent\(type\)\.length/)
  assert.match(settingsSource, /Skill 已停用；style\/use 子规则当前不会自动注入，需后续选择器支持/)
})

test('settings page renders locked placeholders as visible but inert', () => {
  assert.match(settingsSource, /function isLockedSkill/)
  assert.match(settingsSource, /function canEditSkill/)
  assert.match(settingsSource, /function canToggleSkill/)
  assert.match(settingsSource, /function canDeleteSkill/)
  assert.match(settingsSource, /function skillDisplayEnabled/)
  assert.match(settingsSource, /:readonly="!canEditSkill\(s\)"/)
  assert.match(settingsSource, /:disabled="!canToggleSkill\(s\)"/)
  assert.match(settingsSource, /:disabled="!canDeleteSkill\(s\)"/)
  assert.match(settingsSource, /当前是未来能力占位/)
  assert.match(settingsSource, /unlock_requires/)
  assert.match(settingsSource, /Skill is locked/)
})
