import Database from 'better-sqlite3'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  cleanupUnversionedVideoHistory,
} from '../src/services/unversioned-video-cleanup.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const defaultDbPath = path.resolve(__dirname, '../../data/huobao_drama.db')
const defaultStorageRoot = path.resolve(__dirname, '../../data/static')

function readFlag(name: string) {
  const prefix = `${name}=`
  const inline = process.argv.find(arg => arg.startsWith(prefix))
  if (inline) return inline.slice(prefix.length)
  const index = process.argv.indexOf(name)
  if (index >= 0) return process.argv[index + 1]
  return undefined
}

const confirm = process.argv.includes('--confirm')
const dbPathArg = readFlag('--db-path')
const storageRootArg = readFlag('--storage-root')
const dbPath = dbPathArg || process.env.DB_PATH || defaultDbPath
const storageRoot = storageRootArg || process.env.STORAGE_PATH || defaultStorageRoot

if (confirm && (!(dbPathArg || process.env.DB_PATH) || !(storageRootArg || process.env.STORAGE_PATH))) {
  console.error('--confirm requires explicit --db-path/DB_PATH and --storage-root/STORAGE_PATH.')
  process.exit(1)
}

const sqlite = new Database(dbPath, {
  timeout: 30000,
  readonly: !confirm,
  fileMustExist: true,
})

try {
  const result = cleanupUnversionedVideoHistory({
    db: sqlite,
    storageRoot,
    confirm,
  })

  console.log(`mode: ${result.dryRun ? 'dry-run' : 'confirm'}`)
  console.log(`db: ${dbPath}`)
  console.log(`storage: ${storageRoot}`)
  console.log(`candidate rows: ${result.candidateRows}`)
  console.log(`candidate files: ${result.candidateFiles}`)
  console.log(`unsafe paths skipped: ${result.skippedUnsafeFiles}`)
  console.log('')

  for (const candidate of result.candidates) {
    const fileState = candidate.unsafePath
      ? 'unsafe-path'
      : candidate.fileExists
        ? 'exists'
        : 'missing'
    console.log([
      `id=${candidate.id}`,
      `target_type=${candidate.targetType || ''}`,
      `local_path=${candidate.localPath || ''}`,
      `file=${fileState}`,
    ].join(' | '))
  }

  console.log('')
  if (result.dryRun) {
    console.log(`would delete rows: ${result.candidateRows}`)
    console.log(`would delete files: ${result.candidateFiles}`)
    console.log('dry-run only: add --confirm to execute deletion after checking the target DB and storage root.')
  } else {
    console.log(`deleted rows: ${result.deletedRows}`)
    console.log(`deleted files: ${result.deletedFiles}`)
  }
} finally {
  sqlite.close()
}
