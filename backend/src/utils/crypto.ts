import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const KEY_FILE = path.resolve(__dirname, '../../../data/.app-key')
const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12
const KEY_BYTES = 32
const VERSION = 'v1'

let cachedKey: Buffer | null = null

function loadOrCreateAppKey(): Buffer {
  if (cachedKey) return cachedKey

  const envKey = process.env.HUOBAO_ENCRYPTION_KEY
  if (envKey) {
    const key = Buffer.from(envKey, 'base64')
    if (key.length !== KEY_BYTES) {
      throw new Error(`HUOBAO_ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes`)
    }
    cachedKey = key
    return key
  }

  if (fs.existsSync(KEY_FILE)) {
    const raw = fs.readFileSync(KEY_FILE, 'utf8').trim()
    const key = Buffer.from(raw, 'base64')
    if (key.length !== KEY_BYTES) {
      throw new Error(`${KEY_FILE} must contain a base64-encoded ${KEY_BYTES}-byte key`)
    }
    cachedKey = key
    return key
  }

  const fresh = crypto.randomBytes(KEY_BYTES)
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true })
  fs.writeFileSync(KEY_FILE, fresh.toString('base64'), { mode: 0o600 })
  try {
    fs.chmodSync(KEY_FILE, 0o600)
  } catch {
    // chmod is best-effort on non-POSIX filesystems.
  }
  cachedKey = fresh
  return fresh
}

export function __resetAppKeyCache_FOR_TESTS() {
  cachedKey = null
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return ''

  const key = loadOrCreateAppKey()
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()

  return [
    VERSION,
    iv.toString('base64'),
    tag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':')
}

export function decryptSecret(payload: string): string {
  if (!payload) return ''

  const parts = String(payload).split(':')
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('encrypted payload format unsupported')
  }

  const key = loadOrCreateAppKey()
  const iv = Buffer.from(parts[1], 'base64')
  const tag = Buffer.from(parts[2], 'base64')
  const encrypted = Buffer.from(parts[3], 'base64')
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)

  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
}

export function isEncryptedPayload(value: string | null | undefined): boolean {
  if (!value) return false
  return /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(value)
}
