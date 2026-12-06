import assert from 'node:assert/strict'
import test from 'node:test'

const { CoolVideoAdapter } = await import('../src/services/adapters/cool-video.js')

test('CoolVideoAdapter builds Seedance request with files references', () => {
  const adapter = new CoolVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'cool',
      baseUrl: 'https://api.mjapi.cc.cd',
      apiKey: 'test-key-cool-test',
      model: 'seedance_2_fast',
      protocol: 'cool',
      settings: {
        optimizePromptAsync: false,
        timeout: 1200,
      },
    },
    {
      id: 1,
      model: 'seedance_2_fast',
      prompt: '@HANNAH confronts @PALACE guard',
      referenceMode: 'all_in_one',
      referenceImageUrls: JSON.stringify(['https://example.com/hannah.jpg', 'https://example.com/palace.jpg']),
      referenceVideoUrls: JSON.stringify(['https://example.com/ref.mp4']),
      referenceAudioUrls: JSON.stringify(['https://example.com/song.mp3']),
      referenceSnapshot: JSON.stringify([
        { refName: 'HANNAH', kind: 'character', imageUrl: 'https://example.com/hannah.jpg' },
        { refName: 'PALACE', kind: 'scene', imageUrl: 'https://example.com/palace.jpg' },
      ]),
      duration: 8,
      aspectRatio: '9:16',
      resolution: '1080p',
    },
  )

  assert.equal(request.url, 'https://api.mjapi.cc.cd/v1/cool/generate')
  assert.equal(request.method, 'POST')
  assert.equal(request.headers.Authorization, 'Bearer test-key-cool-test')
  assert.equal(request.body.model, 'seedance_2_fast')
  assert.equal(request.body.ratio, '9:16')
  assert.equal(request.body.duration, 8)
  assert.equal(request.body.resolution, '1080p')
  assert.equal(request.body.optimizePromptAsync, false)
  assert.equal(request.body.timeout, 1200)
  assert.match(String(request.body.prompt), /@图片1 = HANNAH/)
  assert.match(String(request.body.prompt), /@图片2 = PALACE/)
  assert.deepEqual(request.body.files, [
    { url: 'https://example.com/hannah.jpg', type: 'image' },
    { url: 'https://example.com/palace.jpg', type: 'image' },
    { url: 'https://example.com/ref.mp4', type: 'video' },
    { url: 'https://example.com/song.mp3', type: 'audio' },
  ])
})

test('CoolVideoAdapter parses async task and poll result', () => {
  const adapter = new CoolVideoAdapter()

  assert.deepEqual(adapter.parseGenerateResponse({
    task_id: 'cool-task-1',
    status: 'pending',
  }), {
    isAsync: true,
    taskId: 'cool-task-1',
  })
  assert.throws(
    () => adapter.parseGenerateResponse({ status: 'ok' }),
    /Cool 平台没有返回 task_id/,
  )

  const request = adapter.buildPollRequest({
    provider: 'cool',
    baseUrl: 'https://api.mjapi.cc.cd',
    apiKey: 'test-key-cool-test',
    model: 'seedance_2_fast',
    protocol: 'cool',
  }, 'cool-task-1')

  assert.equal(request.url, 'https://api.mjapi.cc.cd/v1/cool/task/cool-task-1')
  assert.equal(request.method, 'GET')
  assert.equal(request.headers.Authorization, 'Bearer test-key-cool-test')

  assert.deepEqual(adapter.parsePollResponse({
    status: 'success',
    result: {
      url: 'https://cdn-ap.cool.tv/videos/a.mp4',
      transcoder_url: 'https://cdn-ap.cool.tv/videos/a_tc.mp4',
    },
  }), {
    status: 'completed',
    videoUrl: 'https://cdn-ap.cool.tv/videos/a.mp4',
  })

  assert.deepEqual(adapter.parsePollResponse({
    status: 'failed',
    error: 'content rejected',
  }), {
    status: 'failed',
    error: 'content rejected',
  })
})

test('CoolVideoAdapter normalizes unsafe optional video values', () => {
  const adapter = new CoolVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'cool',
      baseUrl: 'https://api.mjapi.cc.cd/v1/cool',
      apiKey: 'test-key-cool-test',
      model: '',
      protocol: 'cool',
    },
    {
      id: 2,
      prompt: 'fallback model',
      referenceMode: 'none',
      duration: 99,
      resolution: '2K',
    },
  )

  assert.equal(request.url, 'https://api.mjapi.cc.cd/v1/cool/generate')
  assert.equal(request.body.model, 'seedance_2_fast')
  assert.equal(request.body.duration, 15)
  assert.equal(request.body.resolution, '720p')
  assert.equal('files' in request.body, false)
})

test('CoolVideoAdapter clamps r_sd2 to documented Cool limits', () => {
  const adapter = new CoolVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'cool',
      baseUrl: 'https://api.mjapi.cc.cd',
      apiKey: 'test-key-cool-test',
      model: 'r_sd2',
      protocol: 'cool',
    },
    {
      id: 3,
      prompt: 'r_sd2 limits',
      referenceMode: 'none',
      duration: 10,
      resolution: '1080p',
    },
  )

  assert.equal(request.url, 'https://api.mjapi.cc.cd/v1/cool/generate')
  assert.equal(request.body.model, 'r_sd2')
  assert.equal(request.body.duration, 10)
  assert.equal(request.body.resolution, '720p')
})
