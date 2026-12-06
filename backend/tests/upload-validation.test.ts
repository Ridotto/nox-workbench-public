import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import sharp from 'sharp'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-upload-validation-'))
const originalStoragePath = process.env.STORAGE_PATH
process.env.STORAGE_PATH = path.join(tempDir, 'static')

const uploadRoutes = (await import('../src/routes/upload.js')).default

after(() => {
  if (originalStoragePath === undefined) delete process.env.STORAGE_PATH
  else process.env.STORAGE_PATH = originalStoragePath
  rmSync(tempDir, { recursive: true, force: true })
})

async function makeImageBuffer(format: 'png' | 'jpeg' | 'webp' = 'png') {
  const image = sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 20, g: 30, b: 40 },
    },
  })

  if (format === 'jpeg') return image.jpeg().toBuffer()
  if (format === 'webp') return image.webp().toBuffer()
  return image.png().toBuffer()
}

function formDataWithFile(file: File) {
  const form = new FormData()
  form.append('file', file)
  return form
}

async function postUpload(file?: File) {
  const body = file ? formDataWithFile(file) : new FormData()
  return uploadRoutes.request('/image', { method: 'POST', body })
}

async function readJson(response: Response) {
  return await response.json() as { code: number; message?: string; data?: { path?: string; url?: string } }
}

test('rejects missing file field', async () => {
  const response = await postUpload()
  const body = await readJson(response)

  assert.equal(response.status, 400)
  assert.match(body.message || '', /file is required/)
})

test('rejects unsupported MIME types', async () => {
  const file = new File(['hello'], 'not-image.txt', { type: 'text/plain' })
  const response = await postUpload(file)
  const body = await readJson(response)

  assert.equal(response.status, 400)
  assert.match(body.message || '', /文件类型不支持/)
})

test('rejects files larger than 20MB', async () => {
  const bigFile = new File([new Uint8Array(21 * 1024 * 1024)], 'huge.png', { type: 'image/png' })
  const response = await postUpload(bigFile)
  const body = await readJson(response)

  assert.equal(response.status, 400)
  assert.match(body.message || '', /文件大小超过 20MB/)
})

test('rejects non-image bytes renamed as png', async () => {
  const zipMagic = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])
  const file = new File([zipMagic], 'fake.png', { type: 'image/png' })
  const response = await postUpload(file)
  const body = await readJson(response)

  assert.equal(response.status, 400)
  assert.match(body.message || '', /文件不是有效图片/)
})

test('rejects MIME and actual image format mismatch', async () => {
  const jpeg = await makeImageBuffer('jpeg')
  const file = new File([new Uint8Array(jpeg)], 'mismatch.png', { type: 'image/png' })
  const response = await postUpload(file)
  const body = await readJson(response)

  assert.equal(response.status, 400)
  assert.match(body.message || '', /MIME 与文件实际类型不一致/)
})

test('accepts a real png image', async () => {
  const png = await makeImageBuffer('png')
  const file = new File([new Uint8Array(png)], 'good.png', { type: 'image/png' })
  const response = await postUpload(file)
  const body = await readJson(response)

  assert.equal(response.status, 200)
  assert.match(body.data?.path || '', /^static\/uploads\/.+\.png$/)
  assert.equal(Boolean(body.data?.url?.startsWith('/static/uploads/')), true)
  assert.equal(existsSync(path.join(process.env.STORAGE_PATH!, '..', body.data!.path!)), true)
})

test('accepts a real jpeg image', async () => {
  const jpeg = await makeImageBuffer('jpeg')
  const file = new File([new Uint8Array(jpeg)], 'good.jpg', { type: 'image/jpeg' })
  const response = await postUpload(file)
  const body = await readJson(response)

  assert.equal(response.status, 200)
  assert.match(body.data?.path || '', /^static\/uploads\/.+\.jpg$/)
})
