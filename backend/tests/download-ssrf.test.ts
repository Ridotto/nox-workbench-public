import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, afterEach } from 'node:test'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-download-ssrf-'))
const originalStoragePath = process.env.STORAGE_PATH
process.env.STORAGE_PATH = path.join(tempDir, 'static')

const { assertSafeRemoteUrl, downloadFile, __setRemoteAddressResolverForTests } = await import('../src/utils/storage.js')

after(() => {
  if (originalStoragePath === undefined) delete process.env.STORAGE_PATH
  else process.env.STORAGE_PATH = originalStoragePath
  rmSync(tempDir, { recursive: true, force: true })
})

afterEach(() => {
  __setRemoteAddressResolverForTests()
})

const publicResolver = async () => [{ address: '8.8.8.8', family: 4 }]

test('rejects loopback IPv4 remote downloads', () => {
  assert.throws(() => assertSafeRemoteUrl('http://127.0.0.1:6379/'), /拒绝内网/)
})

test('rejects localhost hostnames before DNS lookup', () => {
  assert.throws(() => assertSafeRemoteUrl('http://localhost:6379/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://assets.localhost/file.png'), /拒绝内网/)
})

test('rejects cloud metadata endpoint literals', () => {
  assert.throws(() => assertSafeRemoteUrl('http://169.254.169.254/latest/meta-data/'), /拒绝内网/)
})

