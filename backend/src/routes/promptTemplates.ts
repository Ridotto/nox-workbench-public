import { Hono } from 'hono'
import { badRequest, success } from '../utils/response.js'
import { listResolvedPromptTemplates, upsertPromptTemplate } from '../services/prompt-templates.js'

const app = new Hono()

app.get('/', async (c) => {
  const dramaId = Number(c.req.query('drama_id') || 0) || null
  return success(c, listResolvedPromptTemplates(dramaId))
})

app.put('/:templateType', async (c) => {
  const templateType = c.req.param('templateType') as any
  const body = await c.req.json()
  const content = String(body.content || '').trim()
  if (!content) return badRequest(c, 'content is required')
  const scopeType = body.scope_type === 'drama' ? 'drama' : 'global'
  const scopeId = scopeType === 'drama' ? Number(body.scope_id || 0) || null : null
  const provider = body.provider ? String(body.provider) : null
  upsertPromptTemplate({
    templateType,
    content,
    scopeType,
    scopeId,
    provider,
  })
  return success(c, listResolvedPromptTemplates(scopeId))
})

export default app
