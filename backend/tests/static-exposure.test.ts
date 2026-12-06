import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-static-exposure-'))
const dataDir = path.join(tempDir, 'data')
const staticDir = path.join(dataDir, 'static')

mkdirSync(staticDir, { recursive: true })
writeFileSync(path.join(staticDir, 'asset.jpg'), 'fake-jpg-bytes')
writeFileSync(path.join(dataDir, 'huobao_drama.db'), 'fake-db-bytes')
writeFileSync(path.join(dataDir, '.app-key'), 'super-secret')

const app = new Hono()
app.use('/static/*', serveStatic({
  root: staticDir,
  rewriteRequestPath: (requestPath) => requestPath.replace(/^\/static\//, '/'),
}))

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

test('serves files inside data/static/', async () => {
  const response = await app.request('/static/asset.jpg')

  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'fake-jpg-bytes')
})

test('does not serve data/huobao_drama.db via /static/huobao_drama.db', async () => {
  const response = await app.request('/static/huobao_drama.db')

  assert.notEqual(response.status, 200)
})

test('does not serve data/.app-key via /static/.app-key', async () => {
  const response = await app.request('/static/.app-key')

  assert.notEqual(response.status, 200)
})

test('blocks literal dot-dot traversal', async () => {
  const response = await app.request('/static/../huobao_drama.db')

  assert.notEqual(response.status, 200)
})

test('blocks URL-encoded dot-dot traversal', async () => {
  const response = await app.request('/static/%2e%2e/huobao_drama.db')

  assert.notEqual(response.status, 200)
})
