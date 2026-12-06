import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(backendRoot, '..')
const backendSourceRoot = path.join(backendRoot, 'src')
const backendScriptsRoot = path.join(backendRoot, 'scripts')
const frontendAppRoot = path.join(repoRoot, 'frontend', 'app')
const apiFile = path.join(frontendAppRoot, 'composables', 'useApi.ts')
const legacyAssetsRouteFile = path.join(backendRoot, 'src', 'routes', 'assets.ts')

const allowedAssetGovernanceApiCalls = new Map<string, number>([
  ['scopeCandidates', 1],
  ['mergeScopeCandidate', 1],
  ['resolvePendingConflict', 1],
])

const expectedLegacyAssetsRouteInventory = new Map<string, string>([
  ['GET /', 'legacy-compatible custom reference read'],
  ['GET /scope-candidates', 'asset governance read'],
  ['POST /scope-candidates/merge', 'asset governance merge'],
  ['GET /library-projection', 'asset library read'],
  ['GET /library', 'asset library read'],
  ['POST /library-sync', 'asset library maintenance'],
  ['PATCH /library/identities/:id/scope', 'asset library governance write'],
  ['POST /library/identities/:id/alias-candidates', 'asset library governance write'],
  ['POST /library/identities/:id/alias-candidates/resolve', 'asset library governance write'],
  ['POST /library/merge-preview', 'asset library preview'],
  ['POST /library/merge', 'asset library governance write'],
  ['POST /:id/save-as-production-asset', 'retired legacy assets write shell'],
  ['POST /', 'retired legacy assets write shell'],
  ['PATCH /:id', 'retired legacy assets write shell'],
  ['DELETE /:id', 'retired legacy assets write shell'],
  ['POST /:id/generate-image', 'retired legacy assets write shell'],
  ['POST /:id/apply-generation', 'retired legacy assets write shell'],
])

const expectedBackendAssetsReferences = [
  `src/index.ts|import assets from './routes/assets.js'`,
  `src/index.ts|api.route('/assets', assets)`,
]

const legacyAssetsRouteNames = ['assetsRoute', 'assetsApp']
const cleanAssetGovernanceRouteNames = ['assetGovernanceRoute', 'assetGovernanceApp']

const forbiddenLegacyWriteMarkers = [
  'x-huobao-legacy-assets-write',
  'legacy_assets_write',
  'legacyAssetsWrite',
  'allow_legacy_assets_write',
  'allowLegacyAssetsWrite',
]

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) return listSourceFiles(fullPath)
    if (!entry.isFile() || !/\.(ts|vue)$/.test(entry.name)) return []
    if (fullPath === apiFile) return []
    return [fullPath]
  })
}

function collectMemberCalls(source: string, objectName: string) {
  const pattern = new RegExp(String.raw`\b${objectName}\.(\w+)\s*\(`, 'g')
  const calls = new Map<string, number>()
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source))) {
    calls.set(match[1], (calls.get(match[1]) || 0) + 1)
  }
  return calls
}

function collectApiMethods(source: string, exportName: string) {
  const block = extractExportBlock(source, exportName)
  const methods: string[] = []
  const methodPattern = /^  (\w+)\s*:/gm
  let match: RegExpExecArray | null
  while ((match = methodPattern.exec(block))) {
    methods.push(match[1])
  }
  return methods
}

function extractExportBlock(source: string, exportName: string) {
  const startMarker = `export const ${exportName} = {`
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `${exportName} export is missing`)

  const nextExport = source.indexOf('\nexport const ', start + startMarker.length)
  return source.slice(start, nextExport === -1 ? source.length : nextExport)
}

function collectHonoRoutes(source: string) {
  const routePattern = /\bapp\.(get|post|patch|delete|put)\('([^']+)'/g
  const routes = new Map<string, string>()
  let match: RegExpExecArray | null
  while ((match = routePattern.exec(source))) {
    const key = `${match[1].toUpperCase()} ${match[2]}`
    routes.set(key, expectedLegacyAssetsRouteInventory.get(key) || 'unclassified')
  }
  return routes
}

