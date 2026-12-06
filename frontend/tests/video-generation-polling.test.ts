import test from 'node:test'
import assert from 'node:assert/strict'
import { createVideoGenerationPollCheck } from '../app/composables/workbench/videoGenerationPolling.ts'

test('video generation poll check refreshes history and stops on failed status', async () => {
  const calls: string[] = []
  let failedMessage = ''
  const check = createVideoGenerationPollCheck({
    generationId: 42,
    loadGeneration: async (id) => {
      calls.push(`load:${id}`)
      return { id, status: 'failed', error_msg: 'provider rejected model' }
    },
    refreshHistory: async () => {
      calls.push('refresh')
    },
    onFailed: (message) => {
      failedMessage = message
      calls.push('failed')
    },
  })

  const done = await check()

  assert.equal(done, true)
  assert.equal(failedMessage, 'provider rejected model')
  assert.deepEqual(calls, ['load:42', 'refresh', 'failed'])
})
