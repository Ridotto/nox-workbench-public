import { Hono } from 'hono'
import sharp from 'sharp'
import { success, badRequest } from '../utils/response.js'
import { saveUploadedFile } from '../utils/storage.js'

const app = new Hono()
const MAX_IMAGE_UPLOAD_BYTES = 20 * 1024 * 1024
const ALLOWED_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
])
const FORMAT_MIME_MAP: Record<string, string[]> = {
  png: ['image/png'],
  jpeg: ['image/jpeg', 'image/jpg'],
  jpg: ['image/jpeg', 'image/jpg'],
  webp: ['image/webp'],
  gif: ['image/gif'],
}

async function validateUploadedImage(file: File) {
  const declaredType = String(file.type || '').toLowerCase()
  if (!ALLOWED_IMAGE_MIME.has(declaredType)) {
    throw new Error(`文件类型不支持: ${declaredType || '未知'}`)
  }

  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error('文件大小超过 20MB')
  }

  const buffer = await file.arrayBuffer()
  if (buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error('文件大小超过 20MB')
  }

  let metadata: sharp.Metadata
  try {
    metadata = await sharp(Buffer.from(buffer)).metadata()
  } catch {
    throw new Error('文件不是有效图片')
  }

  if (!metadata.format || !metadata.width || !metadata.height) {
    throw new Error('文件不是有效图片')
  }

  const actualFormat = metadata.format.toLowerCase()
  const allowedMimes = FORMAT_MIME_MAP[actualFormat] || []
  if (!allowedMimes.includes(declaredType)) {
    throw new Error(`MIME 与文件实际类型不一致: 声明 ${declaredType}，实测 ${actualFormat}`)
  }

  return buffer
}

// POST /upload/image
app.post('/image', async (c) => {
  const body = await c.req.parseBody()
  const file = body['file']

  if (!file || !(file instanceof File)) {
    return badRequest(c, 'file is required')
  }

  try {
    const buffer = await validateUploadedImage(file)
    const path = await saveUploadedFile(buffer, 'uploads', file.name)
    return success(c, { url: `/${path}`, path })
  } catch (error: any) {
    return badRequest(c, error.message || '文件上传失败')
  }
})

export default app
