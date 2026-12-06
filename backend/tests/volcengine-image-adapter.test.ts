import assert from 'node:assert/strict'
import test from 'node:test'

const { VolcEngineImageAdapter } = await import('../src/services/adapters/volcengine-image.js')

test('VolcEngineImageAdapter passes selected Seedream size directly', () => {
  const adapter = new VolcEngineImageAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'volcengine',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
      model: 'doubao-seedream-4-5-251128',
      protocol: 'volcengine',
    },
    {
      id: 1,
      model: 'doubao-seedream-4-5-251128',
      prompt: 'test scene',
      size: '3840x2160',
    },
  )

  assert.equal(request.url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  assert.equal(request.body.size, '3840x2160')
  assert.equal('width' in request.body, false)
  assert.equal('height' in request.body, false)
})
