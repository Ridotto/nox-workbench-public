import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test, { after, afterEach, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-video-generation-'))
process.env.DB_PATH = path.join(tempDir, 'video-generation.db')
process.env.STORAGE_PATH = path.join(tempDir, 'storage')

const videoBytes = Buffer.from('stub video bytes')
const stubServer = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`)

  if (req.method === 'POST' && url.pathname === '/v1/video_generation') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      video_url: 'https://dashscope.aliyuncs.com/asset/stub-video.mp4',
    }))
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/v3/contents/generations/tasks') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      video_url: 'https://dashscope.aliyuncs.com/asset/stub-video.mp4',
    }))
    return
  }

  if (req.method === 'GET' && url.pathname === '/asset/stub-video.mp4') {
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': String(videoBytes.length),
    })
    res.end(videoBytes)
    return
  }

  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'not found', path: url.pathname }))
})

await new Promise<void>((resolve) => {
  stubServer.listen(0, '127.0.0.1', () => resolve())
})
const stubAddress = stubServer.address()
if (!stubAddress || typeof stubAddress === 'string') throw new Error('Failed to start stub video server')
const stubPort = stubAddress.port

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  generateVideo,
  recoverStuckVideoGenerations,
  __setVideoGenerationHook_FOR_TESTS,
  __setVideoGenerationTiming_FOR_TESTS,
} = await import('../src/services/video-generation.js')
const { recoverStuckImageGenerations } = await import('../src/services/image-generation.js')
const {
  getEpisodeVideoCapabilities,
  getEpisodeStoryboardDurationRange,
  getPublicVideoCapabilities,
  normalizeStoryboardDuration,
  normalizeVideoAspectRatioForConfig,
  normalizeVideoDurationForConfig,
  normalizeVideoResolutionForConfig,
} = await import('../src/services/video-capabilities.js')
const { now } = await import('../src/utils/response.js')
const { __setRemoteAddressResolverForTests } = await import('../src/utils/storage.js')
const {
  ensureEpisodeStoryboardVersion,
  lockEpisodeStoryboardVersion,
} = await import('../src/services/storyboard-versions.js')
const videosRoute = (await import('../src/routes/videos.js')).default
const aiConfigsRoute = (await import('../src/routes/aiConfigs.js')).default
const webhooksRoute = (await import('../src/routes/webhooks.js')).default

const capturedVideoRequests: any[] = []

async function withGeneratedVideoFetch<T>(
  run: () => Promise<T>,
  options: { onVideoDownload?: () => void | Promise<void> } = {},
): Promise<T> {
  const originalFetch = globalThis.fetch
  capturedVideoRequests.length = 0
  __setRemoteAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }])
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = String(url)
    if (init?.method === 'POST' && (
      rawUrl.includes('/v1/video_generation')
      || rawUrl.includes('/api/v3/contents/generations/tasks')
      || rawUrl.includes('/v1/cool/generate')
    )) {
      capturedVideoRequests.push({
        url: rawUrl,
        body: init.body ? JSON.parse(String(init.body)) : null,
      })
    }
    if (init?.method === 'POST' && rawUrl.includes('/v1/cool/generate')) {
      return new Response(JSON.stringify({
        video_url: 'https://dashscope.aliyuncs.com/asset/stub-video.mp4',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (rawUrl.includes('/v1/cool/task/')) {
      return new Response(JSON.stringify({
        status: 'success',
        result: {
          url: 'https://dashscope.aliyuncs.com/asset/stub-video.mp4',
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (rawUrl === 'https://dashscope.aliyuncs.com/asset/stub-video.mp4') {
      await options.onVideoDownload?.()
      return new Response(videoBytes, {
        status: 200,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(videoBytes.length),
        },
      })
    }
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
    __setRemoteAddressResolverForTests()
  }
}

after(async () => {
  await new Promise<void>((resolve, reject) => {
    stubServer.close((err) => {
      if (err) reject(err)
      else resolve()
    })
  })
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

afterEach(() => {
  __setVideoGenerationHook_FOR_TESTS()
  __setVideoGenerationTiming_FOR_TESTS()
})

beforeEach(() => {
  db.delete(schema.videoMerges).run()
  db.delete(schema.videoGenerations).run()
  db.delete(schema.imageGenerations).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.episodeStageRuns).run()
  db.delete(schema.episodeQueueTasks).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.props).run()
  db.delete(schema.characters).run()
  db.delete(schema.scenes).run()
  db.delete(schema.episodes).run()
  db.delete(schema.dramas).run()
})

function seedVideoGenerationFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '视频生成测试项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'minimax',
    name: 'Stub Video',
    baseUrl: `http://127.0.0.1:${stubPort}`,
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-video']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const videoConfigId = Number(configRes.lastInsertRowid)

  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    videoConfigId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)

	  return {
	    dramaId,
	    episodeId,
	    storyboardId: Number(storyboardRes.lastInsertRowid),
	    storyboardVersionId: version.id,
	    videoConfigId,
	  }
	}

