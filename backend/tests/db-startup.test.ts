import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3'
import {
  cleanupUnversionedVideoHistory,
} from '../src/services/unversioned-video-cleanup.js'

function createFixture() {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-db-startup-'))
  const dbPath = path.join(tempDir, 'startup.db')
  const storageRoot = path.join(tempDir, 'static')
  const videosDir = path.join(storageRoot, 'videos')
  mkdirSync(videosDir, { recursive: true })

  const legacyPath = path.join(videosDir, 'legacy.mp4')
  const currentPath = path.join(videosDir, 'current.mp4')
  const traversalTarget = path.join(tempDir, 'outside.mp4')
  writeFileSync(legacyPath, 'legacy-video')
  writeFileSync(currentPath, 'current-video')
  writeFileSync(traversalTarget, 'outside-video')

  const sqlite = new Database(dbPath)
  sqlite.exec(`
    CREATE TABLE video_generations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      storyboard_id INTEGER,
      storyboard_version_id INTEGER,
      drama_id INTEGER,
      target_type TEXT DEFAULT 'storyboard_legacy',
      segment_id INTEGER,
      custom_repair_shot_id INTEGER,
      local_path TEXT,
      status TEXT DEFAULT 'completed',
      deleted_at TEXT,
      created_at TEXT,
      updated_at TEXT
    );
  `)
  sqlite.prepare(`
    INSERT INTO video_generations (storyboard_version_id, target_type, local_path, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)
  `).run(
    null,
    'storyboard_legacy',
    'static/videos/legacy.mp4',
    'completed',
    '2026-05-08T00:00:00.000Z',
    '2026-05-08T00:00:00.000Z',
    7,
    'storyboard',
    'static/videos/current.mp4',
    'completed',
    '2026-05-08T00:00:00.000Z',
    '2026-05-08T00:00:00.000Z',
    null,
    'segment',
    '../outside.mp4',
    'completed',
    '2026-05-08T00:00:00.000Z',
    '2026-05-08T00:00:00.000Z',
  )

  return {
    tempDir,
    dbPath,
    storageRoot,
    legacyPath,
    currentPath,
    traversalTarget,
    sqlite,
  }
}

function listRows(sqlite: Database.Database) {
  return sqlite.prepare(`
    SELECT storyboard_version_id AS storyboardVersionId, local_path AS localPath
    FROM video_generations
    ORDER BY id
  `).all() as Array<{ storyboardVersionId: number | null, localPath: string | null }>
}

test('db import keeps legacy unversioned video history rows and files', async () => {
  const fixture = createFixture()
  const previousDbPath = process.env.DB_PATH
  const previousStoragePath = process.env.STORAGE_PATH

  try {
    process.env.DB_PATH = fixture.dbPath
    process.env.STORAGE_PATH = fixture.storageRoot

    const { closeDb } = await import(`../src/db/index.js?startup=${Date.now()}`)

    const rows = listRows(fixture.sqlite)
    assert.equal(rows.length, 3)
    assert.equal(existsSync(fixture.legacyPath), true)
    assert.equal(existsSync(fixture.currentPath), true)
    assert.equal(existsSync(fixture.traversalTarget), true)

    closeDb()
  } finally {
    if (previousDbPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previousDbPath
    if (previousStoragePath === undefined) delete process.env.STORAGE_PATH
    else process.env.STORAGE_PATH = previousStoragePath
    fixture.sqlite.close()
    rmSync(fixture.tempDir, { recursive: true, force: true })
  }
})

test('unversioned video cleanup dry-run lists candidates without deleting rows or files', () => {
  const fixture = createFixture()

  try {
    const result = cleanupUnversionedVideoHistory({
      db: fixture.sqlite,
      storageRoot: fixture.storageRoot,
    })

    assert.equal(result.dryRun, true)
    assert.equal(result.candidateRows, 2)
    assert.equal(result.candidateFiles, 1)
    assert.equal(result.deletedRows, 0)
    assert.equal(result.deletedFiles, 0)
    assert.equal(result.skippedUnsafeFiles, 1)
    assert.equal(listRows(fixture.sqlite).length, 3)
    assert.equal(existsSync(fixture.legacyPath), true)
    assert.equal(existsSync(fixture.currentPath), true)
    assert.equal(existsSync(fixture.traversalTarget), true)
  } finally {
    fixture.sqlite.close()
    rmSync(fixture.tempDir, { recursive: true, force: true })
  }
})

test('unversioned video cleanup confirm deletes only temp DB candidates and safe files', () => {
  const fixture = createFixture()

  try {
    const result = cleanupUnversionedVideoHistory({
      db: fixture.sqlite,
      storageRoot: fixture.storageRoot,
      confirm: true,
    })

    assert.equal(result.dryRun, false)
    assert.equal(result.candidateRows, 2)
    assert.equal(result.candidateFiles, 1)
    assert.equal(result.deletedRows, 2)
    assert.equal(result.deletedFiles, 1)
    assert.equal(result.skippedUnsafeFiles, 1)
    assert.deepEqual(listRows(fixture.sqlite), [{
      storyboardVersionId: 7,
      localPath: 'static/videos/current.mp4',
    }])
    assert.equal(existsSync(fixture.legacyPath), false)
    assert.equal(existsSync(fixture.currentPath), true)
    assert.equal(existsSync(fixture.traversalTarget), true)
  } finally {
    fixture.sqlite.close()
    rmSync(fixture.tempDir, { recursive: true, force: true })
  }
})
