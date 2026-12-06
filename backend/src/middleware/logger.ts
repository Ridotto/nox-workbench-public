import type { ErrorHandler, MiddlewareHandler } from 'hono'

const colors = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
}

function statusColor(status: number): string {
  if (status >= 500) return colors.red
  if (status >= 400) return colors.yellow
  if (status >= 300) return colors.cyan
  return colors.green
}

function formatTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function truncate(value: string, max = 500) {
  return value.length > max ? `${value.slice(0, max)}...` : value
}

function isSensitiveKey(key: string) {
  return /(authorization|api[_-]?key|token|secret|password|access[_-]?token|refresh[_-]?token)/i.test(key)
}

function redactSensitiveText(text: string) {
  return text
    .replace(/\b(Bearer|Token)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
    .replace(/([?&](?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|secret|password|authorization)=)[^&]+/gi, '$1[redacted]')
    .replace(/("(?:api[_-]?key|apiKey|token|secret|password|authorization|access[_-]?token|refresh[_-]?token)"\s*:\s*")([^"]*)"/gi, '$1[redacted]"')
    .replace(/((?:api[_-]?key|apiKey|token|secret|password|authorization|access[_-]?token|refresh[_-]?token)\s*[:=]\s*)([^,\s}]+)/gi, '$1[redacted]')
}

function sanitizeLogValue(value: unknown): unknown {
  if (value == null) return value
  if (typeof value === 'string') return redactSensitiveText(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item) => sanitizeLogValue(item))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key) ? '[redacted]' : sanitizeLogValue(item)
    }
    return out
  }
  return String(value)
}

function sanitizeBodyText(raw: string) {
  if (!raw) return ''
  try {
    return JSON.stringify(sanitizeLogValue(JSON.parse(raw)))
  } catch {
    return redactSensitiveText(raw)
  }
}

/**
 * 全局日志中间件 — 打印请求方法/路径/状态/耗时/请求体
 */
export const requestLogger: MiddlewareHandler = async (c, next) => {
  const method = c.req.method
  const path = c.req.path
  const start = performance.now()

  // 打印请求
  const time = formatTime()
  let bodyInfo = ''
  if (['POST', 'PUT', 'PATCH'].includes(method)) {
    try {
      const clone = c.req.raw.clone()
      const text = await clone.text()
      if (text) {
        const truncated = truncate(sanitizeBodyText(text))
        bodyInfo = `\n  ${colors.dim}body: ${truncated}${colors.reset}`
      }
    } catch {}
  }

  console.log(`${colors.dim}${time}${colors.reset} ${colors.cyan}${method}${colors.reset} ${path}${bodyInfo}`)

  await next()

  const ms = (performance.now() - start).toFixed(0)
  const status = c.res.status
  const sc = statusColor(status)
  console.log(`${colors.dim}${time}${colors.reset} ${colors.cyan}${method}${colors.reset} ${path} ${sc}${status}${colors.reset} ${colors.dim}${ms}ms${colors.reset}`)
}

/**
 * 全局错误处理 — 捕获未处理异常，打印完整堆栈
 */
export const errorHandler: ErrorHandler = (err: any, c) => {
  const status = err.status || 500
  const safeMessage = redactSensitiveText(err?.message || 'Internal Server Error')
  const safeStack = redactSensitiveText(err?.stack || safeMessage || String(err))
  console.error(`${colors.red}[ERROR]${colors.reset} ${c.req.method} ${c.req.path}`)
  console.error(safeStack)
  return c.json({ code: status, message: safeMessage }, status)
}
