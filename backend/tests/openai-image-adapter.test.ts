import assert from 'node:assert/strict'
import test from 'node:test'

const { OpenAIImageAdapter } = await import('../src/services/adapters/openai-image.js')

test('OpenAIImageAdapter passes image quality through when provided', () => {
  const adapter = new OpenAIImageAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'openai',
      baseUrl: 'https://w.ciykj.cn',
      apiKey: 'test-key',
      model: 'gpt-image-2',
      protocol: 'openai',
    },
    {
      id: 1,
      model: 'gpt-image-2',
      prompt: 'test image',
      size: '3840x2160',
      quality: 'high',
    },
  )

  assert.equal(request.url, 'https://w.ciykj.cn/v1/images/generations')
  assert.equal(request.body.model, 'gpt-image-2')
  assert.equal(request.body.size, '3840x2160')
  assert.equal(request.body.quality, 'high')
})
