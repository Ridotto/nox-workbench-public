import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { db, schema } from '../db/index.js'
import { badRequest, created, now } from '../utils/response.js'

const app = new Hono()

const MAX_TEXT = 4000
const MAX_SHORT_TEXT = 500
const MAX_JSON_TEXT = 200_000

function trimText(value: unknown, max = MAX_TEXT) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  return text.length > max ? text.slice(0, max) : text
}

function firstLine(value: string, fallback: string) {
  const line = value.split(/\r?\n/).map(item => item.trim()).find(Boolean)
  return trimText(line || fallback, 120) || fallback
}

function isSensitiveKey(key: string) {
  return /(authorization|api[_-]?key|apikey|token|secret|password|access[_-]?token|refresh[_-]?token|jwt|cookie)/i.test(key)
}

function redactSecretText(value: string) {
  return value
    .replace(/\b(Bearer|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\b(?:sk|rk|ak|pk|token|key)[-_][A-Za-z0-9._~+/=-]{12,}\b/gi, '[redacted]')
    .replace(/([?&](?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|secret|password|authorization|jwt|cookie)=)[^&\s]+/gi, '$1[redacted]')
}

function truncateString(value: string, max = 2000) {
  if (value.length <= max) return value
  const head = Math.max(80, Math.floor(max * 0.6))
  const tail = Math.max(40, max - head - 32)
  return `${value.slice(0, head)}...<trimmed>...${value.slice(-tail)}`
}

function sanitizeDiagnosticValue(value: unknown): unknown {
  if (value == null) return value
  if (typeof value === 'string') return truncateString(redactSecretText(value))
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.slice(0, 80).map(item => sanitizeDiagnosticValue(item))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key) ? '[redacted]' : sanitizeDiagnosticValue(raw)
    }
    return out
  }
  return String(value)
}

function serializeSafeJson(value: unknown) {
  try {
    const text = JSON.stringify(sanitizeDiagnosticValue(value ?? {}))
    return text.length > MAX_JSON_TEXT ? text.slice(0, MAX_JSON_TEXT) : text
  } catch {
    return '{}'
  }
}

function cloudflareUserEmail(c: any) {
  return trimText(
    c.req.header('Cf-Access-Authenticated-User-Email')
    || c.req.header('cf-access-authenticated-user-email')
    || c.req.header('CF-Access-Authenticated-User-Email')
    || '',
    320,
  )
}

app.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object') return badRequest(c, '问题报告格式不正确')

  const description = trimText((body as any).description)
  if (!description) return badRequest(c, '请先填写问题描述')

  const ts = now()
  const title = trimText((body as any).title, 120) || firstLine(description, '未命名问题')
  const publicId = `bug_${randomUUID().slice(0, 8)}`
  const diagnostics = serializeSafeJson((body as any).diagnostics)
  const clientContext = serializeSafeJson((body as any).client_context || (body as any).clientContext || {})

  const result = db.insert(schema.bugReports).values({
    publicId,
    title,
    description,
    expected: trimText((body as any).expected),
    actual: trimText((body as any).actual),
    severity: trimText((body as any).severity, 40) || 'normal',
    pageUrl: trimText((body as any).page_url || (body as any).pageUrl, 1000),
    routePath: trimText((body as any).route_path || (body as any).routePath, 1000),
    reporterEmail: cloudflareUserEmail(c),
    userAgent: trimText(c.req.header('user-agent') || '', MAX_SHORT_TEXT),
    clientContext,
    diagnostics,
    status: 'open',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  return created(c, {
    id: Number(result.lastInsertRowid),
    public_id: publicId,
    created_at: ts,
  })
})

export default app
