import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getBugReportDiagnostics,
  recordBugReportActionEvent,
  recordBugReportApiEvent,
  recordBugReportConsoleEvent,
  resetBugReportDiagnosticsForTests,
  sanitizeBugDiagnosticValue,
} from '../app/composables/useBugReportDiagnostics.ts'

test('bug report diagnostics redact secrets recursively', () => {
  const sanitized = sanitizeBugDiagnosticValue({
    api_key: 'test-key-secret-value-1234567890',
    nested: {
      authorization: 'Bearer secret-token-value-1234567890',
      url: 'https://example.com/callback?token=raw-secret-token',
      prompt: 'safe prompt',
    },
  })

  const text = JSON.stringify(sanitized)
  assert.match(text, /safe prompt/)
  assert.match(text, /redacted/)
  assert.doesNotMatch(text, /test-key-secret-value|secret-token-value|raw-secret-token/)
})

test('bug report diagnostics keep bounded recent API, action, and console events', () => {
  resetBugReportDiagnosticsForTests()
  for (let i = 0; i < 35; i += 1) {
    recordBugReportApiEvent({ path: `/api/${i}`, status: 200 })
  }
  for (let i = 0; i < 55; i += 1) {
    recordBugReportActionEvent({ type: 'click', target: { text: `button ${i}` } })
    recordBugReportConsoleEvent({ type: 'error', message: `error ${i}` })
  }

  const diagnostics = getBugReportDiagnostics() as any
  assert.equal(diagnostics.recent_api.length, 30)
  assert.equal(diagnostics.recent_api[0].path, '/api/5')
  assert.equal(diagnostics.recent_actions.length, 50)
  assert.equal(diagnostics.recent_actions[0].target.text, 'button 5')
  assert.equal(diagnostics.recent_console.length, 50)
  assert.equal(diagnostics.recent_console[0].message, 'error 5')
})