function seedVideoRouteReferenceFixture() {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: '视频发送引用校验项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'minimax',
    name: 'Stub Video References',
    baseUrl: `http://127.0.0.1:${stubPort}`,
    apiKey: 'stub-key',
    model: JSON.stringify(['stub-video']),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const videoConfigId = Number(configRes.lastInsertRowid)

  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    videoConfigId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)

  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: '旧走廊',
    time: '夜',
    prompt: '冷色顶灯，地面潮湿',
    imageUrl: 'static/images/hallway.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: '林雨',
    imageUrl: 'static/images/linyu.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const propId = Number(db.insert(schema.props).values({
    dramaId,
    name: '旧钥匙',
    imageUrl: 'static/images/key.jpg',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const storyboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    sceneId,
    title: '门前停步',
    description: '林雨停在旧走廊门前',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const secondStoryboardId = Number(db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 2,
    sceneId,
    title: '门前掏钥匙',
    description: '林雨掏出钥匙',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  db.insert(schema.storyboardCharacters).values({ storyboardId, characterId }).run()
  db.insert(schema.storyboardProps).values([
    { storyboardId, propId },
    { storyboardId: secondStoryboardId, propId },
  ]).run()

  const segmentId = Number(db.insert(schema.segments).values({
    episodeId,
    storyboardVersionId: version.id,
    segmentNumber: 1,
    title: '走廊逼近',
    description: '两个镜头组成走廊逼近',
    storyContext: '林雨在旧走廊门前停步，随后掏出旧钥匙准备开门。',
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.segmentStoryboards).values([
    { segmentId, storyboardId, position: 1, createdAt: ts },
    { segmentId, storyboardId: secondStoryboardId, position: 2, createdAt: ts },
  ]).run()

  const customRepairShotId = Number(db.insert(schema.customRepairShots).values({
    episodeId,
    storyboardVersionId: version.id,
    title: '门把手补拍',
    description: '手指按下门把手',
    status: 'approved',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.assets).values({
    dramaId,
    episodeId,
    name: '补拍手势',
    category: 'custom_reference',
    type: 'image',
    localPath: 'static/images/repair-hand.jpg',
    storyboardNum: customRepairShotId,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  return {
    customRepairShotId,
    dramaId,
    episodeId,
    segmentId,
    storyboardId,
    storyboardVersionId: version.id,
    videoConfigId,
  }
}

async function waitFor(check: () => boolean, timeoutMs = 5_000, intervalMs = 50) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error('Timed out waiting for async video generation')
}

test('video route rejects deprecated production_action video_prompt before provider work', async () => {
  const { dramaId, storyboardId } = seedVideoRouteReferenceFixture()

  const response = await videosRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: dramaId,
      production_action: 'video_prompt',
      prompt: '用户补充：旧入口不应再隐藏重写',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.equal(body.message, 'production_action_deprecated')
  assert.equal(db.select().from(schema.videoGenerations).all().length, 0)
})

test('video route rejects empty prompt without compile cache', async () => {
  const { dramaId, storyboardId } = seedVideoRouteReferenceFixture()

  const response = await videosRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: dramaId,
      prompt: '   ',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /prompt is required/)
  assert.equal(db.select().from(schema.videoGenerations).all().length, 0)
})

test('video route honors explicit config_id over episode default config', async () => {
  const { dramaId, storyboardId, videoConfigId: episodeDefaultVideoConfigId } = seedVideoRouteReferenceFixture()
  const ts = now()
  const explicitConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'minimax',
    name: 'Explicit Video Config',
    baseUrl: `http://127.0.0.1:${stubPort}`,
    apiKey: 'stub-key-explicit',
    model: JSON.stringify(['explicit-video']),
    priority: 1,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  assert.notEqual(explicitConfigId, episodeDefaultVideoConfigId)
  await withGeneratedVideoFetch(async () => {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        drama_id: dramaId,
        prompt: '风格：写实短剧\n\n镜头 1：\n画面：林雨停在旧走廊门前。',
        config_id: explicitConfigId,
      }),
    })
    assert.equal(response.status, 201)
    const body = await response.json() as any
    assert.equal(body.data.videoConfigId, explicitConfigId)
    assert.equal(body.data.model, 'explicit-video')
    const generationId = Number(body.data.id)
    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })
    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    assert.equal(generation.videoConfigId, explicitConfigId)
    assert.equal(generation.model, 'explicit-video')
  })
})

test('video route forwards camelCase multimodal reference urls to Cool provider payload', async () => {
  const { dramaId, storyboardId } = seedVideoRouteReferenceFixture()
  const ts = now()
  const coolConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'cool',
    name: 'Cool Video Config',
    baseUrl: `http://127.0.0.1:${stubPort}`,
    apiKey: 'stub-key-cool',
    model: JSON.stringify(['seedance_2_fast']),
    settings: JSON.stringify({ protocol: 'cool' }),
    priority: 1,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  await withGeneratedVideoFetch(async () => {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        drama_id: dramaId,
        prompt: '风格：写实短剧\n\n镜头 1：\n画面：门外的脚步声先传进来。',
        config_id: coolConfigId,
        referenceMode: 'all_in_one',
        referenceVideoUrls: ['https://example.com/ref-video.mp4'],
        referenceAudioUrls: ['https://example.com/ref-audio.wav'],
      }),
    })

    assert.equal(response.status, 201)
    const body = await response.json() as any
    const generationId = Number(body.data.id)
    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })

    assert.deepEqual(capturedVideoRequests[0]?.body?.files || [], [
      { url: 'https://example.com/ref-video.mp4', type: 'video' },
      { url: 'https://example.com/ref-audio.wav', type: 'audio' },
    ])
  })
})

test('video route preserves requested aspect ratio and resolution aliases', async () => {
  const { dramaId, storyboardId } = seedVideoRouteReferenceFixture()

  await withGeneratedVideoFetch(async () => {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        drama_id: dramaId,
        prompt: '风格：写实短剧\n\n镜头 1：\n画面：林雨在旧走廊停步。',
        aspectRatio: '16:9',
        videoResolution: '1080p',
      }),
    })

    assert.equal(response.status, 201)
    const body = await response.json() as any
    assert.equal(body.data.aspectRatio, '16:9')
    assert.equal(body.data.resolution, '1080p')
    const generationId = Number(body.data.id)
    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })
    const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    assert.equal(row.aspectRatio, '16:9')
    assert.equal(row.resolution, '1080p')
    assert.match(capturedVideoRequests[0]?.body?.content?.[0]?.text || '', /--ratio 16:9/)
    assert.match(capturedVideoRequests[0]?.body?.content?.[0]?.text || '', /--resolution 1080p/)
  })
})

test('storyboard video route validates @references before provider submission', async () => {
  const { dramaId, storyboardId } = seedVideoRouteReferenceFixture()

  const invalid = await videosRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: dramaId,
      prompt: '风格：写实短剧\n\n镜头 1：\n画面：@不存在 从门后出现。',
    }),
  })
  assert.equal(invalid.status, 400)
  const invalidBody = await invalid.json() as any
  assert.match(invalidBody.message, /@不存在/)
  assert.equal(db.select().from(schema.videoGenerations).all().length, 0)

  await withGeneratedVideoFetch(async () => {
	    const valid = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        drama_id: dramaId,
        prompt: '风格：写实短剧\n\n镜头 1：\n画面：@林雨 在 @旧走廊 握紧 @旧钥匙。',
        reference_image_urls: ['static/images/linyu.jpg', 'static/images/not-allowed.jpg'],
      }),
    })
    assert.equal(valid.status, 201)
    const body = await valid.json() as any
    assert.deepEqual(JSON.parse(body.data.referenceImageUrls || '[]'), ['static/images/linyu.jpg'])
    const generationId = body.data.id
    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })
  })
})

