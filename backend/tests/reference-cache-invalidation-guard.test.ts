import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = path.join(backendRoot, 'src')

const referenceSensitiveTables = [
  'characters',
  'scenes',
  'props',
  'assets',
  'episodeCharacters',
  'episodeScenes',
  'episodeProps',
  'storyboardCharacters',
  'storyboardProps',
  'storyboards',
  'assetIdentities',
  'assetVersions',
  'assetLegacyLinks',
] as const

const allowedWriteSurfaces = new Map<string, number>([
  ['src/agents/tools/storyboard-tools.ts|delete|storyboards', 1],
  ['src/agents/tools/storyboard-tools.ts|insert|storyboards', 1],
  ['src/agents/tools/storyboard-tools.ts|update|storyboards', 1],
  ['src/routes/assets.ts|insert|assets', 1],
  ['src/routes/assets.ts|update|assets', 4],
  ['src/routes/compose.ts|update|storyboards', 2],
  ['src/routes/grid.ts|update|storyboards', 1],
  ['src/routes/scenes.ts|update|scenes', 4],
  ['src/routes/storyboards.ts|delete|storyboards', 1],
  ['src/routes/storyboards.ts|insert|storyboards', 1],
  ['src/routes/storyboards.ts|update|storyboards', 4],
  ['src/services/asset-library-admin.ts|update|assetIdentities', 8],
  ['src/services/asset-library-admin.ts|update|assetLegacyLinks', 2],
  ['src/services/asset-library-admin.ts|update|assetVersions', 2],
  ['src/services/asset-library-sync.ts|insert|assetIdentities', 1],
  ['src/services/asset-library-sync.ts|insert|assetLegacyLinks', 1],
  ['src/services/asset-library-sync.ts|insert|assetVersions', 1],
  ['src/services/asset-library-sync.ts|update|assetIdentities', 3],
  ['src/services/asset-library-sync.ts|update|assetLegacyLinks', 1],
  ['src/services/asset-library-sync.ts|update|assetVersions', 3],
  ['src/services/canonical-asset-service.ts|delete|episodeCharacters', 1],
  ['src/services/canonical-asset-service.ts|delete|episodeProps', 2],
  ['src/services/canonical-asset-service.ts|delete|episodeScenes', 1],
  ['src/services/canonical-asset-service.ts|delete|storyboardCharacters', 1],
  ['src/services/canonical-asset-service.ts|delete|storyboardProps', 1],
  ['src/services/canonical-asset-service.ts|insert|assetIdentities', 8],
  ['src/services/canonical-asset-service.ts|insert|assetLegacyLinks', 5],
  ['src/services/canonical-asset-service.ts|insert|assetVersions', 1],
  ['src/services/canonical-asset-service.ts|insert|assets', 1],
  ['src/services/canonical-asset-service.ts|insert|characters', 1],
  ['src/services/canonical-asset-service.ts|insert|episodeCharacters', 1],
  ['src/services/canonical-asset-service.ts|insert|episodeProps', 1],
  ['src/services/canonical-asset-service.ts|insert|episodeScenes', 1],
  ['src/services/canonical-asset-service.ts|insert|props', 1],
  ['src/services/canonical-asset-service.ts|insert|scenes', 1],
  ['src/services/canonical-asset-service.ts|insert|storyboardCharacters', 1],
  ['src/services/canonical-asset-service.ts|insert|storyboardProps', 1],
  ['src/services/canonical-asset-service.ts|update|assetIdentities', 9],
  ['src/services/canonical-asset-service.ts|update|assetLegacyLinks', 5],
  ['src/services/canonical-asset-service.ts|update|assetVersions', 2],
  ['src/services/canonical-asset-service.ts|update|assets', 1],
  ['src/services/canonical-asset-service.ts|update|characters', 2],
  ['src/services/canonical-asset-service.ts|update|props', 1],
  ['src/services/canonical-asset-service.ts|update|scenes', 2],
  ['src/services/canonical-asset-service.ts|update|storyboards', 2],
  ['src/services/episode-pipeline-runner.ts|update|storyboards', 1],
  ['src/services/ffmpeg-compose.ts|update|storyboards', 1],
  ['src/services/generation-history.ts|update|storyboards', 3],
  ['src/services/pipeline-governance.ts|delete|episodeCharacters', 4],
  ['src/services/pipeline-governance.ts|delete|episodeProps', 4],
  ['src/services/pipeline-governance.ts|delete|episodeScenes', 4],
  ['src/services/pipeline-governance.ts|delete|storyboardCharacters', 1],
  ['src/services/pipeline-governance.ts|delete|storyboardProps', 1],
  ['src/services/pipeline-governance.ts|delete|storyboards', 1],
  ['src/services/pipeline-governance.ts|update|storyboards', 5],
  ['src/services/storyboard-versions.ts|insert|storyboards', 1],
  ['src/services/storyboard-versions.ts|update|storyboards', 1],
])

function listTypeScriptFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) return listTypeScriptFiles(fullPath)
    if (!entry.isFile() || !entry.name.endsWith('.ts')) return []
    return [fullPath]
  })
}

test('reference cache invalidation guard tracks all direct writes to reference-sensitive tables', () => {
  const tablePattern = referenceSensitiveTables.join('|')
  const writePattern = new RegExp(String.raw`\b\w+\.(insert|update|delete)\(schema\.(${tablePattern})`, 'g')
  const actual = new Map<string, number>()

  for (const file of listTypeScriptFiles(sourceRoot)) {
    const relativePath = path.relative(backendRoot, file).split(path.sep).join('/')
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    for (const line of lines) {
      writePattern.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = writePattern.exec(line))) {
        const key = `${relativePath}|${match[1]}|${match[2]}`
        actual.set(key, (actual.get(key) || 0) + 1)
      }
    }
  }

  assert.deepEqual(
    [...actual.entries()].sort(),
    [...allowedWriteSurfaces.entries()].sort(),
    '新增或移动参考相关表写入口时，请同时确认 reference cache 失效路径，并更新这张写入口清单。',
  )
})
