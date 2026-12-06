import assert from 'node:assert/strict'
import test from 'node:test'

const {
  getImageCapabilities,
  getPublicImageCapabilities,
  normalizeImageSizeForConfig,
} = await import('../src/services/image-capabilities.js')

const seedreamConfig = {
  provider: '火山方舟',
  protocol: 'volcengine',
  baseUrl: 'https://ark.cn-beijing.volces.com',
  apiKey: 'ark-test',
  model: 'doubao-seedream-4-5-251128',
}

test('Seedream 4.5 image capabilities expose human labels and provider sizes', () => {
  const caps = getPublicImageCapabilities(seedreamConfig)

  assert.equal(caps.default_size, '2560x1440')
  assert.ok(caps.size_options.some((item: any) => item.label === '9:16 · 2K' && item.size === '1440x2560'))
  assert.ok(caps.size_options.some((item: any) => item.label === '16:9 · 4K' && item.size === '3840x2160'))
  assert.equal(caps.strict_size_options, true)
  assert.equal(caps.max_reference_images, 6)
})

test('Seedream 4.5 image size validation rejects old low-pixel defaults', () => {
  assert.equal(normalizeImageSizeForConfig(seedreamConfig, undefined), '2560x1440')
  assert.equal(normalizeImageSizeForConfig(seedreamConfig, '1440x2560'), '1440x2560')
  assert.throws(
    () => normalizeImageSizeForConfig(seedreamConfig, '720x1280'),
    /当前图片模型不支持 720x1280/,
  )
})

test('image capabilities can be overridden from config settings', () => {
  const caps = getImageCapabilities({
    ...seedreamConfig,
    settings: {
      image_capabilities: {
        default_size: '2048x2048',
        max_reference_images: 3,
        size_options: [
          { label: '1:1 · 自定义', aspect_ratio: '1:1', resolution: '自定义', size: '2048x2048' },
        ],
      },
    },
  })

  assert.equal(caps.defaultSize, '2048x2048')
  assert.equal(caps.maxReferenceImages, 3)
  assert.deepEqual(caps.sizeOptions.map(item => item.label), ['1:1 · 自定义'])
})

test('generic image capabilities keep legacy custom sizes compatible', () => {
  const genericConfig = {
    provider: 'openai',
    protocol: 'openai',
    baseUrl: 'https://api.example.com',
    apiKey: 'sk-test',
    model: 'stub-image',
  }

  const caps = getImageCapabilities(genericConfig)
  assert.equal(caps.strictSizeOptions, false)
  assert.equal(normalizeImageSizeForConfig(genericConfig, '960x540'), '960x540')
})

test('GPT Image 2 capabilities expose only divisible-by-16 presets', () => {
  const image2Config = {
    provider: 'openai',
    protocol: 'openai',
    baseUrl: 'https://api.example.com',
    apiKey: 'sk-test',
    model: 'gpt-image-2',
  }

  const caps = getPublicImageCapabilities(image2Config)
  assert.equal(caps.default_size, '2048x1152')
  assert.equal(caps.strict_size_options, true)
  assert.ok(caps.size_options.some((item: any) => item.label === '16:9 · 2K' && item.size === '2048x1152'))
  assert.ok(caps.size_options.some((item: any) => item.label === '9:16 · 2K' && item.size === '1152x2048'))
  assert.ok(!caps.size_options.some((item: any) => item.size === '1920x1080'))
  assert.equal(normalizeImageSizeForConfig(image2Config, undefined), '2048x1152')
  assert.throws(
    () => normalizeImageSizeForConfig(image2Config, '1920x1080'),
    /当前图片模型不支持 1920x1080/,
  )
})

test('GPT Image 2 custom override still enforces provider size rules', () => {
  const image2Config = {
    provider: 'openai',
    protocol: 'openai',
    baseUrl: 'https://api.example.com',
    apiKey: 'sk-test',
    model: 'gpt-image-2-vip',
    settings: {
      image_capabilities: {
        default_size: '1920x1080',
        size_options: [
          { label: '16:9 · 旧配置', aspect_ratio: '16:9', resolution: '1080p', size: '1920x1080' },
        ],
      },
    },
  }

  assert.throws(
    () => normalizeImageSizeForConfig(image2Config, '1920x1080'),
    /宽高都必须是 16 的倍数/,
  )
})
