import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ASSET_LIBRARY_WRITE_BRIDGE_MODE_ENV,
  buildAssetLibraryWriteBridgeDraft,
  resolveAssetLibraryWriteBridgeConfig,
} from '../src/services/asset-library-write-bridge.js'

test('asset library write bridge defaults to off and builds no write operations', () => {
  const config = resolveAssetLibraryWriteBridgeConfig({ env: {} })
  assert.equal(config.mode, 'off')
  assert.equal(config.enabled, false)
  assert.equal(config.transactional, false)
  assert.equal(config.source, 'default')

  const draft = buildAssetLibraryWriteBridgeDraft({
    legacy: {
      kind: 'character',
      legacyId: 12,
      dramaId: 3,
      canonicalName: '林雨',
      description: '女主',
      prompt: '标准形象',
      imageGenerationId: 99,
      localPath: 'static/images/linyu.png',
      createdAt: '2026-05-02T00:00:00.000Z',
      updatedAt: '2026-05-02T00:00:00.000Z',
    },
  })

  assert.equal(draft.mode, 'off')
  assert.equal(draft.enabled, false)
  assert.equal(draft.design_only, true)
  assert.equal(draft.writes_executed, false)
  assert.deepEqual(draft.operations, [])
})

test('asset library write bridge shadow mode produces only a dry-run operation plan', () => {
  const draft = buildAssetLibraryWriteBridgeDraft({
    mode: 'shadow',
    legacy: {
      kind: 'prop',
      legacyId: 7,
      dramaId: 3,
      canonicalName: '怀表',
      referenceName: '主角怀表',
      isGlobal: true,
      description: '反复出现的重要道具',
      prompt: '复古金属怀表',
      imageGenerationId: 88,
      localPath: 'static/props/watch.png',
      createdAt: '2026-05-02T00:00:00.000Z',
      updatedAt: '2026-05-02T00:00:00.000Z',
    },
    version: {
      label: '标准版',
      stateName: '标准版',
      imageGenerationId: 88,
      localPath: 'static/props/watch.png',
    },
    occurrence: {
      episodeId: 18,
      storyboardId: 101,
      roleInScene: 'prop',
    },
  })

  assert.equal(draft.mode, 'shadow')
  assert.equal(draft.enabled, true)
  assert.equal(draft.design_only, true)
  assert.equal(draft.writes_executed, false)
  assert.equal(draft.operations.length, 4)
  assert.deepEqual(draft.operations.map(item => item.target_table), [
    'asset_identities',
    'asset_legacy_links',
    'asset_versions',
    'asset_occurrences',
  ])

  const identity = draft.operations[0]
  assert.equal(identity.action, 'upsert')
  assert.equal(identity.values.scope, 'global')
  assert.equal(identity.values.kind, 'prop')
  assert.equal(identity.values.canonical_name, '怀表')

  const occurrence = draft.operations[3]
  assert.equal(occurrence.action, 'insert')
  assert.equal(occurrence.values.episode_id, 18)
  assert.equal(occurrence.values.storyboard_id, 101)
})

test('asset library write bridge rejects invalid modes and marks dual write as transactional', () => {
  const invalidConfig = resolveAssetLibraryWriteBridgeConfig({
    mode: 'enabled',
    env: { [ASSET_LIBRARY_WRITE_BRIDGE_MODE_ENV]: 'shadow' },
  })
  assert.equal(invalidConfig.mode, 'off')
  assert.equal(invalidConfig.enabled, false)
  assert.equal(invalidConfig.warnings.length, 1)

  const dualConfig = resolveAssetLibraryWriteBridgeConfig({ mode: 'dual_write_required' })
  assert.equal(dualConfig.mode, 'dual_write_required')
  assert.equal(dualConfig.enabled, true)
  assert.equal(dualConfig.transactional, true)
})
