import assert from 'node:assert/strict'
import test from 'node:test'

const {
  buildCharacterImagePrompt,
  buildSceneImagePrompt,
  buildPropImagePrompt,
  resolveDirectPromptOverride,
} = await import('../src/services/asset-prompts.js')

test('resolveDirectPromptOverride prefers explicit prompt override', () => {
  assert.equal(resolveDirectPromptOverride('  direct prompt  ', 'fallback prompt'), 'direct prompt')
})

test('resolveDirectPromptOverride falls back when override is empty', () => {
  assert.equal(resolveDirectPromptOverride('   ', 'fallback prompt'), 'fallback prompt')
})

test('buildCharacterImagePrompt renders final prompt from template values', () => {
  const prompt = buildCharacterImagePrompt({
    name: '林雨',
    appearance: '短发，深色风衣',
    description: '年轻女刑警，目光警觉',
    personality: '冷静、固执',
  }, '角色：{{name}}；{{appearance}}；{{description}}；{{personality}}；风格：{{style}}')

  assert.equal(prompt, '角色：林雨；短发，深色风衣；年轻女刑警，目光警觉；冷静、固执；风格：cinematic')
})

test('buildSceneImagePrompt renders final scene prompt', () => {
  const prompt = buildSceneImagePrompt({
    location: '废弃工厂',
    time: '夜晚',
    prompt: '冷色顶灯，铁桌与阴影交错',
  }, '场景：{{location}}；时间：{{time}}；{{prompt}}；风格：{{style}}')

  assert.equal(prompt, '场景：废弃工厂；时间：夜晚；冷色顶灯，铁桌与阴影交错；风格：cinematic')
})

test('buildSceneImagePrompt does not reuse generated production prompt as editable asset prompt', () => {
  const prompt = buildSceneImagePrompt({
    location: '宫殿寝殿',
    time: '白天',
    prompt: '生产动作：场景图生成（scene_image）\n【本环节 Skill 规则】\n## Skill: scene_image',
  }, '场景：{{location}}；时间：{{time}}；{{prompt}}；风格：{{style}}')

  assert.equal(prompt, '场景：宫殿寝殿；时间：白天；宫殿寝殿，白天；风格：cinematic')
})

test('buildPropImagePrompt renders final prop prompt with product style', () => {
  const prompt = buildPropImagePrompt({
    name: '青铜怀表',
    type: '关键线索',
    description: '带刻字的旧式怀表',
    prompt: 'aged bronze pocket watch',
  }, '道具：{{name}}；类型：{{type}}；{{description}}；{{prompt}}；风格：{{style}}')

  assert.equal(prompt, '道具：青铜怀表；类型：关键线索；带刻字的旧式怀表；aged bronze pocket watch；风格：product')
})
