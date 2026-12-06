import assert from 'node:assert/strict'
import test from 'node:test'
import { logTask, logTaskPayload } from '../src/utils/task-logger.js'

function captureConsoleLog(fn: () => void) {
  const original = console.log
  const lines: string[] = []
  console.log = (...args: any[]) => {
    lines.push(args.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join(' '))
  }
  try {
    fn()
  } finally {
    console.log = original
  }
  return lines.join('\n')
}

test('task logger redacts secret-looking meta strings', () => {
  const output = captureConsoleLog(() => {
    logTask('Test', 'meta', {
      authorization: 'Bearer token-test-secret-1234567890',
      callbackUrl: 'https://example.com/callback?token=raw-secret-token',
      note: 'use token-live-secret-1234567890 here',
    })
  })

  assert.doesNotMatch(output, /token-test-secret-1234567890/)
  assert.doesNotMatch(output, /raw-secret-token/)
  assert.doesNotMatch(output, /token-live-secret-1234567890/)
  assert.match(output, /\*\*\*/)
})

test('task logger payload redacts nested API keys and token-like values', () => {
  const output = captureConsoleLog(() => {
    logTaskPayload('Test', 'payload', {
      api_key: 'test-key-secret-value-1234567890',
      nested: {
        providerToken: 'token-secret-value-1234567890',
        text: 'safe text',
      },
    })
  })

  assert.doesNotMatch(output, /test-key-secret-value-1234567890/)
  assert.doesNotMatch(output, /token-secret-value-1234567890/)
  assert.match(output, /safe text/)
})