test('segment video route validates @references before provider submission', async () => {
  const { dramaId, segmentId } = seedVideoRouteReferenceFixture()

  const invalid = await videosRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      segment_id: segmentId,
      target_type: 'segment',
      drama_id: dramaId,
      prompt: '风格：写实短剧\n\n镜头 1：\n画面：@不存在 从门后出现。',
    }),
  })

  assert.equal(invalid.status, 400)
  const invalidBody = await invalid.json() as any
  assert.match(invalidBody.message, /@不存在/)
  assert.equal(db.select().from(schema.videoGenerations).all().length, 0)

  await withGeneratedVideoFetch(async () => {
    const valid = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        segment_id: segmentId,
        target_type: 'segment',
        drama_id: dramaId,
	        prompt: '风格：写实短剧\n\n镜头 1：\n画面：@林雨 在 @旧走廊 握紧 @旧钥匙。',
	        reference_image_urls: ['static/images/key.jpg', 'static/images/not-allowed.jpg'],
	        reference_snapshot: [
	          { refName: '旧钥匙', kind: 'prop', imageUrl: 'static/images/key.jpg' },
	        ],
	      }),
	    })
    assert.equal(valid.status, 201)
    const body = await valid.json() as any
    assert.deepEqual(JSON.parse(body.data.referenceImageUrls || '[]'), ['static/images/key.jpg'])
	    assert.equal(body.data.imageUrl, 'static/images/key.jpg')
	    const generationId = body.data.id
	    await waitFor(() => {
	      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
	      return row?.status === 'completed'
	    })
	    assert.match(capturedVideoRequests[0]?.body?.content?.[0]?.text || '', /参考素材映射：/)
	    assert.match(capturedVideoRequests[0]?.body?.content?.[0]?.text || '', /图片1 = 旧钥匙，道具参考/)
	    assert.doesNotMatch(capturedVideoRequests[0]?.body?.content?.[0]?.text || '', /@旧钥匙/)
	    assert.match(capturedVideoRequests[0]?.body?.content?.[0]?.text || '', /生成指令：\n风格：写实短剧/)
	  })
	})

test('provider prompt uses prompt-order image numbering and strips internal @ tags', async () => {
  const { dramaId, storyboardId } = seedVideoRouteReferenceFixture()

  await withGeneratedVideoFetch(async () => {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        drama_id: dramaId,
        prompt: '画面：@旧钥匙 被 @林雨 握住，@旧走廊 冷光压低。\n台词1（林雨，低声）：林雨别怕。',
      }),
    })
    assert.equal(response.status, 201)
    const body = await response.json() as any
    assert.deepEqual(JSON.parse(body.data.referenceImageUrls || '[]'), [
      'static/images/key.jpg',
      'static/images/linyu.jpg',
      'static/images/hallway.jpg',
    ])
    const generationId = body.data.id
    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })

    const providerText = capturedVideoRequests[0]?.body?.content?.[0]?.text || ''
    assert.match(providerText, /图片1 = 旧钥匙，道具参考/)
    assert.match(providerText, /图片2 = 林雨，角色参考/)
    assert.match(providerText, /图片3 = 旧走廊（夜），场景参考/)
    assert.match(providerText, /生成指令：\n画面：旧钥匙 被 林雨 握住，旧走廊（夜） 冷光压低。/)
    assert.match(providerText, /台词1（林雨，低声）：林雨别怕。/)
    assert.doesNotMatch(providerText, /@林雨|@旧钥匙|@旧走廊/)
  })
})

test('custom repair video route validates @references before provider submission', async () => {
  const { customRepairShotId, dramaId } = seedVideoRouteReferenceFixture()

  const invalid = await videosRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      custom_repair_shot_id: customRepairShotId,
      target_type: 'custom_shot_repair',
      drama_id: dramaId,
      prompt: '风格：写实短剧\n\n镜头 1：\n画面：@不存在 从门后出现。',
    }),
  })

  assert.equal(invalid.status, 400)
  const invalidBody = await invalid.json() as any
  assert.match(invalidBody.message, /@不存在/)
  assert.equal(db.select().from(schema.videoGenerations).all().length, 0)

  await withGeneratedVideoFetch(async () => {
    const valid = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        custom_repair_shot_id: customRepairShotId,
        target_type: 'custom_shot_repair',
        drama_id: dramaId,
        prompt: '风格：写实短剧\n\n镜头 1：\n画面：参考 @补拍手势 完成门把手补拍。',
        reference_image_urls: ['static/images/repair-hand.jpg', 'static/images/not-allowed.jpg'],
      }),
    })
    assert.equal(valid.status, 201)
    const body = await valid.json() as any
    assert.deepEqual(JSON.parse(body.data.referenceImageUrls || '[]'), ['static/images/repair-hand.jpg'])
    assert.equal(body.data.imageUrl, 'static/images/repair-hand.jpg')
    const generationId = body.data.id
    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })
  })
})

test('sync video completion writes storyboard video_url back for UI consumers', async () => {
  const { dramaId, episodeId, storyboardId, videoConfigId } = seedVideoGenerationFixture()

  await withGeneratedVideoFetch(async () => {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '同步视频生成测试 prompt',
      aspectRatio: '9:16',
      resolution: '720p',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })

    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()

	    assert.equal(generation.status, 'completed')
	    assert.equal(generation.episodeId, episodeId)
	    assert.equal(generation.storyboardVersionId, storyboard.storyboardVersionId)
		    assert.equal(generation.aspectRatio, '9:16')
    assert.equal(generation.resolution, '720p')
    assert.equal(generation.fps, null)
    assert.ok(generation.localPath?.startsWith('static/videos/'))
    assert.equal(storyboard.videoUrl, generation.localPath)
    assert.equal(storyboard.selectedVideoGenId, generation.id)
	  })
	})

test('video generation clamps below-min duration by current model capability without changing storyboard duration', async () => {
  const { dramaId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  db.update(schema.aiServiceConfigs)
    .set({
      settings: JSON.stringify({
        protocol: 'minimax',
        video_capabilities: {
          min_duration_seconds: 3,
          max_duration_seconds: 8,
        },
      }),
      updatedAt: now(),
    })
    .where(eq(schema.aiServiceConfigs.id, videoConfigId))
    .run()
  db.update(schema.storyboards)
    .set({ duration: 2, videoDuration: 2, updatedAt: now() })
    .where(eq(schema.storyboards.id, storyboardId))
    .run()

  await withGeneratedVideoFetch(async () => {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '低于模型最短时长的单镜头视频',
      duration: 1,
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })

    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    assert.equal(generation.duration, 3)
    assert.equal(storyboard.duration, 2)
    assert.equal(storyboard.videoDuration, 3)
    assert.match(capturedVideoRequests[0]?.body?.content?.[0]?.text || '', /--dur 3/)
  })
})

