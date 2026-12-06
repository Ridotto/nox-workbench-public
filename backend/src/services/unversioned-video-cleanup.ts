import type BetterSqlite3 from 'better-sqlite3'
import fs from 'fs'
import path from 'path'

export type CleanupCandidate = {
  id: number
  targetType: string | null
  localPath: string | null
  resolvedPath: string | null
  fileExists: boolean
  unsafePath: boolean
}

export type CleanupUnversionedVideoHistoryOptions = {
  db: BetterSqlite3.Database
  storageRoot: string
  confirm?: boolean
}

export type CleanupUnversionedVideoHistoryResult = {
  dryRun: boolean
  candidates: CleanupCandidate[]
  candidateRows: number
  candidateFiles: number
  deletedRows: number
  deletedFiles: number
  skippedUnsafeFiles: number
}

export function resolveStorageFilePath(storageRoot: string, storedPath: string | null | undefined) {
  const trimmed = String(storedPath || '').trim()
  if (!trimmed) return { resolvedPath: null, unsafePath: false }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return { resolvedPath: null, unsafePath: true }
  }

  const normalizedRoot = path.resolve(storageRoot)
  const rootWithSeparator = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`
  const relativePath = trimmed.startsWith('/static/')
    ? trimmed.slice('/static/'.length)
    : trimmed.startsWith('static/')
      ? trimmed.slice('static/'.length)
      : trimmed
  const resolvedPath = path.resolve(normalizedRoot, relativePath)
  const unsafePath = resolvedPath !== normalizedRoot && !resolvedPath.startsWith(rootWithSeparator)
  return { resolvedPath: unsafePath ? null : resolvedPath, unsafePath }
}

export function cleanupUnversionedVideoHistory(options: CleanupUnversionedVideoHistoryOptions): CleanupUnversionedVideoHistoryResult {
  const rows = options.db.prepare(`
    SELECT id, target_type AS targetType, local_path AS localPath
    FROM video_generations
    WHERE storyboard_version_id IS NULL
    ORDER BY id
  `).all() as Array<{ id: number, targetType?: string | null, localPath?: string | null }>

  const candidates = rows.map(row => {
    const { resolvedPath, unsafePath } = resolveStorageFilePath(options.storageRoot, row.localPath)
    return {
      id: row.id,
      targetType: row.targetType ?? null,
      localPath: row.localPath ?? null,
      resolvedPath,
      fileExists: resolvedPath ? fs.existsSync(resolvedPath) : false,
      unsafePath,
    }
  })

  const candidateFiles = candidates.filter(candidate => candidate.fileExists && !candidate.unsafePath).length
  const skippedUnsafeFiles = candidates.filter(candidate => candidate.unsafePath).length
  let deletedFiles = 0
  let deletedRows = 0

  if (options.confirm && candidates.length) {
    for (const candidate of candidates) {
      if (!candidate.resolvedPath || candidate.unsafePath || !candidate.fileExists) continue
      fs.unlinkSync(candidate.resolvedPath)
      deletedFiles += 1
    }
    deletedRows = options.db.prepare('DELETE FROM video_generations WHERE storyboard_version_id IS NULL').run().changes
  }

  return {
    dryRun: !options.confirm,
    candidates,
    candidateRows: candidates.length,
    candidateFiles,
    deletedRows,
    deletedFiles,
    skippedUnsafeFiles,
  }
}