test('rejects private RFC1918 IPv4 literals', () => {
  assert.throws(() => assertSafeRemoteUrl('http://10.0.0.1/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://172.20.0.5/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://192.168.1.1/admin'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://198.18.0.79/generated.png'), /拒绝内网/)
})

test('rejects IPv4 literals normalized by URL parsing', () => {
  assert.throws(() => assertSafeRemoteUrl('http://2130706433/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://0x7f000001/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://0177.0.0.1/'), /拒绝内网/)
})

test('rejects IPv6 loopback and private literals', () => {
  assert.throws(() => assertSafeRemoteUrl('http://[::1]/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://[fd00::1]/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://[fe80::1]/'), /拒绝内网/)
  assert.throws(() => assertSafeRemoteUrl('http://[::ffff:192.168.1.1]/'), /拒绝内网/)
})

test('rejects non-http protocols', () => {
  assert.throws(() => assertSafeRemoteUrl('file:///etc/passwd'), /http\/https/)
  assert.throws(() => assertSafeRemoteUrl('gopher://example.com/foo'), /http\/https/)
})

test('rejects malformed urls', () => {
  assert.throws(() => assertSafeRemoteUrl('not-a-url'), /无法解析/)
})

test('allows known public download hosts', () => {
  const url = assertSafeRemoteUrl('https://dashscope.aliyuncs.com/assets/generated.png')
  assert.equal(url.hostname, 'dashscope.aliyuncs.com')
})

test('warns but allows unknown public hosts for custom relays', () => {
  const originalLog = console.log
  const lines: string[] = []
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }

  try {
    const url = assertSafeRemoteUrl('https://cdn.example-relay.com/assets/generated.png')
    assert.equal(url.hostname, 'cdn.example-relay.com')
    assert.ok(lines.some(line => line.includes('download-host-not-whitelisted')))
  } finally {
    console.log = originalLog
  }
})

test('downloadFile blocks private literals before fetch', async () => {
  const originalFetch = globalThis.fetch
  let fetchCalled = false
  globalThis.fetch = (async () => {
    fetchCalled = true
    throw new Error('fetch should not be called')
  }) as typeof fetch

  try {
    await assert.rejects(() => downloadFile('http://127.0.0.1:6379/private.png', 'images'), /拒绝内网/)
    assert.equal(fetchCalled, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('downloadFile blocks hostnames that resolve to private addresses before fetch', async () => {
  __setRemoteAddressResolverForTests(async () => [{ address: '127.0.0.1', family: 4 }])
  const originalFetch = globalThis.fetch
  let fetchCalled = false
  globalThis.fetch = (async () => {
    fetchCalled = true
    throw new Error('fetch should not be called')
  }) as typeof fetch

  try {
    await assert.rejects(() => downloadFile('https://assets.example.com/private.png', 'images'), /assets\.example\.com -> 127\.0\.0\.1/)
    assert.equal(fetchCalled, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('downloadFile allows known provider hosts resolving to local proxy fake-ip', async () => {
  __setRemoteAddressResolverForTests(async () => [{ address: '198.18.0.79', family: 4 }])
  const originalFetch = globalThis.fetch
  let fetchedUrl = ''
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetchedUrl = String(url)
    const body = 'image-bytes'
    return new Response(body, {
      status: 200,
      headers: { 'content-length': String(Buffer.byteLength(body)) },
    })
  }) as typeof fetch

  try {
    const relativePath = await downloadFile(
      'https://ark-content-generation-v2-cn-beijing.tos-cn-beijing.volces.com/generated.png',
      'images',
    )
    assert.equal(fetchedUrl, 'https://ark-content-generation-v2-cn-beijing.tos-cn-beijing.volces.com/generated.png')
    assert.match(relativePath, /^static\/images\/.+\.png$/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('downloadFile allows unknown public hosts resolving to local proxy fake-ip', async () => {
  __setRemoteAddressResolverForTests(async () => [{ address: '198.18.0.79', family: 4 }])
  const originalFetch = globalThis.fetch
  let fetchedUrl = ''
  globalThis.fetch = (async (url: string | URL | Request) => {
    fetchedUrl = String(url)
    const body = 'image-bytes'
    return new Response(body, {
      status: 200,
      headers: { 'content-length': String(Buffer.byteLength(body)) },
    })
  }) as typeof fetch

  try {
    const relativePath = await downloadFile('https://assets.example.com/generated.png', 'images')
    assert.equal(fetchedUrl, 'https://assets.example.com/generated.png')
    assert.match(relativePath, /^static\/images\/.+\.png$/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('downloadFile allows unknown public CDN hosts for internal deployments', async () => {
  __setRemoteAddressResolverForTests(publicResolver)
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    const body = 'cdn-image-bytes'
    return new Response(body, {
      status: 200,
      headers: { 'content-length': String(Buffer.byteLength(body)) },
    })
  }) as typeof fetch

  try {
    const relativePath = await downloadFile('https://cdn.example-relay.com/assets/generated.png', 'images')
    assert.match(relativePath, /^static\/images\/.+\.png$/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('downloadFile blocks redirects to private addresses before following them', async () => {
  __setRemoteAddressResolverForTests(publicResolver)
  const originalFetch = globalThis.fetch
  let fetchCount = 0
  globalThis.fetch = (async () => {
    fetchCount += 1
    return new Response('', {
      status: 302,
      headers: { location: 'http://127.0.0.1:6379/private.png' },
    })
  }) as typeof fetch

  try {
    await assert.rejects(() => downloadFile('https://dashscope.aliyuncs.com/assets/redirect.png', 'images'), /拒绝内网/)
    assert.equal(fetchCount, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('downloadFile rejects oversized content-length before reading body', async () => {
  __setRemoteAddressResolverForTests(publicResolver)
  const originalFetch = globalThis.fetch
  let bodyRead = false
  globalThis.fetch = (async () => {
    return {
      ok: true,
      status: 200,
      headers: { get: () => String(201 * 1024 * 1024) },
      async arrayBuffer() {
        bodyRead = true
        return new ArrayBuffer(0)
      },
    } as unknown as Response
  }) as typeof fetch

  try {
    await assert.rejects(() => downloadFile('https://dashscope.aliyuncs.com/assets/huge.png', 'images'), /远程文件过大/)
    assert.equal(bodyRead, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('downloadFile saves allowed public files', async () => {
  __setRemoteAddressResolverForTests(publicResolver)
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    const body = 'image-bytes'
    return new Response(body, {
      status: 200,
      headers: { 'content-length': String(Buffer.byteLength(body)) },
    })
  }) as typeof fetch

  try {
    const relativePath = await downloadFile('https://dashscope.aliyuncs.com/assets/generated.png', 'images')
    assert.match(relativePath, /^static\/images\/.+\.png$/)
    const absolutePath = path.join(process.env.STORAGE_PATH!, '..', relativePath)
    assert.equal(existsSync(absolutePath), true)
    assert.equal(readFileSync(absolutePath, 'utf8'), 'image-bytes')
  } finally {
    globalThis.fetch = originalFetch
  }
})