test('shot repair video completion replaces current storyboard video while preserving older versions', async () => {
  const { dramaId, storyboardId, storyboardVersionId, videoConfigId } = seedVideoGenerationFixture()

  await withGeneratedVideoFetch(async () => {
    const primaryGenerationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '主镜头视频版本',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, primaryGenerationId)).all()
      return row?.status === 'completed'
    })

    const repairGenerationId = await generateVideo({
      storyboardId,
      dramaId,
      targetType: 'shot_repair',
      prompt: '单镜头补救视频版本',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, repairGenerationId)).all()
      return row?.status === 'completed'
    })

    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    const rows = db.select().from(schema.videoGenerations)
      .where(eq(schema.videoGenerations.storyboardId, storyboardId))
      .all()

    assert.equal(storyboard.selectedVideoGenId, repairGenerationId)
    assert.equal(rows.length, 2)
    assert.deepEqual(rows.map(row => row.storyboardVersionId), [storyboardVersionId, storyboardVersionId])

    const listResponse = await videosRoute.request(`/?storyboard_id=${storyboardId}`)
    assert.equal(listResponse.status, 200)
    const listBody = await listResponse.json() as any
    assert.deepEqual(
      listBody.data.map((item: any) => item.id).sort((a: number, b: number) => a - b),
      [primaryGenerationId, repairGenerationId],
    )

    const selectPrimaryResponse = await videosRoute.request(`/${primaryGenerationId}/select`, { method: 'POST' })
    assert.equal(selectPrimaryResponse.status, 200)
    const [afterSelect] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    assert.equal(afterSelect.selectedVideoGenId, primaryGenerationId)
  })
})

test('pipeline-owned completed video is kept as history but not enabled after queue stop', async () => {
  const { dramaId, episodeId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  const ts = now()
  const taskRes = db.insert(schema.episodeQueueTasks).values({
    dramaId,
    episodeId,
    taskType: 'pipeline',
    status: 'running',
    currentStage: 'video_generation',
    createdAt: ts,
    startedAt: ts,
  }).run()
  const pipelineQueueTaskId = Number(taskRes.lastInsertRowid)
  let stoppedDuringDownload = false

  await withGeneratedVideoFetch(async () => {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      pipelineQueueTaskId,
      prompt: '流水线停止后完成的视频',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed' && /流水线已停止/.test(row.errorMsg || '')
    })

    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    assert.equal(stoppedDuringDownload, true)
    assert.match(generation.localPath || '', /^static\/videos\//)
    assert.equal(storyboard.videoUrl, null)
    assert.equal(storyboard.selectedVideoGenId, null)
  }, {
    onVideoDownload: () => {
      if (stoppedDuringDownload) return
      stoppedDuringDownload = true
      db.update(schema.episodeQueueTasks)
        .set({ status: 'cancelled', completedAt: now(), errorMessage: 'Stopped by user' })
        .where(eq(schema.episodeQueueTasks.id, pipelineQueueTaskId))
        .run()
    },
  })
})

test('volcengine defaults to all-in-one references when reference mode is omitted', async () => {
  const ts = now()
  const dramaRes = db.insert(schema.dramas).values({
    title: 'Volcengine 引用模式测试',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const dramaId = Number(dramaRes.lastInsertRowid)

  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'volcengine',
    name: 'Stub Volcengine Video',
    baseUrl: `http://127.0.0.1:${stubPort}`,
    apiKey: 'stub-key',
    model: JSON.stringify(['doubao-seedance-2-0-260128']),
    settings: JSON.stringify({ protocol: 'volcengine' }),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const videoConfigId = Number(configRes.lastInsertRowid)

  const episodeRes = db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: '第1集',
    status: 'draft',
    videoConfigId,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const episodeId = Number(episodeRes.lastInsertRowid)

  const storyboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 1,
    title: '镜头1',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const storyboardId = Number(storyboardRes.lastInsertRowid)
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)

  await withGeneratedVideoFetch(async () => {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '默认全能参考测试',
      imageUrl: 'static/images/first.jpg',
      firstFrameUrl: 'static/images/first.jpg',
      lastFrameUrl: 'static/images/last.jpg',
      referenceImageUrls: ['static/images/char.jpg'],
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })

    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()

    assert.equal(generation.referenceMode, 'all_in_one')
    assert.equal(generation.fps, null)
    assert.deepEqual(JSON.parse(generation.referenceImageUrls || '[]'), [
      'static/images/first.jpg',
      'static/images/last.jpg',
      'static/images/char.jpg',
    ])
  })
})

test('video generation deduplicates and caps references by configured model ability', async () => {
  const { dramaId, storyboardId } = seedVideoGenerationFixture()
  const ts = now()
  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'volcengine',
    name: 'Stub Volcengine capped refs',
    baseUrl: `http://127.0.0.1:${stubPort}`,
    apiKey: 'stub-key',
    model: JSON.stringify(['doubao-seedance-2-0-260128']),
    settings: JSON.stringify({
      protocol: 'volcengine',
      video_capabilities: { max_reference_images: 3 },
    }),
    priority: 100,
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await withGeneratedVideoFetch(async () => {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '参考图上限裁剪测试',
      referenceMode: 'all_in_one',
      imageUrl: 'static/images/a.jpg',
      referenceImageUrls: [
        'static/images/a.jpg',
        'static/images/b.jpg',
        '',
        'static/images/c.jpg',
        'static/images/d.jpg',
      ],
      configId: Number(configRes.lastInsertRowid),
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })

    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    assert.deepEqual(JSON.parse(generation.referenceImageUrls || '[]'), [
      'static/images/a.jpg',
      'static/images/b.jpg',
      'static/images/c.jpg',
    ])
    assert.equal(generation.imageUrl, 'static/images/a.jpg')
  })
})

