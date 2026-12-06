import assert from 'node:assert/strict'
import test from 'node:test'

const { DeepWLSeedanceVideoAdapter } = await import('../src/services/adapters/deepwl-seedance-video.js')

test('DeepWLSeedanceVideoAdapter builds Seedance 2.0 content plus metadata payload', () => {
  const adapter = new DeepWLSeedanceVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'deepwl-seedance',
      baseUrl: 'https://zx1.deepwl.net',
      apiKey: 'test-key-deepwl-test',
      model: 'doubao-seedance-2-0-260128',
      protocol: 'deepwl-seedance',
      settings: { generate_audio: true, return_last_frame: true },
    },
    {
      id: 1,
      model: 'doubao-seedance-2-0-260128',
      prompt: '@Hannah turns toward @Palace',
      referenceMode: 'all_in_one',
      referenceImageUrls: JSON.stringify(['https://example.com/hannah.jpg', 'https://example.com/palace.jpg']),
      referenceVideoUrls: JSON.stringify(['https://example.com/previous.mp4']),
      referenceAudioUrls: JSON.stringify(['https://example.com/voice.wav']),
      referenceSnapshot: JSON.stringify([
        { refName: 'Hannah', kind: 'character', imageUrl: 'https://example.com/hannah.jpg' },
        { refName: 'Palace', kind: 'scene', imageUrl: 'https://example.com/palace.jpg' },
      ]),
      duration: 8,
      aspectRatio: '9:16',
      resolution: '720p',
    },
  )

  assert.equal(request.url, 'https://zx1.deepwl.net/v1/video/generations')
  assert.equal(request.method, 'POST')
  assert.equal(request.headers.Authorization, 'Bearer test-key-deepwl-test')
  assert.equal(request.body.model, 'doubao-seedance-2-0-260128')
  assert.match(request.body.content[0].text, /参考素材映射：/)
  assert.match(request.body.content[0].text, /图片1 = Hannah，角色参考/)
  assert.match(request.body.content[0].text, /生成指令：\nHannah turns toward Palace/)
  assert.deepEqual(request.body.content.slice(1), [
    { type: 'image_url', image_url: { url: 'https://example.com/hannah.jpg' }, role: 'reference_image' },
    { type: 'image_url', image_url: { url: 'https://example.com/palace.jpg' }, role: 'reference_image' },
    { type: 'video_url', video_url: { url: 'https://example.com/previous.mp4' }, role: 'reference_video' },
    { type: 'audio_url', audio_url: { url: 'https://example.com/voice.wav' }, role: 'reference_audio' },
  ])
  assert.deepEqual(request.body.metadata, {
    duration: 8,
    resolution: '720p',
    ratio: '9:16',
    watermark: false,
    generate_audio: true,
    return_last_frame: true,
  })
})

test('DeepWLSeedanceVideoAdapter supports first and last frame roles', () => {
  const adapter = new DeepWLSeedanceVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'deepwl-seedance',
      baseUrl: 'https://zx1.deepwl.net/v1',
      apiKey: 'test-key-deepwl-test',
      model: '',
      protocol: 'deepwl-seedance',
    },
    {
      id: 2,
      prompt: '首尾帧测试',
      referenceMode: 'first_last',
      firstFrameUrl: 'https://example.com/first.jpg',
      lastFrameUrl: 'https://example.com/last.jpg',
      duration: 15,
      aspectRatio: '16:9',
      resolution: '1080p',
    },
  )

  assert.equal(request.url, 'https://zx1.deepwl.net/v1/video/generations')
  assert.equal(request.body.model, 'doubao-seedance-2-0-260128')
  assert.deepEqual(request.body.content.slice(1), [
    { type: 'image_url', image_url: { url: 'https://example.com/first.jpg' }, role: 'first_frame' },
    { type: 'image_url', image_url: { url: 'https://example.com/last.jpg' }, role: 'last_frame' },
  ])
  assert.equal(request.body.metadata.generate_audio, true)
  assert.equal(request.body.metadata.watermark, false)
})

test('DeepWLSeedanceVideoAdapter parses async task and poll result', () => {
  const adapter = new DeepWLSeedanceVideoAdapter()

  assert.deepEqual(adapter.parseGenerateResponse({ task_id: 'task_xxx' }), {
    isAsync: true,
    taskId: 'task_xxx',
  })

  assert.deepEqual(adapter.parsePollResponse({
    code: 'success',
    data: {
      status: 'SUCCESS',
      data: {
        content: { video_url: 'https://zx1.deepwl.net/result.mp4' },
      },
    },
  }), {
    status: 'completed',
    videoUrl: 'https://zx1.deepwl.net/result.mp4',
  })

  assert.deepEqual(adapter.parsePollResponse({ data: { status: 'FAILURE', fail_reason: 'quota exceeded' } }), {
    status: 'failed',
    error: 'quota exceeded',
  })
})
