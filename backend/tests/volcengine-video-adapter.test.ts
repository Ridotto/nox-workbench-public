import assert from 'node:assert/strict'
import test from 'node:test'

const { VolcEngineVideoAdapter } = await import('../src/services/adapters/volcengine-video.js')

test('VolcEngineVideoAdapter builds all-in-one payload with official reference roles', () => {
  const adapter = new VolcEngineVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'volcengine',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
      model: 'doubao-seedance-2-0-260128',
      protocol: 'volcengine',
    },
    {
      id: 1,
      model: 'doubao-seedance-2-0-260128',
      prompt: '@hannah 走进 @PALACE',
      referenceMode: 'all_in_one',
      referenceImageUrls: JSON.stringify(['https://example.com/ref1.jpg', 'https://example.com/ref2.jpg']),
      referenceSnapshot: JSON.stringify([
        { refName: 'HANNAH', kind: 'character', imageUrl: 'https://example.com/ref1.jpg' },
        { refName: 'PALACE', kind: 'scene', imageUrl: 'https://example.com/ref2.jpg' },
      ]),
      referenceVideoUrls: JSON.stringify(['https://example.com/ref-video.mp4']),
      referenceAudioUrls: JSON.stringify(['https://example.com/ref-audio.mp3']),
      duration: 8,
      aspectRatio: '16:9',
      resolution: '1080p',
    },
  )

  assert.equal(request.url, 'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks')
  assert.match(request.body.content[0].text, /参考素材映射：/)
  assert.match(request.body.content[0].text, /图片1 = HANNAH，角色参考/)
  assert.match(request.body.content[0].text, /图片2 = PALACE，场景参考/)
  assert.match(request.body.content[0].text, /生成指令：\nHANNAH 走进 PALACE/)
  assert.deepEqual(request.body.content, [
    { type: 'text', text: request.body.content[0].text },
    { type: 'image_url', image_url: { url: 'https://example.com/ref1.jpg' }, role: 'reference_image' },
    { type: 'image_url', image_url: { url: 'https://example.com/ref2.jpg' }, role: 'reference_image' },
    { type: 'video_url', video_url: { url: 'https://example.com/ref-video.mp4' }, role: 'reference_video' },
    { type: 'audio_url', audio_url: { url: 'https://example.com/ref-audio.mp3' }, role: 'reference_audio' },
  ])
  assert.equal(request.body.duration, 8)
  assert.equal(request.body.ratio, '16:9')
  assert.equal(request.body.resolution, '1080p')
})

test('VolcEngineVideoAdapter falls back to Seedance 2.0 when model is not provided', () => {
  const adapter = new VolcEngineVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'volcengine',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
      model: '',
      protocol: 'volcengine',
    },
    {
      id: 2,
      model: '',
      prompt: '默认模型测试',
      referenceMode: 'none',
    },
  )

  assert.equal(request.body.model, 'doubao-seedance-2-0-260128')
})

test('VolcEngineVideoAdapter keeps Seedance 2.0 15s duration', () => {
  const adapter = new VolcEngineVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'volcengine',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
      model: 'doubao-seedance-2-0-260128',
      protocol: 'volcengine',
    },
    {
      id: 3,
      prompt: '15 秒测试',
      referenceMode: 'none',
      duration: 15,
      resolution: '720p',
    },
  )

  assert.equal(request.body.duration, 15)
  assert.equal(request.body.resolution, '720p')
})