test('async video poll request timeout retries and eventually fails instead of hanging', async () => {
  const { dramaId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  const originalFetch = globalThis.fetch
  let pollRequests = 0

  __setVideoGenerationTiming_FOR_TESTS({
    pollIntervalMs: 1,
    pollFetchTimeoutMs: 20,
    pollMaxAttempts: 2,
  })

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = String(url)
    const method = String(init?.method || 'GET').toUpperCase()
    if (method === 'POST' && rawUrl.includes('/v1/video_generation')) {
      return new Response(JSON.stringify({ task_id: 'hung-poll-task' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (method === 'GET' && rawUrl.includes('/v1/video_generation/task/hung-poll-task')) {
      pollRequests += 1
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
          return
        }
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }, { once: true })
      })
    }
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '轮询请求超时测试',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'failed' && /Poll request timed out after 1s/.test(row.errorMsg || '')
    }, 1_000, 10)

    assert.equal(pollRequests, 2)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('video submit request timeout fails instead of leaving a blank task processing forever', async () => {
  const { dramaId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  const originalFetch = globalThis.fetch
  let submitRequests = 0

  __setVideoGenerationTiming_FOR_TESTS({
    submitFetchTimeoutMs: 20,
  })

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = String(url)
    const method = String(init?.method || 'GET').toUpperCase()
    if (method === 'POST' && rawUrl.includes('/v1/video_generation')) {
      submitRequests += 1
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
          return
        }
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }, { once: true })
      })
    }
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '提交请求超时测试',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'failed' && /视频平台提交请求超时/.test(row.errorMsg || '')
    }, 1_000, 10)

    const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    assert.equal(row.taskId, null)
    assert.equal(submitRequests, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('video route rejects deleting generated video history entries', async () => {
  const { dramaId, storyboardId, storyboardVersionId } = seedVideoGenerationFixture()
  const ts = now()
  const generationRes = db.insert(schema.videoGenerations).values({
	    dramaId,
	    storyboardId,
	    storyboardVersionId,
	    provider: 'minimax',
    prompt: '待删除历史',
    model: 'stub-video',
    localPath: 'static/videos/history.mp4',
    status: 'completed',
    createdAt: ts,
    updatedAt: ts,
    completedAt: ts,
  }).run()
  const generationId = Number(generationRes.lastInsertRowid)

  const listBefore = await videosRoute.request(`/?storyboard_id=${storyboardId}`)
  assert.equal(listBefore.status, 200)
  const beforeBody = await listBefore.json() as any
  assert.equal(beforeBody.data.some((item: any) => item.id === generationId), true)

  const deleteResponse = await videosRoute.request(`/${generationId}`, { method: 'DELETE' })
  assert.equal(deleteResponse.status, 400)
  const deleteBody = await deleteResponse.json() as any
  assert.match(deleteBody.message, /已生成视频不删除/)

  const [stored] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
  assert.equal(stored.localPath, 'static/videos/history.mp4')
  assert.equal(stored.deletedAt, null)

  const listAfter = await videosRoute.request(`/?storyboard_id=${storyboardId}`)
  assert.equal(listAfter.status, 200)
  const afterBody = await listAfter.json() as any
  assert.equal(afterBody.data.some((item: any) => item.id === generationId), true)
})

test('video route rejects a storyboard generation with mismatched drama_id', async () => {
  const { storyboardId } = seedVideoGenerationFixture()
  const ts = now()
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '另一个视频项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)

  const response = await videosRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyboard_id: storyboardId,
      drama_id: otherDramaId,
      prompt: '跨项目视频生成不应被允许',
    }),
  })

  assert.equal(response.status, 400)
  const body = await response.json() as any
  assert.match(body.message, /storyboard drama/)
  assert.equal(db.select().from(schema.videoGenerations).all().length, 0)
})

test('video route normalizes storyboard target alias before provider work', async () => {
  const { dramaId, storyboardId } = seedVideoGenerationFixture()

  await withGeneratedVideoFetch(async () => {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        drama_id: dramaId,
        target_type: 'storyboard',
        prompt: '兼容 storyboard 目标别名',
      }),
    })

    assert.equal(response.status, 201)
    const body = await response.json() as any
    const generationId = body.data.id
    assert.equal(body.data.targetType, 'storyboard_legacy')

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed'
    })

    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    assert.equal(generation.targetType, 'storyboard_legacy')
    assert.equal(storyboard.selectedVideoGenId, generationId)
    assert.equal(storyboard.videoUrl, generation.localPath)
  })
})

test('video route rejects unsupported target types before provider work', async () => {
  const { dramaId, storyboardId } = seedVideoGenerationFixture()
  const originalFetch = globalThis.fetch
  let generateRequests = 0

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = String(url)
    if (rawUrl.includes('/v1/video_generation') || rawUrl.includes('/api/v3/contents/generations/tasks')) {
      generateRequests += 1
    }
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        drama_id: dramaId,
        target_type: 'storyboard_new',
        prompt: '未知目标类型不应调用 provider',
      }),
    })

    assert.equal(response.status, 400)
    const body = await response.json() as any
    assert.match(body.message, /Unsupported video generation target type/)
    assert.equal(db.select().from(schema.videoGenerations).all().length, 0)
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(generateRequests, 0)
})

test('video route does not reuse a processing generation from another drama on the same storyboard id', async () => {
  const { dramaId, storyboardId, storyboardVersionId } = seedVideoGenerationFixture()
  const ts = now()
  const otherDramaRes = db.insert(schema.dramas).values({
    title: '脏数据视频项目',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const otherDramaId = Number(otherDramaRes.lastInsertRowid)
  const staleRes = db.insert(schema.videoGenerations).values({
	    dramaId: otherDramaId,
	    storyboardId,
	    storyboardVersionId,
	    provider: 'minimax',
    prompt: '其他项目的处理中任务',
    model: 'stub-video',
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const staleGenerationId = Number(staleRes.lastInsertRowid)

  await withGeneratedVideoFetch(async () => {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        prompt: '当前项目应新建视频任务',
      }),
    })

    assert.equal(response.status, 201)
    const body = await response.json() as any
    assert.equal(body.data.reused_existing, false)
    assert.notEqual(body.data.id, staleGenerationId)
    assert.equal(body.data.dramaId, dramaId)

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, body.data.id)).all()
      return row?.status === 'completed'
    })
  })

  const [stale] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, staleGenerationId)).all()
  assert.equal(stale.status, 'processing')
  assert.equal(stale.dramaId, otherDramaId)
})

test('video route releases legacy null-target processing rows before repeated storyboard generation', async () => {
  const { dramaId, storyboardId, storyboardVersionId } = seedVideoGenerationFixture()
  const ts = now()
  const legacyRes = db.insert(schema.videoGenerations).values({
    dramaId,
    storyboardId,
    storyboardVersionId,
    targetType: null,
    provider: 'minimax',
    prompt: '旧空目标处理中任务',
    model: 'stub-video',
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const legacyGenerationId = Number(legacyRes.lastInsertRowid)

  await withGeneratedVideoFetch(async () => {
    const response = await videosRoute.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storyboard_id: storyboardId,
        prompt: '新的视频生成意图',
      }),
    })

    assert.equal(response.status, 201)
    const body = await response.json() as any
    assert.equal(body.data.reused_existing, false)
    assert.notEqual(body.data.id, legacyGenerationId)

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, body.data.id)).all()
      return row?.status === 'completed'
    })
  })

  const [legacy] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, legacyGenerationId)).all()
  assert.equal(legacy.status, 'superseded')
  assert.match(legacy.errorMsg || '', /更新的视频生成任务/)
})

