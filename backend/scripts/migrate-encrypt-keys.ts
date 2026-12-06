/**
 * One-time migration: move existing api_key values into encrypted_api_key.
 *
 * This script is intentionally manual. Stop the dev server and back up
 * data/huobao_drama.db before running it. The legacy api_key column is cleared
 * after encrypted_api_key is populated so new DB copies do not expose secrets.
 */
import { eq } from 'drizzle-orm'
import { pathToFileURL } from 'url'
import { db, schema } from '../src/db/index.js'
import { decryptSecret, encryptSecret, isEncryptedPayload } from '../src/utils/crypto.js'

function buildVerifiedEncryptedKey(plain: string, encryptedValue: string) {
  if (encryptedValue && isEncryptedPayload(encryptedValue)) {
    try {
      if (decryptSecret(encryptedValue) === plain) {
        return { encryptedKey: encryptedValue, encrypted: false }
      }
    } catch {
      // Re-encrypt below; do not clear plaintext until the replacement verifies.
    }
  }

  const encryptedKey = encryptSecret(plain)
  if (decryptSecret(encryptedKey) !== plain) {
    throw new Error('encrypted key verification failed')
  }
  return { encryptedKey, encrypted: true }
}

export function migrateConfigs() {
  const rows = db.select().from(schema.aiServiceConfigs).all()
  let encrypted = 0
  let cleared = 0
  let skipped = 0

  for (const row of rows) {
    const plain = String(row.apiKey || '').trim()
    const encryptedValue = String(row.encryptedApiKey || '').trim()
    if (!plain) {
      skipped += 1
      continue
    }

    const { encryptedKey, encrypted: didEncrypt } = buildVerifiedEncryptedKey(plain, encryptedValue)
    db.update(schema.aiServiceConfigs)
      .set({ encryptedApiKey: encryptedKey, apiKey: '' })
      .where(eq(schema.aiServiceConfigs.id, row.id))
      .run()
    if (didEncrypt) encrypted += 1
    cleared += 1
  }

  return { encrypted, cleared, skipped, total: rows.length }
}

export function migrateProviders() {
  const rows = db.select().from(schema.aiServiceProviders).all()
  let encrypted = 0
  let cleared = 0
  let skipped = 0

  for (const row of rows) {
    const plain = String(row.apiKey || '').trim()
    const encryptedValue = String(row.encryptedApiKey || '').trim()
    if (!plain) {
      skipped += 1
      continue
    }

    const { encryptedKey, encrypted: didEncrypt } = buildVerifiedEncryptedKey(plain, encryptedValue)
    db.update(schema.aiServiceProviders)
      .set({ encryptedApiKey: encryptedKey, apiKey: '' })
      .where(eq(schema.aiServiceProviders.id, row.id))
      .run()
    if (didEncrypt) encrypted += 1
    cleared += 1
  }

  return { encrypted, cleared, skipped, total: rows.length }
}

export function migrateKeys() {
  return {
    configs: migrateConfigs(),
    providers: migrateProviders(),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { configs, providers } = migrateKeys()

  console.log(`ai_service_configs:    encrypted=${configs.encrypted} cleared=${configs.cleared} skipped=${configs.skipped} total=${configs.total}`)
  console.log(`ai_service_providers:  encrypted=${providers.encrypted} cleared=${providers.cleared} skipped=${providers.skipped} total=${providers.total}`)
  console.log('done. legacy api_key plaintext values cleared after encryption.')
}
