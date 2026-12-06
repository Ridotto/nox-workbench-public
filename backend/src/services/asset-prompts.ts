import { renderPromptTemplate } from './prompt-templates.js'
import { firstUserFacingAssetPrompt } from './prompt-sanitizer.js'

function compactText(value: unknown) {
  return String(value ?? '').trim()
}

export function resolveDirectPromptOverride(overridePrompt: unknown, fallbackPrompt: string) {
  const direct = compactText(overridePrompt)
  return direct || fallbackPrompt
}

export function buildCharacterImagePrompt(
  character: {
    name?: string | null
    appearance?: string | null
    description?: string | null
    personality?: string | null
  },
  template: string,
) {
  return renderPromptTemplate(template, {
    name: character.name || '',
    appearance: character.appearance || '',
    description: character.description || '',
    personality: character.personality || '',
    style: 'cinematic',
  })
}

export function buildSceneImagePrompt(
  scene: {
    location?: string | null
    time?: string | null
    description?: string | null
    prompt?: string | null
  },
  template: string,
) {
  const locationTimeFallback = [scene.location, scene.time].map(compactText).filter(Boolean).join('，')
  const description = firstUserFacingAssetPrompt(scene.description, scene.prompt, locationTimeFallback, scene.location)
  const prompt = firstUserFacingAssetPrompt(scene.prompt, scene.description, locationTimeFallback, scene.location)
  return renderPromptTemplate(template, {
    location: scene.location || '',
    time: scene.time || '',
    description,
    prompt,
    style: 'cinematic',
  })
}

export function buildPropImagePrompt(
  prop: {
    name?: string | null
    type?: string | null
    description?: string | null
    prompt?: string | null
  },
  template: string,
) {
  return renderPromptTemplate(template, {
    name: prop.name || '',
    type: prop.type || '',
    appearance: prop.type || '',
    description: prop.description || (prop.prompt ? '' : '关键叙事道具'),
    prompt: prop.prompt || '',
    personality: '',
    style: 'product',
  })
}
