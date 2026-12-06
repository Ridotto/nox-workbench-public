import assert from 'node:assert/strict'
import test from 'node:test'

const { fetchProviderModels } = await import('../src/services/model-discovery.js')

const volcengineModelPayload = {
  data: [
    { id: 'doubao-lite-128k-240428', status: 'Shutdown', created: 1 },
    { id: 'doubao-seed-2-0-lite-260215', created: 10 },
    { id: 'doubao-seed-2-0-pro-260215', created: 30 },
    { id: 'doubao-embedding-vision-251215', created: 40 },
    { id: 'doubao-seedream-4-5-251128', created: 50 },
    { id: 'doubao-seedream-5-0-260128', created: 60 },
    { id: 'doubao-seedance-1-5-pro-251215', created: 70 },
    { id: 'doubao-seedance-2-0-260128', created: 80 },
    { id: 'doubao-seed-1-6-251015', status: 'Retiring', created: 90 },
  ],
}

test('volcengine text model discovery returns active text models only', async () => {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init })
    return new Response(JSON.stringify(volcengineModelPayload), { status: 200 })
  }) as typeof fetch

  try {
    const result = await fetchProviderModels({
      protocol: 'volcengine',
      serviceType: 'text',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
    })

    assert.equal(result.method, 'GET')
    assert.equal(result.queryUrl, 'https://ark.cn-beijing.volces.com/api/v3/models')
    assert.deepEqual(result.models, [
      'doubao-seed-2-0-pro-260215',
      'doubao-seed-2-0-lite-260215',
    ])
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.init?.method, 'GET')
    assert.equal(requests[0]?.init?.body, undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('volcengine image model discovery returns active Seedream models only', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    return new Response(JSON.stringify(volcengineModelPayload), { status: 200 })
  }) as typeof fetch

  try {
    const result = await fetchProviderModels({
      protocol: 'volcengine',
      serviceType: 'image',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
    })

    assert.deepEqual(result.models, [
      'doubao-seedream-5-0-260128',
      'doubao-seedream-4-5-251128',
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('volcengine video model discovery returns active Seedance models only', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    return new Response(JSON.stringify(volcengineModelPayload), { status: 200 })
  }) as typeof fetch

  try {
    const result = await fetchProviderModels({
      protocol: 'volcengine',
      serviceType: 'video',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
    })

    assert.deepEqual(result.models, [
      'doubao-seedance-2-0-260128',
      'doubao-seedance-1-5-pro-251215',
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('volcengine video model discovery uses profile fallback when model list has no Seedance rows', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({
      data: [
        { id: 'doubao-seed-2-0-pro-260215', created: 30 },
        { id: 'doubao-seedream-5-0-260128', created: 60 },
      ],
    }), { status: 200 })
  }) as typeof fetch

  try {
    const result = await fetchProviderModels({
      protocol: 'volcengine',
      serviceType: 'video',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      apiKey: 'ark-test',
    })

    assert.deepEqual(result.models, [
      'doubao-seedance-2-0-260128',
      'doubao-seedance-2-0-fast-260128',
      'doubao-seedance-1-5-pro-251215',
      'doubao-seedance-1-0-pro-250528',
      'doubao-seedance-1-0-pro-fast-251015',
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('cool video model discovery uses /v1/cool/models and filters video models', async () => {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init })
    return new Response(JSON.stringify({
      models: [
        { key: 'gpt_image_2', media_type: 'image' },
        { key: 'seedance_2_fast', media_type: 'video' },
        { key: 'seedance_2', media_type: 'video' },
        { key: 'r_sd2', media_type: 'video' },
        { key: 'kling_3_omni', media_type: 'video' },
      ],
    }), { status: 200 })
  }) as typeof fetch

  try {
    const result = await fetchProviderModels({
      protocol: 'cool',
      serviceType: 'video',
      baseUrl: 'https://api.mjapi.cc.cd',
      apiKey: 'test-key-cool-test',
    })

    assert.equal(result.method, 'GET')
    assert.equal(result.queryUrl, 'https://api.mjapi.cc.cd/v1/cool/models')
    assert.deepEqual(result.models, ['r_sd2', 'seedance_2', 'seedance_2_fast'])
    assert.equal((requests[0]?.init?.headers as Record<string, string>)?.Authorization, 'Bearer test-key-cool-test')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('custom model query endpoint supports future relays', async () => {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init })
    return new Response(JSON.stringify({
      models: [
        { id: 'relay-text-latest' },
        { name: 'relay-image-beta' },
      ],
    }), { status: 200 })
  }) as typeof fetch

  try {
    const result = await fetchProviderModels({
      protocol: 'future-relay',
      serviceType: 'text',
      baseUrl: 'https://relay.example.com/base',
      apiKey: 'relay-test',
      queryEndpoint: '/custom/models',
    })

    assert.equal(result.method, 'GET')
    assert.equal(result.queryUrl, 'https://relay.example.com/base/custom/models')
    assert.deepEqual(result.models, ['relay-image-beta', 'relay-text-latest'])
    assert.equal((requests[0]?.init?.headers as Record<string, string>)?.Authorization, 'Bearer relay-test')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('model discovery error includes provider reason', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({
      error: { message: 'invalid api key' },
    }), { status: 401, statusText: 'Unauthorized' })
  }) as typeof fetch

  try {
    await assert.rejects(
      fetchProviderModels({
        protocol: 'openai',
        serviceType: 'text',
        baseUrl: 'https://relay.example.com',
        apiKey: 'bad-key',
      }),
      /模型列表拉取失败（401）：invalid api key/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('model discovery timeout surfaces actionable reason', async () => {
  const originalFetch = globalThis.fetch
  const timeoutError = new Error('The operation was aborted due to timeout')
  timeoutError.name = 'TimeoutError'
  globalThis.fetch = (async () => {
    throw timeoutError
  }) as typeof fetch

  try {
    await assert.rejects(
      fetchProviderModels({
        protocol: 'openai',
        serviceType: 'text',
        baseUrl: 'https://slow-relay.example.com',
        apiKey: 'test-key',
      }),
      /模型列表拉取超时/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
