/**
 * 文件存储工具 — 下载远程文件到本地
 */
import fs from 'fs'
import net from 'net'
import path from 'path'
import { lookup } from 'dns/promises'
import { fileURLToPath } from 'url'
import sharp from 'sharp'
import { v4 as uuid } from 'uuid'
import { isAllowedDownloadHost } from '../services/adapters/url.js'
import { logTaskWarn } from './task-logger.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STORAGE_ROOT = process.env.STORAGE_PATH || path.resolve(__dirname, '../../../data/static')
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 60_000
const MAX_DOWNLOAD_REDIRECTS = 5

type RemoteAddress = { address: string, family?: number }
type RemoteAddressResolver = (hostname: string) => Promise<RemoteAddress[]>

let remoteAddressResolver: RemoteAddressResolver = async (hostname: string) => {
  const results = await lookup(hostname, { all: true, verbatim: false })
  return results.map(item => ({ address: item.address, family: item.family }))
}

export function __setRemoteAddressResolverForTests(resolver?: RemoteAddressResolver) {
  remoteAddressResolver = resolver || (async (hostname: string) => {
    const results = await lookup(hostname, { all: true, verbatim: false })
    return results.map(item => ({ address: item.address, family: item.family }))
  })
}

function isPrivateOrLoopbackIPv4(host: string) {
  const parts = host.split('.').map(part => Number(part))
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
  const [a, b] = parts
  return a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2))
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && parts[2] === 100)
    || (a === 203 && b === 0 && parts[2] === 113)
    || a >= 224
    || host === '255.255.255.255'
}

function isBenchmarkFakeIPv4(host: string) {
  const parts = host.split('.').map(part => Number(part))
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
  return parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)
}

function isPrivateOrLoopbackIPv6(host: string) {
  const normalized = host.toLowerCase()
  const mappedIPv4 = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1]
  if (mappedIPv4) return isPrivateOrLoopbackIPv4(mappedIPv4)
  const mappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (mappedHex) {
    const high = Number.parseInt(mappedHex[1], 16)
    const low = Number.parseInt(mappedHex[2], 16)
    if (Number.isInteger(high) && Number.isInteger(low)) {
      const ipv4 = [
        (high >> 8) & 255,
        high & 255,
        (low >> 8) & 255,
        low & 255,
      ].join('.')
      return isPrivateOrLoopbackIPv4(ipv4)
    }
  }

  return normalized === '::1'
    || normalized === '::'
    || normalized.startsWith('fc')
    || normalized.startsWith('fd')
    || normalized.startsWith('fe8')
    || normalized.startsWith('fe9')
    || normalized.startsWith('fea')
    || normalized.startsWith('feb')
    || normalized.startsWith('ff')
    || normalized.startsWith('2001:db8')
}

function isPrivateOrLoopbackIP(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) === 4) return isPrivateOrLoopbackIPv4(host)
  if (net.isIP(host) === 6) return isPrivateOrLoopbackIPv6(host)
  return false
}

function isLocalhostName(hostname: string) {
  const normalized = hostname.toLowerCase().replace(/\.$/, '')
  return normalized === 'localhost' || normalized.endsWith('.localhost')
}

async function assertResolvedRemoteAddressIsPublic(hostname: string) {
  if (net.isIP(hostname)) return

  let addresses: RemoteAddress[]
  try {
    addresses = await remoteAddressResolver(hostname)
  } catch (error: any) {
    throw new Error(`远程下载 URL 域名解析失败: ${hostname} (${error.message || String(error)})`)
  }

  if (!addresses.length) {
    throw new Error(`远程下载 URL 域名没有可用解析地址: ${hostname}`)
  }

  const unsafe = addresses.find(item => {
    if (!isPrivateOrLoopbackIP(item.address)) return false
    // Clash/VPN fake-ip mode commonly maps public domains to 198.18.0.0/15.
    // Literal 198.18/15 URLs are blocked earlier; domain URLs may continue for internal deployments.
    return !isBenchmarkFakeIPv4(item.address)
  })
  if (unsafe) {
    throw new Error(`远程下载拒绝内网/回环地址: ${hostname} -> ${unsafe.address}`)
  }
}

export function assertSafeRemoteUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`远程下载 URL 无法解析: ${String(rawUrl || '').slice(0, 200)}`)
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`远程下载只允许 http/https，收到: ${parsed.protocol}`)
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!hostname) throw new Error('远程下载 URL 缺少 host')

  if (isLocalhostName(hostname)) {
    throw new Error(`远程下载拒绝内网/回环地址: ${hostname}`)
  }

  if (net.isIP(hostname) && isPrivateOrLoopbackIP(hostname)) {
    throw new Error(`远程下载拒绝内网/回环地址: ${hostname}`)
  }

  if (!isAllowedDownloadHost(hostname)) {
    logTaskWarn('Storage', 'download-host-not-whitelisted', { hostname })
  }

  return parsed
}

async function assertSafeRemoteRequestUrl(rawUrl: string): Promise<URL> {
  const parsed = assertSafeRemoteUrl(rawUrl)
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  await assertResolvedRemoteAddressIsPublic(hostname)
  return parsed
}

