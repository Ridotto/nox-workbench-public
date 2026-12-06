import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'nox-bug-reports-'))
process.env.DB_PATH = path.join(tempDir, 'bug-reports.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const bugReportsRoute = (await import('../src/routes/bugReports.js')).default

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.bugReports).run()
})

test('creates bug report with Cloudflare email and sanitized diagnostics', async () => {
  const response = await bugReportsRoute.request('/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cf-Access-Authenticated-User-Email': 'sabrinawu.work@gmail.com',
      'User-Agent': 'NOX test browser',
    },
    body: JSON.stringify({
      title: '生成按钮没反应',
      description: '我点了故事板图生成，但是页面没有变化。',
      page_url: 'https://workbench.noxfilm.net/drama/1/episode/1',
      route_path: '/drama/1/episode/1',
      diagnostics: {
        api: [
          {
            method: 'POST',
            path: '/images',
            body: {
              api_key: 'test-key-secret-value-1234567890',
              prompt: 'safe prompt',
            },
          },
        ],
        console: ['Bearer secret-token-value-1234567890'],
      },
    }),
  })

  assert.equal(response.status, 201)
  const body = await response.json() as { data: { public_id: string } }
  assert.match(body.data.public_id, /^bug_[a-f0-9-]{8}/)

  const reports = db.select().from(schema.bugReports).all()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].reporterEmail, 'sabrinawu.work@gmail.com')
  assert.equal(reports[0].userAgent, 'NOX test browser')
  assert.equal(reports[0].title, '生成按钮没反应')
  assert.equal(reports[0].routePath, '/drama/1/episode/1')
  assert.match(reports[0].diagnostics || '', /safe prompt/)
  assert.match(reports[0].diagnostics || '', /redacted/)
  assert.doesNotMatch(reports[0].diagnostics || '', /test-key-secret-value|secret-token-value/)
})

test('rejects empty bug report descriptions', async () => {
  const response = await bugReportsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '空报告', description: '   ' }),
  })

  assert.equal(response.status, 400)
  const reports = db.select().from(schema.bugReports).all()
  assert.equal(reports.length, 0)
})