test('video route allows repeated generation attempts for the same storyboard target', async () => {
  const { dramaId, storyboardId } = seedVideoGenerationFixture()
  let generateRequests = 0

  await withGeneratedVideoFetch(async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/v1/video_generation')) generateRequests += 1
      return originalFetch(url, init)
    }) as typeof fetch

    try {
      const firstResponse = await videosRoute.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storyboard_id: storyboardId,
          prompt: '第一次视频生成',
        }),
      })
      const secondResponse = await videosRoute.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storyboard_id: storyboardId,
          prompt: '第二次视频生成',
        }),
      })

      assert.equal(firstResponse.status, 201)
      assert.equal(secondResponse.status, 201)
      const firstBody = await firstResponse.json() as any
      const secondBody = await secondResponse.json() as any
      assert.equal(firstBody.data.reused_existing, false)
      assert.equal(secondBody.data.reused_existing, false)
      assert.notEqual(firstBody.data.id, secondBody.data.id)
      assert.equal(firstBody.data.dramaId, dramaId)
      assert.equal(secondBody.data.dramaId, dramaId)

      await waitFor(() => {
        const rows = db.select().from(schema.videoGenerations).all()
        return rows.filter(row => row.storyboardId === storyboardId && row.status === 'completed').length === 2
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  assert.equal(generateRequests, 2)
})

test('delayed video generation stops before provider call when the project is deleted', async () => {
  const { dramaId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  const originalFetch = globalThis.fetch
  let generateRequests = 0

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes('/v1/video_generation')) generateRequests += 1
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '删除项目后不应调用视频模型',
      configId: videoConfigId,
      startDelayMs: 50,
    })

    db.update(schema.dramas)
      .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
      .where(eq(schema.dramas.id, dramaId))
      .run()

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'failed' && /生成任务目标已失效/.test(row.errorMsg || '')
    })
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(generateRequests, 0)
})

test('video generation rechecks target after preparing references before provider call', async () => {
  const { dramaId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  const originalFetch = globalThis.fetch
  let generateRequests = 0

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = String(url)
    if (rawUrl.includes('/v1/video_generation') || rawUrl.includes('/api/v3/contents/generations/tasks')) {
      generateRequests += 1
    }
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    __setVideoGenerationHook_FOR_TESTS((event) => {
      if (event !== 'after-reference-normalize') return
      db.update(schema.dramas)
        .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
        .where(eq(schema.dramas.id, dramaId))
        .run()
    })
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '参考图准备后项目被删除',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'failed' && /生成任务目标已失效/.test(row.errorMsg || '')
    })
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(generateRequests, 0)
})

test('video generation rechecks target after remote download before marking completed', async () => {
  const { dramaId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  let deletedDuringDownload = false

  await withGeneratedVideoFetch(async () => {
    const generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '下载完成前项目被删除',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed' && /生成任务目标已失效/.test(row.errorMsg || '')
    })

    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    assert.equal(deletedDuringDownload, true)
    assert.equal(generation.videoUrl, 'https://dashscope.aliyuncs.com/asset/stub-video.mp4')
    assert.match(generation.localPath || '', /^static\/videos\//)
    assert.equal(storyboard.videoUrl, null)
    assert.equal(storyboard.selectedVideoGenId, null)
  }, {
    onVideoDownload: () => {
      if (deletedDuringDownload) return
      deletedDuringDownload = true
      db.update(schema.dramas)
        .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
        .where(eq(schema.dramas.id, dramaId))
        .run()
    },
  })
})

