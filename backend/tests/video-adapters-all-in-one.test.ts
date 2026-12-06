import assert from 'node:assert/strict'
import test from 'node:test'

const { MiniMaxVideoAdapter } = await import('../src/services/adapters/minimax-video.js')
const { ViduVideoAdapter } = await import('../src/services/adapters/vidu-video.js')

test('MiniMaxVideoAdapter sends all-in-one references as reference images', () => {
  const adapter = new MiniMaxVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'minimax',
      baseUrl: 'https://api.minimax.example',
      apiKey: 'minimax-test',
      model: 'video-01',
      protocol: 'minimax',
    },
    {
      id: 1,
      model: 'video-01',
      prompt: '@HANNAH 测试视频',
      referenceMode: 'all_in_one',
      referenceImageUrls: JSON.stringify(['https://example.com/a.jpg', 'https://example.com/b.jpg']),
      referenceSnapshot: JSON.stringify([
        { refName: 'HANNAH', kind: 'character', imageUrl: 'https://example.com/a.jpg' },
      ]),
      aspectRatio: '16:9',
      duration: 5,
    },
  )

  assert.match(request.body.content[0].text, /参考素材映射：/)
  assert.match(request.body.content[0].text, /图片1 = HANNAH，角色参考/)
  assert.match(request.body.content[0].text, /图片2 = 参考图2，reference参考/)
  assert.deepEqual(request.body.content.slice(1), [
    { type: 'image_url', image_url: { url: 'https://example.com/a.jpg' }, role: 'reference_image' },
    { type: 'image_url', image_url: { url: 'https://example.com/b.jpg' }, role: 'reference_image' },
  ])
})

test('MiniMaxVideoAdapter explains first-last frame snapshots in model prompt text', () => {
  const adapter = new MiniMaxVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'minimax',
      baseUrl: 'https://api.minimax.example',
      apiKey: 'minimax-test',
      model: 'video-01',
      protocol: 'minimax',
    },
    {
      id: 3,
      model: 'video-01',
      prompt: '按首尾帧生成单镜头',
      referenceMode: 'first_last',
      firstFrameUrl: 'https://example.com/first.jpg',
      lastFrameUrl: 'https://example.com/last.jpg',
      referenceSnapshot: JSON.stringify({
        frames: [
          { refName: '首帧', kind: 'first_frame', imageUrl: 'https://example.com/first.jpg' },
          { refName: '尾帧', kind: 'last_frame', imageUrl: 'https://example.com/last.jpg' },
        ],
      }),
      aspectRatio: '9:16',
      duration: 5,
    },
  )

  assert.match(request.body.content[0].text, /参考素材映射：/)
  assert.match(request.body.content[0].text, /图片1 = 首帧，首帧参考/)
  assert.match(request.body.content[0].text, /图片2 = 尾帧，尾帧参考/)
  assert.match(request.body.content[0].text, /生成指令：\n按首尾帧生成单镜头/)
  assert.deepEqual(request.body.content.slice(1), [
    { type: 'image_url', image_url: { url: 'https://example.com/first.jpg' }, role: 'first_frame' },
    { type: 'image_url', image_url: { url: 'https://example.com/last.jpg' }, role: 'last_frame' },
  ])
})

test('ViduVideoAdapter sends all-in-one references through images', () => {
  const adapter = new ViduVideoAdapter()
  const request = adapter.buildGenerateRequest(
    {
      provider: 'vidu',
      baseUrl: 'https://api.vidu.example',
      apiKey: 'vidu-test',
      model: 'viduq3-turbo',
      protocol: 'vidu',
    },
    {
      id: 2,
      model: 'viduq3-turbo',
      prompt: '@PALACE 测试视频',
      referenceMode: 'all_in_one',
      referenceImageUrls: JSON.stringify(['https://example.com/a.jpg', 'https://example.com/b.jpg']),
      referenceSnapshot: JSON.stringify([
        { refName: 'PALACE', kind: 'scene', imageUrl: 'https://example.com/a.jpg' },
      ]),
      aspectRatio: '16:9',
      duration: 5,
    },
  )

  assert.match(request.body.prompt, /参考素材映射：/)
  assert.match(request.body.prompt, /图片1 = PALACE，场景参考/)
  assert.match(request.body.prompt, /图片2 = 参考图2，reference参考/)
  assert.deepEqual(request.body.images, [
    'https://example.com/a.jpg',
    'https://example.com/b.jpg',
  ])
})
