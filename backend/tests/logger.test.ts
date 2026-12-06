import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'

const { requestLogger, errorHandler } = await import('../src/middleware/logger.js')

function withCapturedConsole<T>(run: () => Promise<T> | T) {
  const logs: string[] = []
  const errors: string[] = []
  const originalLog = console.log
  const originalError = console.error
  console.log = (...args: unknown[]) => { logs.push(args.map((item) => String(item)).join(' ')) }
  console.error = (...args: unknown[]) => { errors.push(args.map((item) => String(item)).join(' ')) }
  return Promise.resolve()
    .then(run)
    .then((result) => ({ result, logs, errors }))
    .finally(() => {
      console.log = originalLog
      console.error = originalError
    })
}

function createApp() {
  const app = new Hono()
  app.use('*', requestLogger)
  app.onError(errorHandler)
  app.post('/configs', async (c) => {
    const body = await c.req.json()
    return c.json({ ok: true, body })
  })
  app.get('/boom', () => {
    throw new Error('provider failed: token=abc123 Authorization=Bearer super-secret secret=my-secret')
  })
  app.get('/bad', () => {
    const err: Error & { status?: number } = new Error('缺少 video_config_id')
    err.status = 400
    throw err
  })
  return app
}

test('request logger redacts sensitive request body fields', async () => {
  const app = createApp()
  const payload = {
    api_key: 'plain-secret',
    nested: {
      authorization: 'Bearer nested-secret',
      refresh_token: 'refresh-secret',
    },
    prompt: 'keep me',
  }

  const { result, logs } = await withCapturedConsole(() => app.request('/configs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }))

  assert.equal(result.status, 200)
  const joined = logs.join('\n')
  assert.match(joined, /\[redacted\]/)
  assert.doesNotMatch(joined, /plain-secret/)
  assert.doesNotMatch(joined, /nested-secret/)
  assert.doesNotMatch(joined, /refresh-secret/)
  assert.match(joined, /keep me/)
})

test('error handler keeps detailed messages visible but redacts secrets in logs and responses', async () => {
  const app = createApp()

  const { result, errors } = await withCapturedConsole(() => app.request('/boom'))
  assert.equal(result.status, 500)
  const body = await result.json() as { message: string }
  assert.match(body.message, /\[redacted\]/)
  assert.doesNotMatch(body.message, /abc123|super-secret|my-secret/)

  const joined = errors.join('\n')
  assert.match(joined, /\[redacted\]/)
  assert.doesNotMatch(joined, /abc123|super-secret|my-secret/)
})

test('error handler keeps readable 4xx business errors', async () => {
  const app = createApp()
  const response = await app.request('/bad')
  assert.equal(response.status, 400)
  const body = await response.json() as { message: string }
  assert.equal(body.message, '缺少 video_config_id')
})
