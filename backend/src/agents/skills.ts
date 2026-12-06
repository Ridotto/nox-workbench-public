import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const DEFAULT_SKILLS_DIR = path.resolve(__dirname, '../../../skills')
const AGENT_SKILL_MAP: Record<string, string[]> = {
  script_rewriter: ['script_rewriter'],
  extractor: ['extractor'],
  episode_splitter: ['episode_splitter'],
  storyboard_breaker: ['storyboard_breaker'],
  storyboard_refiner: ['storyboard_refiner'],
  voice_assigner: ['voice_assigner'],
  grid_prompt_generator: ['grid_prompt_generator'],
}

export type ProductionActionSkillId =
  | 'character_image'
  | 'scene_image'
  | 'prop_image'
  | 'storyboard_image'
  | 'video_prompt'

const PRODUCTION_ACTION_SKILL_MAP: Record<ProductionActionSkillId, string[]> = {
  character_image: ['character_image'],
  scene_image: ['scene_image'],
  prop_image: ['prop_image'],
  storyboard_image: ['storyboard_image'],
  video_prompt: ['video_prompt'],
}

export function getAgentSkillIds(agentType: string) {
  return [...(AGENT_SKILL_MAP[agentType] || [])]
}

export function getAgentSkillTypes() {
  return Object.keys(AGENT_SKILL_MAP)
}

export function getProductionActionSkillIds(action: ProductionActionSkillId) {
  return [...(PRODUCTION_ACTION_SKILL_MAP[action] || [])]
}

export function getProductionActionSkillTypes(): ProductionActionSkillId[] {
  return Object.keys(PRODUCTION_ACTION_SKILL_MAP) as ProductionActionSkillId[]
}

function parseFrontmatter(content: string) {
  if (!content.startsWith('---')) return { attrs: {} as Record<string, string>, body: content.trim() }
  const end = content.indexOf('\n---', 3)
  if (end === -1) return { attrs: {} as Record<string, string>, body: content.trim() }
  const rawAttrs = content.slice(3, end).trim()
  const attrs: Record<string, string> = {}
  for (const line of rawAttrs.split('\n')) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (match) attrs[match[1].trim()] = match[2].trim()
  }
  return { attrs, body: content.slice(end + 4).trim() }
}

function isSkillEnabled(attrs: Record<string, string>) {
  const value = String(attrs.enabled ?? '').trim().replace(/^['"]|['"]$/g, '')
  return !/^(false|0|no|off)$/i.test(value)
}

function cleanAttr(attrs: Record<string, string>, key: string) {
  return String(attrs[key] ?? '').trim().replace(/^['"]|['"]$/g, '')
}

function isLockedOrPlaceholder(attrs: Record<string, string>) {
  return /^(true|1|yes|on)$/i.test(cleanAttr(attrs, 'locked'))
    || cleanAttr(attrs, 'status').toLowerCase() === 'placeholder'
}

function readSkill(skillId: string, skillPath: string): string {
  const raw = fs.readFileSync(skillPath, 'utf-8')
  const { attrs, body: content } = parseFrontmatter(raw)
  if (!isSkillEnabled(attrs)) return ''
  if (isLockedOrPlaceholder(attrs)) return ''
  if (!content) return ''

  return [
    `## Skill: ${skillId}`,
    content,
  ].join('\n')
}

function getSkillsDir() {
  return path.resolve(process.env.SKILLS_DIR || DEFAULT_SKILLS_DIR)
}

function collectSkillFiles(skillsDir: string, skillRoot: string) {
  const rootDir = path.resolve(skillsDir)
  const dir = path.resolve(rootDir, skillRoot)
  const rootPrefix = `${rootDir}${path.sep}`
  if (dir !== rootDir && !dir.startsWith(rootPrefix)) return []
  if (!fs.existsSync(dir)) return []

  const files: { id: string; skillPath: string }[] = []

  function scan(currentDir: string, skillId: string) {
    const skillPath = path.join(currentDir, 'SKILL.md')
    if (fs.existsSync(skillPath)) files.push({ id: skillId, skillPath })

    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      scan(path.join(currentDir, entry.name), `${skillId}/${entry.name}`)
    }
  }

  scan(dir, skillRoot)
  return files
}

function isAutoLoadedSkillId(skillRoot: string, skillId: string) {
  if (skillId === skillRoot) return true
  const childPath = skillId.slice(skillRoot.length + 1)
  const childSegments = childPath.split('/').filter(Boolean)
  return !childSegments.some(segment => segment === 'style' || segment === 'use')
}

export function loadAgentSkills(agentType: string, skillsDir = getSkillsDir()): string {
  const skillRoots = AGENT_SKILL_MAP[agentType] || []
  const contents = skillRoots
    .flatMap(skillRoot => collectSkillFiles(skillsDir, skillRoot))
    .filter(({ id }) => skillRoots.some(skillRoot => isAutoLoadedSkillId(skillRoot, id)))
    .map(({ id, skillPath }) => readSkill(id, skillPath))
    .filter(Boolean)

  if (!contents.length) return ''

  return [
    '以下是该 Agent 专属的项目技能规范（SKILL.md）。',
    '不同 Agent 会加载不同 skill；你只需要遵守当前注入的这些技能。',
    '你必须在不违背当前工具边界的前提下优先遵守这些规范；若与用户明确要求冲突，以用户要求为准。',
    '',
    contents.join('\n\n'),
  ].join('\n')
}

export function loadProductionActionSkills(action: ProductionActionSkillId, skillsDir = getSkillsDir()) {
  const requestedSkillIds = getProductionActionSkillIds(action)
  const loaded = requestedSkillIds
    .flatMap(skillRoot => collectSkillFiles(skillsDir, skillRoot))
    .filter(({ id }) => requestedSkillIds.some(skillRoot => isAutoLoadedSkillId(skillRoot, id)))
    .map(({ id, skillPath }) => ({
      id,
      content: readSkill(id, skillPath),
    }))
    .filter(item => item.content)

  const text = loaded.map(item => item.content).join('\n\n')
  return {
    requestedSkillIds,
    primaryRuleId: requestedSkillIds[0] || null,
    childRuleIds: loaded.map(item => item.id),
    text,
    contentLength: text.length,
  }
}
