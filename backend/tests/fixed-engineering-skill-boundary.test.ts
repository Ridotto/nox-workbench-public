import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const repoRoot = path.resolve(process.cwd(), '..')
const forbiddenPatterns = [
  /production-prompt-actions/,
  /\bbuildProductionPrompt\b/,
  /\bloadProductionActionSkills\b/,
]

const fixedEngineeringServicePattern = /(?:tts|dubbing|audio|video|ffmpeg|compose|merge|generation|history|version|provider|capabilit|artifact|cleanup|target-guard|target-types|canonical-asset)/i
const fixedEngineeringRoutePattern = /(?:compose|merge|customRepair|voice|webhook)/i
const fixedEngineeringExcludedPathPattern = /backend\/src\/services\/video-prompt-(?:compiler|structured-input)\.ts$/

function collectFiles(rootDir: string, include: (absolutePath: string) => boolean): string[] {
  const discovered: string[] = []
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const absolutePath = path.join(rootDir, entry.name)
    if (entry.isDirectory()) {
      discovered.push(...collectFiles(absolutePath, include))
      continue
    }
    if (include(absolutePath)) {
      discovered.push(path.relative(repoRoot, absolutePath))
    }
  }
  return discovered.sort()
}

function discoverFixedEngineeringTargets(): string[] {
  const services = collectFiles(
    path.join(repoRoot, 'backend/src/services'),
    (absolutePath) => {
      const relativePath = path.relative(repoRoot, absolutePath)
      return fixedEngineeringServicePattern.test(relativePath)
        && !fixedEngineeringExcludedPathPattern.test(relativePath)
    },
  )
  const routes = collectFiles(
    path.join(repoRoot, 'backend/src/routes'),
    (absolutePath) => fixedEngineeringRoutePattern.test(path.basename(absolutePath)),
  )
  // Provider adapters are fixed API call surfaces; prompt construction must happen before them.
  const adapters = collectFiles(
    path.join(repoRoot, 'backend/src/services/adapters'),
    (absolutePath) => absolutePath.endsWith('.ts'),
  )

  return Array.from(new Set([...services, ...routes, ...adapters])).sort()
}

const fixedEngineeringTargets = discoverFixedEngineeringTargets()

test('fixed engineering target discovery stays complete for current route/service/adapter surface', () => {
  const expectedTargets = [
    'backend/src/routes/aiVoices.ts',
    'backend/src/routes/compose.ts',
    'backend/src/routes/customRepairShots.ts',
    'backend/src/routes/merge.ts',
    'backend/src/routes/webhooks.ts',
    'backend/src/services/adapters/ali-image.ts',
    'backend/src/services/adapters/ali-video.ts',
    'backend/src/services/adapters/cool-video.ts',
    'backend/src/services/adapters/deepwl-seedance-video.ts',
    'backend/src/services/adapters/gemini-image.ts',
    'backend/src/services/adapters/minimax-image.ts',
    'backend/src/services/adapters/openai-image.ts',
    'backend/src/services/adapters/minimax-tts.ts',
    'backend/src/services/adapters/minimax-video.ts',
    'backend/src/services/adapters/profiles/ali.ts',
    'backend/src/services/adapters/profiles/chatfire.ts',
    'backend/src/services/adapters/profiles/cool.ts',
    'backend/src/services/adapters/profiles/deepwl-seedance.ts',
    'backend/src/services/adapters/profiles/gemini.ts',
    'backend/src/services/adapters/profiles/helpers.ts',
    'backend/src/services/adapters/profiles/index.ts',
    'backend/src/services/adapters/profiles/minimax.ts',
    'backend/src/services/adapters/profiles/openai.ts',
    'backend/src/services/adapters/profiles/openrouter.ts',
    'backend/src/services/adapters/profiles/types.ts',
    'backend/src/services/adapters/profiles/vidu.ts',
    'backend/src/services/adapters/profiles/volcengine.ts',
    'backend/src/services/adapters/registry.ts',
    'backend/src/services/adapters/types.ts',
    'backend/src/services/adapters/url.ts',
    'backend/src/services/adapters/video-prompt-payload.ts',
    'backend/src/services/adapters/vidu-video.ts',
    'backend/src/services/adapters/volcengine-image.ts',
    'backend/src/services/adapters/volcengine-video.ts',
    'backend/src/services/audio-generation-intent.ts',
    'backend/src/services/canonical-asset-service.ts',
    'backend/src/services/dubbing-invalidation.ts',
    'backend/src/services/ffmpeg-compose.ts',
    'backend/src/services/ffmpeg-merge.ts',
    'backend/src/services/generation-history.ts',
    'backend/src/services/generation-target-guards.ts',
    'backend/src/services/image-capabilities.ts',
    'backend/src/services/image-generation.ts',
    'backend/src/services/image-target-types.ts',
    'backend/src/services/provider-protocols.ts',
    'backend/src/services/storyboard-versions.ts',
    'backend/src/services/tts-generation.ts',
    'backend/src/services/unversioned-video-cleanup.ts',
    'backend/src/services/video-artifacts.ts',
    'backend/src/services/video-capabilities.ts',
    'backend/src/services/video-generation.ts',
    'backend/src/services/video-target-types.ts',
  ].sort()

  assert.deepEqual(fixedEngineeringTargets, expectedTargets)
})

test('fixed engineering paths stay outside production action skill loading', () => {
  for (const relativePath of fixedEngineeringTargets) {
    const absolutePath = path.join(repoRoot, relativePath)
    const source = readFileSync(absolutePath, 'utf-8')
    for (const pattern of forbiddenPatterns) {
      assert.doesNotMatch(
        source,
        pattern,
        `${relativePath} must not reference ${pattern}`,
      )
    }
  }
})