function countMatches(source: string, pattern: RegExp) {
  return [...source.matchAll(pattern)].length
}

function collectBackendAssetsReferences() {
  const references: string[] = []
  for (const file of listSourceFiles(backendSourceRoot)) {
    if (file === legacyAssetsRouteFile) continue
    const relativePath = path.relative(backendRoot, file).split(path.sep).join('/')
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const normalizedLine = line.trim()
      if (normalizedLine.includes('/assets')) references.push(`${relativePath}|${normalizedLine}`)
    }
  }
  return references
}

function listFiles(...roots: string[]) {
  return roots.flatMap(root => listSourceFiles(root))
}

function fileLabel(file: string) {
  return path.relative(repoRoot, file).split(path.sep).join('/')
}

function collectForbiddenLegacyWriteMarkers() {
  const matches: string[] = []
  for (const file of listFiles(backendSourceRoot, backendScriptsRoot, frontendAppRoot)) {
    if (file === legacyAssetsRouteFile) continue
    if (file.includes(`${path.sep}frontend${path.sep}app${path.sep}assets${path.sep}`)) continue
    const source = readFileSync(file, 'utf8')
    for (const marker of forbiddenLegacyWriteMarkers) {
      if (source.includes(marker)) matches.push(`${fileLabel(file)}|${marker}`)
    }
  }
  return matches
}

