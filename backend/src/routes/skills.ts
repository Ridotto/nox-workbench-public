import { Hono } from 'hono'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { success, badRequest, forbidden } from '../utils/response.js'

const app = new Hono()
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SKILLS_DIR = path.resolve(process.env.SKILLS_DIR || path.resolve(__dirname, '../../../skills'))

function parseFrontmatter(content: string) {
  if (!content.startsWith('---')) return { attrs: {} as Record<string, string>, body: content }
  const end = content.indexOf('\n---', 3)
  if (end === -1) return { attrs: {} as Record<string, string>, body: content }
  const rawAttrs = content.slice(3, end).trim()
  const attrs: Record<string, string> = {}
  for (const line of rawAttrs.split('\n')) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (match) attrs[match[1].trim()] = match[2].trim()
  }
  return { attrs, body: content.slice(end + 4) }
}

function isSkillEnabled(attrs: Record<string, string>) {
  const value = String(attrs.enabled ?? '').trim().replace(/^['"]|['"]$/g, '')
  return !/^(false|0|no|off)$/i.test(value)
}

function cleanAttr(attrs: Record<string, string>, key: string) {
  return String(attrs[key] ?? '').trim().replace(/^['"]|['"]$/g, '')
}

function isLockedSkill(attrs: Record<string, string>) {
  return /^(true|1|yes|on)$/i.test(cleanAttr(attrs, 'locked'))
    || cleanAttr(attrs, 'status').toLowerCase() === 'placeholder'
}

function skillMetadata(attrs: Record<string, string>) {
  const locked = isLockedSkill(attrs)
  return {
    status: cleanAttr(attrs, 'status') || 'active',
    locked,
    lock_reason: cleanAttr(attrs, 'lock_reason'),
    unlock_requires: cleanAttr(attrs, 'unlock_requires'),
    enabled: locked ? false : isSkillEnabled(attrs),
    editable: !locked,
    toggleable: !locked,
    deletable: !locked,
  }
}

function isStyleOrUseSkillId(id: string) {
  return id.split('/').slice(1).some(segment => segment === 'style' || segment === 'use')
}

function readSkillAttrs(skillPath: string) {
  const content = fs.readFileSync(skillPath, 'utf-8')
  return parseFrontmatter(content).attrs
}

function replaceFrontmatterValue(content: string, key: string, value: string) {
  const normalizedLine = `${key}: ${value}`
  if (!content.startsWith('---')) {
    return ['---', normalizedLine, '---', '', content].join('\n')
  }

  const end = content.indexOf('\n---', 3)
  if (end === -1) {
    return ['---', normalizedLine, '---', '', content].join('\n')
  }

  const before = content.slice(0, 3)
  const rawAttrs = content.slice(3, end).trim()
  const body = content.slice(end)
  const lines = rawAttrs ? rawAttrs.split('\n') : []
  let found = false
  const nextLines = lines.map((line) => {
    if (!line.match(new RegExp(`^${key}:\\s*`, 'i'))) return line
    found = true
    return normalizedLine
  })
  if (!found) nextLines.push(normalizedLine)
  return `${before}\n${nextLines.join('\n')}${body}`
}

function normalizeSkillId(raw: unknown) {
  const id = String(raw || '').replace(/^\/+|\/+$/g, '')
  if (!id || id.includes('\\') || path.isAbsolute(id)) return ''
  const parts = id.split('/').filter(Boolean)
  if (!parts.length) return ''
  if (parts.some(part => part === '.' || part === '..' || !/^[A-Za-z0-9._-]+$/.test(part))) return ''
  return parts.join('/')
}

function resolveSkillDir(raw: unknown) {
  const id = normalizeSkillId(raw)
  if (!id) return null
  const dir = path.resolve(SKILLS_DIR, id)
  const root = `${SKILLS_DIR}${path.sep}`
  if (dir !== SKILLS_DIR && !dir.startsWith(root)) return null
  return {
    id,
    dir,
    skillPath: path.join(dir, 'SKILL.md'),
  }
}

function hasNestedSkillFile(dir: string, ownSkillPath: string) {
  if (!fs.existsSync(dir)) return false

  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const childDir = path.join(dir, entry.name)
    const childSkillPath = path.join(childDir, 'SKILL.md')
    if (childSkillPath !== ownSkillPath && fs.existsSync(childSkillPath)) return true
    if (hasNestedSkillFile(childDir, ownSkillPath)) return true
  }
  return false
}

// GET /skills — List all skills (recursive, supports nested dirs)
app.get('/', async (c) => {
  const skills: Array<{ id: string; name: string; description: string } & ReturnType<typeof skillMetadata>> = []

  if (!fs.existsSync(SKILLS_DIR)) {
    return success(c, skills)
  }

  function scanDir(dir: string, prefix = '') {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.')) continue
      const fullPath = path.join(dir, entry.name)
      const skillPath = path.join(fullPath, 'SKILL.md')
      if (fs.existsSync(skillPath)) {
        const content = fs.readFileSync(skillPath, 'utf-8')
        const { attrs } = parseFrontmatter(content)
        const nameMatch = content.match(/^name:\s*(.+)$/m)
        const descMatch = content.match(/^description:\s*(.+)$/m)
        const id = prefix ? `${prefix}/${entry.name}` : entry.name
        skills.push({
          id,
          name: nameMatch ? nameMatch[1].trim() : entry.name,
          description: descMatch ? descMatch[1].trim() : '',
          ...skillMetadata(attrs),
        })
      }
      // Always recurse — nested skills may exist even if this dir has SKILL.md
      scanDir(fullPath, prefix ? `${prefix}/${entry.name}` : entry.name)
    }
  }

  scanDir(SKILLS_DIR)
  return success(c, skills)
})

// GET /skills/:id — Get skill content
app.get('/*', async (c) => {
  const resolved = resolveSkillDir(c.req.path.slice('/api/v1/skills/'.length))
  if (!resolved) return badRequest(c, 'Invalid skill id')
  if (!fs.existsSync(resolved.skillPath)) return badRequest(c, 'Skill not found')
  const content = fs.readFileSync(resolved.skillPath, 'utf-8')
  const { attrs } = parseFrontmatter(content)
  return success(c, { id: resolved.id, content, ...skillMetadata(attrs) })
})

// PUT /skills/:id — Update skill content
app.put('/*', async (c) => {
  const resolved = resolveSkillDir(c.req.path.slice('/api/v1/skills/'.length))
  if (!resolved) return badRequest(c, 'Invalid skill id')
  const body = await c.req.json()
  if (fs.existsSync(resolved.skillPath) && isLockedSkill(readSkillAttrs(resolved.skillPath))) {
    return forbidden(c, 'Skill is locked')
  }
  if (!fs.existsSync(resolved.skillPath) && isStyleOrUseSkillId(resolved.id)) {
    return badRequest(c, 'Cannot create style/use skills from settings')
  }
  if (!fs.existsSync(resolved.dir)) fs.mkdirSync(resolved.dir, { recursive: true })
  fs.writeFileSync(resolved.skillPath, body.content, 'utf-8')
  return success(c)
})

// PATCH /skills/:id — Enable or disable a skill without deleting its prompt file
app.patch('/*', async (c) => {
  const resolved = resolveSkillDir(c.req.path.slice('/api/v1/skills/'.length))
  if (!resolved) return badRequest(c, 'Invalid skill id')
  if (!fs.existsSync(resolved.skillPath)) return badRequest(c, 'Skill not found')
  if (isLockedSkill(readSkillAttrs(resolved.skillPath))) return forbidden(c, 'Skill is locked')
  const body = await c.req.json()
  if (typeof body.enabled !== 'boolean') return badRequest(c, 'enabled must be boolean')
  const content = fs.readFileSync(resolved.skillPath, 'utf-8')
  fs.writeFileSync(resolved.skillPath, replaceFrontmatterValue(content, 'enabled', body.enabled ? 'true' : 'false'), 'utf-8')
  return success(c, { id: resolved.id, enabled: body.enabled })
})

// POST /skills — Create new skill directory
app.post('/', async (c) => {
  const body = await c.req.json()
  const { id, name, description } = body
  const resolved = resolveSkillDir(id)
  if (!resolved) return badRequest(c, 'Skill id is required')
  if (isStyleOrUseSkillId(resolved.id)) return badRequest(c, 'Cannot create style/use skills from settings')

  if (fs.existsSync(resolved.dir)) return badRequest(c, 'Skill already exists')

  fs.mkdirSync(resolved.dir, { recursive: true })
  const content = `---
name: ${name || resolved.id}
description: ${description || ''}
enabled: true
---

# ${name || resolved.id}

Write your skill content here.
`
  fs.writeFileSync(resolved.skillPath, content, 'utf-8')
  return success(c, { id: resolved.id, name: name || resolved.id, description: description || '', enabled: true })
})

// DELETE /skills/:id — Delete a skill directory after explicit UI confirmation.
app.delete('/*', async (c) => {
  const resolved = resolveSkillDir(c.req.path.slice('/api/v1/skills/'.length))
  if (!resolved) return badRequest(c, 'Invalid skill id')
  if (!fs.existsSync(resolved.skillPath)) return badRequest(c, 'Skill not found')
  if (isLockedSkill(readSkillAttrs(resolved.skillPath))) return forbidden(c, 'Skill is locked')
  if (hasNestedSkillFile(resolved.dir, resolved.skillPath)) {
    return badRequest(c, 'Skill has child skills. Delete child skills first.')
  }
  fs.rmSync(resolved.dir, { recursive: true, force: false })
  return success(c, { id: resolved.id, deleted: true })
})

export default app
