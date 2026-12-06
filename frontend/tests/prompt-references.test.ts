import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPromptReferenceModel,
  replaceLooseReferenceTokens,
  visiblePromptReferenceCards,
} from '../app/composables/workbench/promptReferences.ts'

const referencePool = [
  { kind: 'character', entityId: 1, refName: 'MAYA', label: 'MAYA', imageUrl: 'static/images/maya.jpg' },
  { kind: 'scene', entityId: 2, refName: 'SMALL ROOM', label: 'SMALL ROOM', imageUrl: '' },
  { kind: 'character', entityId: 3, refName: 'LEO', label: 'LEO', imageUrl: 'static/images/leo.jpg' },
  { kind: 'character', entityId: 4, refName: '面具装击者', label: '面具装击者', imageUrl: '' },
  { kind: 'prop', entityId: 5, refName: 'RED KEY', label: 'RED KEY', imageUrl: 'static/images/red-key.jpg' },
  { kind: 'prop', entityId: 6, refName: '裂开的地砖与红光', label: '裂开的地砖与红光', imageUrl: 'static/images/tile.jpg' },
] as const

test('visible prompt reference cards hide unreferenced assets and keep referenced missing or unsent assets', () => {
  const model = buildPromptReferenceModel({
    prompt: '@MAYA 进入 @SMALL ROOM，握住 @RED KEY，看向 @裂开的地砖与红光。',
    recognitionPool: [...referencePool],
    contextPool: [...referencePool],
    maxReferenceImages: 2,
  })

  const cardsByName = new Map(model.cards.map(card => [card.refName, card]))
  assert.equal(cardsByName.get('LEO')?.status, 'unreferenced')
  assert.equal(cardsByName.get('面具装击者')?.status, 'unreferenced')

  const visibleCards = visiblePromptReferenceCards(model.cards)
  assert.deepEqual(visibleCards.map(card => card.refName), [
    'MAYA',
    'SMALL ROOM',
    'RED KEY',
    '裂开的地砖与红光',
  ])

  const visibleByName = new Map(visibleCards.map(card => [card.refName, card]))
  assert.equal(visibleByName.get('MAYA')?.status, 'ready')
  assert.equal(visibleByName.get('SMALL ROOM')?.status, 'missing')
  assert.equal(visibleByName.get('SMALL ROOM')?.statusLabel, '缺图，仅文本')
  assert.equal(visibleByName.get('RED KEY')?.status, 'ready')
  assert.equal(visibleByName.get('裂开的地砖与红光')?.status, 'unsent')
})

test('prompt reference model rejects Chinese action text glued to @reference tags', () => {
  const model = buildPromptReferenceModel({
    prompt: '@MAYA蹲在房间中央，@RED KEY微微发红。',
    recognitionPool: [...referencePool],
    contextPool: [...referencePool],
    maxReferenceImages: 2,
  })

  assert.deepEqual(model.state.matched, [])
  assert.deepEqual(model.state.unknown, ['MAYA蹲在房间中央', 'RED'])
  assert.match(model.validationMessage, /存在未识别引用/)
  assert.equal(visiblePromptReferenceCards(model.cards).length, 0)
})

test('prompt reference model treats storyboard table separators as reference boundaries', () => {
  const model = buildPromptReferenceModel({
    prompt: '镜头 #01｜资产：@MAYA、@RED KEY｜剧情事实：MAYA 拿起 RED KEY。',
    recognitionPool: [...referencePool],
    contextPool: [...referencePool],
    maxReferenceImages: 3,
  })

  assert.deepEqual(model.state.unknown, [])
  assert.deepEqual(model.state.matched, ['MAYA', 'RED KEY'])
  assert.equal(model.validationMessage, '')
})

test('loose prompt reference replacement separates Chinese action text from tags', () => {
  const prompt = replaceLooseReferenceTokens('MAYA蹲在房间中央，RED KEY微微发红。', [...referencePool])

  assert.equal(prompt, '@MAYA 蹲在房间中央，@RED KEY 微微发红。')
})