function collectScriptOldAssetsWriteCalls() {
  const matches: string[] = []
  for (const file of listSourceFiles(backendScriptsRoot)) {
    const relativePath = fileLabel(file)
    const source = readFileSync(file, 'utf8')
    const pattern = /api<[^>]+>\([^,\n]+,\s*['"`](POST|PATCH|DELETE)['"`],\s*['"`]\/assets(?:['"`]|\/|\$\{)/g
    let match: RegExpExecArray | null
    while ((match = pattern.exec(source))) {
      matches.push(`${relativePath}|${match[0].replace(/\s+/g, ' ')}`)
    }
  }
  return matches
}

function collectOldAssetsLibraryTestCalls() {
  const matches: string[] = []
  for (const file of listSourceFiles(path.join(backendRoot, 'tests'))) {
    const relativePath = fileLabel(file)
    const source = readFileSync(file, 'utf8')
    for (const routeName of legacyAssetsRouteNames) {
      const pattern = new RegExp(String.raw`\b${routeName}\.request\(\s*(?:['"\`]\/library|\`\/library)`, 'g')
      let match: RegExpExecArray | null
      while ((match = pattern.exec(source))) {
        matches.push(`${relativePath}|${match[0].replace(/\s+/g, ' ')}`)
      }
    }
  }
  return matches
}

function collectCleanAssetGovernanceLibraryTestCalls() {
  const matches: string[] = []
  for (const file of listSourceFiles(path.join(backendRoot, 'tests'))) {
    const relativePath = fileLabel(file)
    const source = readFileSync(file, 'utf8')
    for (const routeName of cleanAssetGovernanceRouteNames) {
      const pattern = new RegExp(String.raw`\b${routeName}\.request\(\s*(?:['"\`]\/library|\`\/library)`, 'g')
      let match: RegExpExecArray | null
      while ((match = pattern.exec(source))) {
        matches.push(`${relativePath}|${match[0].replace(/\s+/g, ' ')}`)
      }
    }
  }
  return matches
}

test('Stage 5E guard: frontend no longer calls the old asset API wrapper', () => {
  const actual = new Map<string, number>()
  for (const file of listSourceFiles(frontendAppRoot)) {
    const source = readFileSync(file, 'utf8')
    for (const [method, count] of collectMemberCalls(source, 'assetAPI')) {
      actual.set(method, (actual.get(method) || 0) + count)
    }
  }

  assert.deepEqual(
    [...actual.entries()].sort(),
    [],
    'Frontend production code must not call the old /assets wrapper; use dedicated reference and governance APIs.',
  )
})

test('Stage 5E guard: frontend exposes asset governance only through the clean governance API', () => {
  const source = readFileSync(apiFile, 'utf8')
  assert.doesNotMatch(source, /export const assetAPI = \{/)
  assert.deepEqual(
    collectApiMethods(source, 'assetGovernanceAPI').sort(),
    [...allowedAssetGovernanceApiCalls.keys()].sort(),
    'Asset governance reads/merges should stay behind the clean assetGovernanceAPI wrapper.',
  )
})

test('Stage 5E guard: dedicated reference and governance API wrappers do not point back to old assets route', () => {
  const source = readFileSync(apiFile, 'utf8')
  const assetGovernanceBlock = extractExportBlock(source, 'assetGovernanceAPI')
  const customReferenceBlock = extractExportBlock(source, 'customReferenceAPI')
  const promptReferenceBlock = extractExportBlock(source, 'promptReferenceAPI')

  assert.doesNotMatch(assetGovernanceBlock, /\/assets\b/)
  assert.match(assetGovernanceBlock, /\/asset-governance\b/)
  assert.doesNotMatch(customReferenceBlock, /\/assets\b/)
  assert.match(customReferenceBlock, /\/custom-references\b/)
  assert.doesNotMatch(promptReferenceBlock, /\/assets\b/)
  assert.match(promptReferenceBlock, /\/prompt-references\b/)
})

test('Stage 5E guard: backend old assets route stays an explicit legacy inventory', () => {
  const source = readFileSync(legacyAssetsRouteFile, 'utf8')
  const actual = collectHonoRoutes(source)

  assert.deepEqual(
    [...actual.entries()].sort(),
    [...expectedLegacyAssetsRouteInventory.entries()].sort(),
    'Every /assets backend endpoint must be classified before changing the legacy-retirement boundary.',
  )
})

test('Stage 5E guard: retired old assets writes return gone outside test compatibility', () => {
  const source = readFileSync(legacyAssetsRouteFile, 'utf8')
  const customReferenceWriteAssertions = countMatches(source, /\bassertLegacyCustomReferenceWriteAllowed\(/g) - 1
  const genericAssetsWriteAssertions = countMatches(source, /\bassertLegacyAssetsWriteAllowed\(/g) - 1
  const retiredHandlers = countMatches(source, /\breturn retiredLegacyCustomReferenceWrite\(c, err\)/g)

  assert.equal(customReferenceWriteAssertions, 6)
  assert.equal(genericAssetsWriteAssertions, 6)
  assert.equal(retiredHandlers, 7)
  assert.match(source, /LegacyCustomReferenceWriteRetiredError/)
  assert.match(source, /LegacyAssetsWriteRetiredError/)
  assert.match(source, /code:\s*410/)
})

test('Stage 5E guard: production code only mounts the old assets route', () => {
  assert.deepEqual(
    collectBackendAssetsReferences().sort(),
    [...expectedBackendAssetsReferences].sort(),
    'Production code should not call or build new /assets requests; keep usage behind the mounted legacy route.',
  )
})

test('Stage 5E guard: production code and scripts do not opt back into old assets writes', () => {
  assert.deepEqual(
    collectForbiddenLegacyWriteMarkers().sort(),
    [],
    'Legacy /assets custom-reference write marker must stay test-only; production code and scripts should use /custom-references.',
  )
})

test('Stage 5E guard: verification scripts do not create formal references through old assets route', () => {
  assert.deepEqual(
    collectScriptOldAssetsWriteCalls().sort(),
    [],
    'Verification scripts should not POST/PATCH/DELETE /assets for formal references; use /custom-references instead.',
  )
})

test('Stage 5E guard: asset library governance tests use the clean governance route', () => {
  assert.deepEqual(
    collectOldAssetsLibraryTestCalls().sort(),
    [],
    'Asset library governance coverage should use /asset-governance/library*; /assets/library* is retained only as a compatibility shell.',
  )
  assert.ok(
    collectCleanAssetGovernanceLibraryTestCalls().length > 0,
    'Expected asset library governance coverage through /asset-governance/library*.',
  )
})