async function fetchSafeRemoteUrl(initialUrl: URL, initialValidated = false): Promise<Response> {
  let current = initialUrl
  let currentValidated = initialValidated
  for (let redirectCount = 0; redirectCount <= MAX_DOWNLOAD_REDIRECTS; redirectCount += 1) {
    if (!currentValidated) {
      current = await assertSafeRemoteRequestUrl(current.toString())
    }
    currentValidated = false

    const resp = await fetch(current.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })

    if (![301, 302, 303, 307, 308].includes(resp.status)) {
      return resp
    }

    const location = resp.headers.get('location')
    if (!location) return resp
    current = await assertSafeRemoteRequestUrl(new URL(location, current).toString())
    currentValidated = true
  }

  throw new Error(`远程下载跳转次数过多，已超过 ${MAX_DOWNLOAD_REDIRECTS} 次`)
}

/**
 * 下载远程文件到本地存储
 */
export async function downloadFile(url: string, subDir: string): Promise<string> {
  const parsed = await assertSafeRemoteRequestUrl(url)
  const dir = path.join(STORAGE_ROOT, subDir)
  fs.mkdirSync(dir, { recursive: true })

  const ext = getExtFromUrl(parsed.toString())
  const filename = `${uuid()}${ext}`
  const filePath = path.join(dir, filename)

  const resp = await fetchSafeRemoteUrl(parsed, true)
  if (!resp.ok) throw new Error(`Download failed: ${resp.status}`)

  const contentLength = Number(resp.headers.get('content-length') || 0)
  if (contentLength > MAX_DOWNLOAD_BYTES) {
    throw new Error(`远程文件过大: ${contentLength} bytes > ${MAX_DOWNLOAD_BYTES}`)
  }

  const buffer = Buffer.from(await resp.arrayBuffer())
  if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error(`远程文件过大(实读): ${buffer.byteLength} bytes > ${MAX_DOWNLOAD_BYTES}`)
  }
  fs.writeFileSync(filePath, buffer)

  // 返回相对路径（供 API 返回给前端）
  return `static/${subDir}/${filename}`
}

/**
 * 保存上传的文件
 */
export async function saveUploadedFile(data: ArrayBuffer, subDir: string, originalName: string): Promise<string> {
  const dir = path.join(STORAGE_ROOT, subDir)
  fs.mkdirSync(dir, { recursive: true })

  const ext = path.extname(originalName) || '.bin'
  const filename = `${uuid()}${ext}`
  const filePath = path.join(dir, filename)

  fs.writeFileSync(filePath, Buffer.from(data))
  return `static/${subDir}/${filename}`
}

function getExtFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname
    const ext = path.extname(pathname)
    if (ext && ext.length <= 5) return ext
  } catch {}
  return '.bin'
}

/**
 * 获取本地文件的绝对路径
 */
export function getAbsolutePath(relativePath: string): string {
  if (relativePath.startsWith('static/')) {
    return path.join(STORAGE_ROOT, '..', relativePath)
  }
  return path.join(STORAGE_ROOT, relativePath)
}

/**
 * 保存 Base64 编码的图片数据到本地存储
 * 用于 Gemini 等只返回 base64 数据的厂商
 */
export async function saveBase64Image(base64Data: string, mimeType: string, subDir: string): Promise<string> {
  const dir = path.join(STORAGE_ROOT, subDir)
  fs.mkdirSync(dir, { recursive: true })

  // 从 mimeType 推断文件扩展名
  const ext = mimeTypeToExt(mimeType)
  const filename = `${uuid()}${ext}`
  const filePath = path.join(dir, filename)

  const buffer = Buffer.from(base64Data, 'base64')
  fs.writeFileSync(filePath, buffer)

  return `static/${subDir}/${filename}`
}

export function readImageAsDataUrl(relativePath: string): string {
  const filePath = getAbsolutePath(relativePath)
  const buffer = fs.readFileSync(filePath)
  const ext = path.extname(filePath).toLowerCase()
  const mimeType = extToMimeType(ext)
  return `data:${mimeType};base64,${buffer.toString('base64')}`
}

export async function readImageAsCompressedDataUrl(
  relativePath: string,
  options: {
    maxWidth?: number
    maxHeight?: number
    quality?: number
  } = {},
): Promise<string> {
  const filePath = getAbsolutePath(relativePath)
  const maxWidth = options.maxWidth ?? 1024
  const maxHeight = options.maxHeight ?? 1024
  const quality = options.quality ?? 85

  const resized = sharp(filePath).rotate().resize({
    width: maxWidth,
    height: maxHeight,
    fit: 'inside',
    withoutEnlargement: true,
  })
  const metadata = await resized.metadata()
  const output = metadata.hasAlpha
    ? await resized.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer()
    : await resized.jpeg({ quality, mozjpeg: true }).toBuffer()
  const mimeType = 'image/jpeg'
  return `data:${mimeType};base64,${output.toString('base64')}`
}

export function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/)
  if (!match) return null
  return {
    mimeType: match[1],
    data: match[2],
  }
}

function mimeTypeToExt(mimeType: string): string {
  const map: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
  }
  return map[mimeType] || '.png'
}

function extToMimeType(ext: string): string {
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  }
  return map[ext] || 'image/png'
}