test('async video completion keeps downloaded file and stops polling when target apply fails', async () => {
  const { dramaId, storyboardId, videoConfigId } = seedVideoGenerationFixture()
  const originalFetch = globalThis.fetch
  let downloadRequests = 0
  let generationId = 0

  __setVideoGenerationTiming_FOR_TESTS({
    pollIntervalMs: 1,
    pollFetchTimeoutMs: 1_000,
    pollMaxAttempts: 3,
  })
  __setRemoteAddressResolverForTests(async () => [{ address: '8.8.8.8', family: 4 }])

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = String(url)
    const method = String(init?.method || 'GET').toUpperCase()
    if (method === 'POST' && rawUrl.includes('/v1/video_generation')) {
      return new Response(JSON.stringify({ task_id: 'apply-fails-after-download' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (method === 'GET' && rawUrl.includes('/v1/video_generation/task/apply-fails-after-download')) {
      return new Response(JSON.stringify({
        status: 'completed',
        video_url: 'https://dashscope.aliyuncs.com/asset/stub-video.mp4',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (rawUrl === 'https://dashscope.aliyuncs.com/asset/stub-video.mp4') {
      downloadRequests += 1
      if (generationId) {
        db.update(schema.videoGenerations)
          .set({ targetType: 'unsupported_after_download' })
          .where(eq(schema.videoGenerations.id, generationId))
          .run()
      }
      return new Response(videoBytes, {
        status: 200,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(videoBytes.length),
        },
      })
    }
    return originalFetch(url, init)
  }) as typeof fetch

  try {
    generationId = await generateVideo({
      storyboardId,
      dramaId,
      prompt: '写回失败后不应重复下载',
      configId: videoConfigId,
    })

    await waitFor(() => {
      const [row] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
      return row?.status === 'completed' && /写回目标失败/.test(row.errorMsg || '')
    }, 1_000, 10)

    await new Promise((resolve) => setTimeout(resolve, 30))
    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    assert.equal(downloadRequests, 1)
    assert.match(generation.localPath || '', /^static\/videos\//)
    assert.match(generation.errorMsg || '', /Unsupported video generation target type/)
    assert.equal(storyboard.videoUrl, null)
    assert.equal(storyboard.selectedVideoGenId, null)
  } finally {
    globalThis.fetch = originalFetch
    __setRemoteAddressResolverForTests()
  }
})

test('vidu webhook rechecks target after remote download before marking completed', async () => {
  const { dramaId, episodeId, storyboardId, storyboardVersionId } = seedVideoGenerationFixture()
  const ts = now()
  const taskId = 'vidu-task-after-download-stale'
  const generationRes = db.insert(schema.videoGenerations).values({
	    storyboardId,
	    storyboardVersionId,
	    episodeId,
    dramaId,
    taskId,
    provider: 'vidu',
    model: 'vidu-stub',
    prompt: 'webhook 下载完成前项目被删除',
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  }).run()
  const generationId = Number(generationRes.lastInsertRowid)
  let deletedDuringDownload = false

  await withGeneratedVideoFetch(async () => {
    const response = await webhooksRoute.request('/vidu', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task_id: taskId,
        state: 'success',
        video_url: 'https://dashscope.aliyuncs.com/asset/stub-video.mp4',
      }),
    })

    assert.equal(response.status, 200)
    const [generation] = db.select().from(schema.videoGenerations).where(eq(schema.videoGenerations.id, generationId)).all()
    const [storyboard] = db.select().from(schema.storyboards).where(eq(schema.storyboards.id, storyboardId)).all()
    assert.equal(deletedDuringDownload, true)
    assert.equal(generation.status, 'completed')
    assert.match(generation.errorMsg || '', /生成任务目标已失效/)
    assert.equal(generation.videoUrl, 'https://dashscope.aliyuncs.com/asset/stub-video.mp4')
    assert.match(generation.localPath || '', /^static\/videos\//)
    assert.equal(storyboard.videoUrl, null)
    assert.equal(storyboard.selectedVideoGenId, null)
  }, {
    onVideoDownload: () => {
      if (deletedDuringDownload) return
      deletedDuringDownload = true
      db.update(schema.dramas)
        .set({ deletedAt: now(), status: 'deleted', updatedAt: now() })
        .where(eq(schema.dramas.id, dramaId))
        .run()
    },
  })
})

test('video capabilities can be overridden from service config settings without schema changes', () => {
  const config = {
    provider: 'minimax',
    protocol: 'minimax',
    baseUrl: '',
    apiKey: '',
    model: 'stub-video',
    settings: {
      protocol: 'minimax',
      video_capabilities: {
        min_duration_seconds: 3,
        max_duration_seconds: 8,
        max_reference_images: 4,
        aspect_ratios: ['9:16'],
        resolutions: ['720p'],
        notes: ['项目内配置覆盖'],
      },
    },
  }

  const caps = getPublicVideoCapabilities(config)
  assert.deepEqual(caps.aspect_ratios, ['9:16'])
  assert.deepEqual(caps.resolutions, ['720p'])
  assert.deepEqual(caps.fps_options, [])
  assert.equal(caps.fps_support_method, 'unsupported')
  assert.equal(caps.min_duration_seconds, 3)
  assert.equal(caps.max_duration_seconds, 8)
  assert.equal(caps.max_reference_images, 4)
  assert.deepEqual(caps.notes, ['项目内配置覆盖'])
  assert.equal(normalizeVideoDurationForConfig(config, 1), 3)
  assert.equal(normalizeVideoDurationForConfig(config, 8), 8)
  assert.throws(() => normalizeVideoDurationForConfig(config, 9), /3-8s/)
  assert.equal(normalizeVideoAspectRatioForConfig(config, '9:16'), '9:16')
  assert.equal(normalizeVideoResolutionForConfig(config, '720p'), '720p')
  assert.throws(() => normalizeVideoAspectRatioForConfig(config, '16:9'), /不支持 16:9 画幅/)
  assert.throws(() => normalizeVideoResolutionForConfig(config, '1080p'), /不支持 1080p 分辨率/)
})

test('cool video capabilities follow model-specific documented limits', () => {
  const seedanceConfig = {
    provider: 'Cool',
    protocol: 'cool',
    baseUrl: '',
    apiKey: '',
    model: 'seedance_2',
    settings: { protocol: 'cool' },
  }
  const seedanceCaps = getPublicVideoCapabilities(seedanceConfig)
  assert.equal(seedanceCaps.min_duration_seconds, 4)
  assert.equal(seedanceCaps.max_duration_seconds, 15)
  assert.equal(seedanceCaps.max_reference_images, 9)
  assert.deepEqual(seedanceCaps.resolutions, ['480p', '720p', '1080p'])
  assert.equal(normalizeVideoResolutionForConfig(seedanceConfig, '1080p'), '1080p')

  const rsd2Config = {
    provider: 'Cool',
    protocol: 'cool',
    baseUrl: '',
    apiKey: '',
    model: 'r_sd2',
    settings: { protocol: 'cool' },
  }
  const rsd2Caps = getPublicVideoCapabilities(rsd2Config)
  assert.equal(rsd2Caps.min_duration_seconds, 10)
  assert.equal(rsd2Caps.max_duration_seconds, 15)
  assert.equal(rsd2Caps.max_reference_images, 9)
  assert.deepEqual(rsd2Caps.resolutions, ['480p', '720p'])
  assert.equal(normalizeVideoDurationForConfig(rsd2Config, 10), 10)
  assert.equal(normalizeVideoResolutionForConfig(rsd2Config, '720p'), '720p')
  assert.throws(() => normalizeVideoResolutionForConfig(rsd2Config, '1080p'), /不支持 1080p 分辨率/)

  const staleRsd2Config = {
    ...rsd2Config,
    settings: {
      protocol: 'cool',
      video_capabilities: {
        min_duration_seconds: 10,
        max_duration_seconds: 15,
        resolutions: ['720p', '1080p'],
      },
    },
  }
  const staleRsd2Caps = getPublicVideoCapabilities(staleRsd2Config)
  assert.equal(staleRsd2Caps.min_duration_seconds, 10)
  assert.deepEqual(staleRsd2Caps.resolutions, ['720p'])
})

test('episode video capabilities ignore deleted projects', () => {
  const { dramaId, episodeId } = seedVideoGenerationFixture()
  const ts = now()
  db.update(schema.dramas)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(schema.dramas.id, dramaId))
    .run()

  const caps = getEpisodeVideoCapabilities(episodeId)
  assert.equal(caps.fpsSupportMethod, 'unsupported')
  assert.deepEqual(caps.fpsOptions, [])
})

test('episode storyboard duration range resolves protocol from config settings', () => {
  const { episodeId } = seedVideoGenerationFixture()
  const ts = now()
  const configRes = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video',
    provider: 'Seedance UI Label',
    name: 'Seedance label with volcengine protocol',
    baseUrl: 'https://example.invalid',
    apiKey: 'stub-key',
    model: JSON.stringify(['doubao-seedance']),
    settings: JSON.stringify({
      protocol: 'volcengine',
      video_capabilities: {
        min_duration_seconds: 4,
        max_duration_seconds: 15,
      },
    }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  db.update(schema.episodes)
    .set({ videoConfigId: Number(configRes.lastInsertRowid), updatedAt: ts })
    .where(eq(schema.episodes.id, episodeId))
    .run()

  const range = getEpisodeStoryboardDurationRange(episodeId)

  assert.deepEqual(range, { minDurationSeconds: 1, maxDurationSeconds: 15 })
  assert.equal(normalizeStoryboardDuration(episodeId, 1), 1)
  assert.equal(normalizeStoryboardDuration(episodeId, 15), 15)
  assert.throws(() => normalizeStoryboardDuration(episodeId, 16), /分镜 duration 必须在 1-15s/)
})

test('video config route persists optional capability overrides in settings', async () => {
  const createResponse = await aiConfigsRoute.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_type: 'video',
      provider: 'minimax',
      protocol: 'minimax',
      name: 'MiniMax custom caps',
      base_url: 'https://example.com',
      api_key: 'test-key',
      model: ['video-01'],
      settings: {
        protocol: 'minimax',
        video_capabilities: {
          min_duration_seconds: 2,
          max_duration_seconds: 9,
          max_reference_images: 5,
          notes: ['UI override'],
        },
      },
    }),
  })
  assert.equal(createResponse.status, 201)
  const created = await createResponse.json() as any
  assert.deepEqual(created.data.video_capabilities.fps_options, [])
  assert.equal(created.data.video_capabilities.fps_support_method, 'unsupported')
  assert.equal(created.data.video_capabilities.max_duration_seconds, 9)
  assert.equal(created.data.video_capabilities.max_reference_images, 5)
  assert.deepEqual(created.data.settings.video_capabilities.notes, ['UI override'])

  const clearResponse = await aiConfigsRoute.request(`/${created.data.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protocol: 'minimax',
      settings: {
        protocol: 'minimax',
        video_capabilities: null,
      },
    }),
  })
  assert.equal(clearResponse.status, 200)

  const getResponse = await aiConfigsRoute.request(`/${created.data.id}`)
  assert.equal(getResponse.status, 200)
  const updated = await getResponse.json() as any
  assert.equal(updated.data.settings.video_capabilities, null)
  assert.deepEqual(updated.data.video_capabilities.fps_options, [])
  assert.equal(updated.data.video_capabilities.fps_support_method, 'unsupported')
  assert.equal(updated.data.video_capabilities.max_duration_seconds, 15)
  assert.equal(updated.data.video_capabilities.max_reference_images, 6)
})

test('startup recovery fails stale processing image and video tasks without touching fresh tasks', () => {
  const { dramaId, episodeId, storyboardId } = seedVideoGenerationFixture()
  const stale = new Date(Date.now() - 31 * 60 * 1000).toISOString()
  const interrupted = new Date(Date.now() - 3 * 60 * 1000).toISOString()
  const fresh = now()
  const freshStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 2,
    title: '镜头2',
    createdAt: fresh,
    updatedAt: fresh,
  }).run()
  const freshStoryboardId = Number(freshStoryboardRes.lastInsertRowid)
  const interruptedStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 3,
    title: '镜头3',
    createdAt: fresh,
    updatedAt: fresh,
  }).run()
  const interruptedStoryboardId = Number(interruptedStoryboardRes.lastInsertRowid)
  const nonCoolBlankStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 4,
    title: '镜头4',
    createdAt: fresh,
    updatedAt: fresh,
  }).run()
  const nonCoolBlankStoryboardId = Number(nonCoolBlankStoryboardRes.lastInsertRowid)
  const deepwlBlankStoryboardRes = db.insert(schema.storyboards).values({
    episodeId,
    storyboardNumber: 5,
    title: '镜头5',
    createdAt: fresh,
    updatedAt: fresh,
  }).run()
  const deepwlBlankStoryboardId = Number(deepwlBlankStoryboardRes.lastInsertRowid)
  const staleVideoRes = db.insert(schema.videoGenerations).values({
    storyboardId,
    episodeId,
    dramaId,
    provider: 'minimax',
    model: 'video-stub',
    prompt: '旧视频任务',
    status: 'processing',
    taskId: 'provider-task-stale',
    createdAt: stale,
    updatedAt: stale,
  }).run()
  const interruptedBlankVideoRes = db.insert(schema.videoGenerations).values({
    storyboardId: interruptedStoryboardId,
    episodeId,
    dramaId,
    provider: 'rw_sd',
    model: 'r_sd2',
    prompt: 'Cool 提交后中断的视频任务',
    status: 'processing',
    createdAt: interrupted,
    updatedAt: interrupted,
  }).run()
  const nonCoolBlankVideoRes = db.insert(schema.videoGenerations).values({
    storyboardId: nonCoolBlankStoryboardId,
    episodeId,
    dramaId,
    provider: 'minimax',
    model: 'video-stub',
    prompt: '非 Cool 提交后中断的视频任务',
    status: 'processing',
    createdAt: interrupted,
    updatedAt: interrupted,
  }).run()
  const deepwlBlankVideoRes = db.insert(schema.videoGenerations).values({
    storyboardId: deepwlBlankStoryboardId,
    episodeId,
    dramaId,
    provider: 'DeepWL / 多元探索 Seedance',
    model: 'doubao-seedance-2-0-260128',
    prompt: 'DeepWL 提交后中断的视频任务',
    status: 'processing',
    createdAt: interrupted,
    updatedAt: interrupted,
  }).run()
  const freshVideoRes = db.insert(schema.videoGenerations).values({
    storyboardId: freshStoryboardId,
    episodeId,
    dramaId,
    provider: 'minimax',
    model: 'video-stub',
    prompt: '新视频任务',
    status: 'processing',
    createdAt: fresh,
    updatedAt: fresh,
  }).run()
  const staleImageRes = db.insert(schema.imageGenerations).values({
    storyboardId,
    episodeId,
    dramaId,
    provider: 'minimax',
    model: 'image-stub',
    prompt: '旧图片任务',
    status: 'processing',
    createdAt: stale,
    updatedAt: stale,
  }).run()

  const videoRecovery = recoverStuckVideoGenerations()
  const imageRecovery = recoverStuckImageGenerations()

  assert.deepEqual(videoRecovery.ids, [
    Number(staleVideoRes.lastInsertRowid),
    Number(interruptedBlankVideoRes.lastInsertRowid),
    Number(deepwlBlankVideoRes.lastInsertRowid),
  ].sort((a, b) => a - b))
  assert.deepEqual(imageRecovery.ids, [Number(staleImageRes.lastInsertRowid)])
  const [staleVideo] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, Number(staleVideoRes.lastInsertRowid))).all()
  const [interruptedBlankVideo] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, Number(interruptedBlankVideoRes.lastInsertRowid))).all()
  const [nonCoolBlankVideo] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, Number(nonCoolBlankVideoRes.lastInsertRowid))).all()
  const [deepwlBlankVideo] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, Number(deepwlBlankVideoRes.lastInsertRowid))).all()
  const [freshVideo] = db.select().from(schema.videoGenerations)
    .where(eq(schema.videoGenerations.id, Number(freshVideoRes.lastInsertRowid))).all()
  const [staleImage] = db.select().from(schema.imageGenerations)
    .where(eq(schema.imageGenerations.id, Number(staleImageRes.lastInsertRowid))).all()
  assert.equal(staleVideo.status, 'failed')
  assert.match(staleVideo.errorMsg || '', /超过30分钟/)
  assert.equal(interruptedBlankVideo.status, 'failed')
  assert.match(interruptedBlankVideo.errorMsg || '', /还没有拿到视频平台任务号/)
  assert.equal(deepwlBlankVideo.status, 'failed')
  assert.match(deepwlBlankVideo.errorMsg || '', /还没有拿到视频平台任务号/)
  assert.equal(nonCoolBlankVideo.status, 'processing')
  assert.equal(staleImage.status, 'failed')
  assert.match(staleImage.errorMsg || '', /后端重启恢复/)
  assert.equal(freshVideo.status, 'processing')
})
