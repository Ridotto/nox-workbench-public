import type { PromptReferenceAsset, PromptReferenceState } from './types'

export interface PromptReferenceModel {
  state: PromptReferenceState
  cards: PromptReferenceAsset[]
  highlightedPrompt: string
  sendableAssets: PromptReferenceAsset[]
  sendableImageUrls: string[]
  validationMessage: string
}

export function normalizeBackendReferenceCard(card: any): PromptReferenceAsset {
  const refName = compactPromptRefText(card?.ref_name || card?.refName || card?.label || '')
  return {
    kind: compactPromptRefText(card?.kind || 'custom_reference') as PromptReferenceAsset['kind'],
    entityId: Number(card?.entity_id || card?.entityId || card?.id || 0),
    refName,
    label: refName,
    imageUrl: compactPromptRefText(card?.image_url || card?.imageUrl || ''),
    versionLabel: compactPromptRefText(card?.version_label || card?.versionLabel || '当前图'),
    status: card?.status || 'unreferenced',
    statusLabel: compactPromptRefText(card?.status_label || card?.statusLabel || ''),
  }
}

export function applyBackendPromptReferenceValidation(localModel: PromptReferenceModel, backendResult: any): PromptReferenceModel {
  if (!backendResult) return localModel
  const cards = Array.isArray(backendResult.cards)
    ? backendResult.cards.map(normalizeBackendReferenceCard)
    : localModel.cards
  const matched = Array.isArray(backendResult.matched) ? backendResult.matched : []
  const unknown = Array.isArray(backendResult.unknown) ? backendResult.unknown : []
  const ambiguous = Array.isArray(backendResult.ambiguous) ? backendResult.ambiguous : []
  const matchedNames = new Set(cards
    .filter((asset: PromptReferenceAsset) => asset.status && asset.status !== 'unreferenced')
    .map((asset: PromptReferenceAsset) => asset.refName))
  const matchedAssets = cards.filter((asset: PromptReferenceAsset) => matchedNames.has(asset.refName))
  let validationMessage = ''
  if (backendResult.error) {
    validationMessage = backendResult.error
  } else if (ambiguous.length) {
    validationMessage = `引用不明确：${ambiguous.map((item: string) => `@${item}`).join('、')}，请使用完整引用名`
  } else if (unknown.length) {
    validationMessage = `存在未识别引用：${unknown.map((item: string) => `@${item}`).join('、')}`
  }
  const referenceImageUrls = Array.isArray(backendResult.reference_image_urls)
    ? backendResult.reference_image_urls
    : Array.isArray(backendResult.referenceImageUrls)
      ? backendResult.referenceImageUrls
      : localModel.sendableImageUrls
  return {
    ...localModel,
    state: {
      ...localModel.state,
      matchedAssets,
      matched,
      unknown,
      ambiguous,
    },
    cards,
    sendableAssets: matchedAssets.filter((asset: PromptReferenceAsset) => asset.status === 'ready'),
    sendableImageUrls: referenceImageUrls,
    validationMessage,
  }
}

export function visiblePromptReferenceCards(cards: PromptReferenceAsset[]) {
  return (cards || []).filter((asset: PromptReferenceAsset) => (
    !!compactPromptRefText(asset?.refName)
    && ['ready', 'missing', 'unsent'].includes(compactPromptRefText(asset?.status))
  ))
}

export function compactPromptRefText(value: unknown) {
  return String(value || '').trim()
}

function referenceKey(value: string) {
  return value.toLocaleLowerCase()
}

function isAsciiReferenceBoundaryChar(value: string) {
  return /^[A-Za-z0-9_#-]$/.test(value)
}

function isReferenceTagTerminator(value: string) {
  return !value || /\s/.test(value) || /^[,.;:!?，。！？、；：｜|）)\]】}>"'“”‘’]$/.test(value)
}

function matchingCloseBracket(open: string) {
  if (open === '（') return '）'
  if (open === '(') return ')'
  return ''
}

function findMatchingBracket(text: string, openIndex: number) {
  const open = text[openIndex]
  const close = matchingCloseBracket(open)
  if (!close) return -1
  let depth = 0
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === open) depth += 1
    if (text[index] === close) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function isBareReferenceBoundary(text: string, start: number, length: number, alias: string) {
  const previous = start > 0 ? text[start - 1] : ''
  const next = text[start + length] || ''
  if (previous === '@') return false
  if (/^[A-Za-z0-9]/.test(alias) && previous && isAsciiReferenceBoundaryChar(previous)) return false
  if (/[A-Za-z0-9]$/.test(alias) && next && isAsciiReferenceBoundaryChar(next)) return false
  return true
}

export function buildReferenceAliases(refName: string) {
  const aliases = new Set<string>()
  const fullName = compactPromptRefText(refName)
  if (!fullName) return []
  aliases.add(fullName)
  const beforeParen = compactPromptRefText(fullName.split(/[（(]/)[0])
  if (beforeParen && beforeParen !== fullName) aliases.add(beforeParen)
  const parenPattern = /[（(]([^（）()]+)[）)]/g
  for (const match of fullName.matchAll(parenPattern)) {
    const inner = compactPromptRefText(match[1])
    if (inner) aliases.add(inner)
  }
  return [...aliases]
}

export function escapePromptHtml(value: string) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function extractPromptReferences(prompt: string, pool: Array<Pick<PromptReferenceAsset, 'refName'>> | string[]) {
  const refNames = (pool || []).map((item) => (
    typeof item === 'string' ? item : item?.refName
  ))
  const tokenRecords = new Map<string, Array<{ token: string; refName: string; isFullName: boolean }>>()
  for (const rawName of refNames) {
    const refName = compactPromptRefText(rawName)
    if (!refName) continue
    for (const token of buildReferenceAliases(refName)) {
      const key = referenceKey(token)
      const records = tokenRecords.get(key) || []
      records.push({ token, refName, isFullName: token === refName })
      tokenRecords.set(key, records)
    }
  }
  const names = [...tokenRecords.keys()].sort((a, b) => b.length - a.length)
  const matched = new Set<string>()
  const unknown = new Set<string>()
  const ambiguous = new Set<string>()
  const matches: Array<{ token: string; refName: string }> = []
  const text = String(prompt || '')

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '@') continue
    const tail = text.slice(index + 1)
    const tailKey = referenceKey(tail)
    const hit = names.find((name) => {
      const token = tokenRecords.get(name)?.[0]?.token || name
      return tailKey.startsWith(name) && isReferenceTagTerminator(text[index + 1 + token.length] || '')
    })
    if (hit) {
      const records = tokenRecords.get(hit) || []
      const fullNameRecords = records.filter(item => item.isFullName)
      const candidateRecords = fullNameRecords.length ? fullNameRecords : records
      const refNames = [...new Set(candidateRecords.map(item => item.refName))]
      const matchedToken = tail.slice(0, records[0]?.token.length || hit.length)
      if (refNames.length === 1) {
        matched.add(matchedToken)
        matches.push({ token: matchedToken, refName: refNames[0] })
      } else {
        ambiguous.add(matchedToken)
      }
      index += matchedToken.length
      continue
    }
    const raw = tail.match(/^([^\s，。！？、:：;；,.!?()[\]{}<>@｜|]+)/)?.[1]
    if (raw) {
      unknown.add(raw)
      index += raw.length
    }
  }

  return {
    matched: [...matched],
    unknown: [...unknown],
    ambiguous: [...ambiguous],
    matches,
  }
}

export function buildPromptReferenceLines(pool: PromptReferenceAsset[]) {
  const byKind = {
    scene: pool.filter(item => item.kind === 'scene').map(item => `@${item.refName}`),
    character: pool.filter(item => item.kind === 'character').map(item => `@${item.refName}`),
    prop: pool.filter(item => item.kind === 'prop').map(item => `@${item.refName}`),
    custom_reference: pool.filter(item => item.kind === 'custom_reference' || item.kind === 'prompt_reference').map(item => `@${item.refName}`),
  }
  return [
    byKind.scene.length ? `场景：${byKind.scene.join('、')}` : '',
    byKind.character.length ? `角色：${byKind.character.join('、')}` : '',
    byKind.prop.length ? `道具：${byKind.prop.join('、')}` : '',
    byKind.custom_reference.length ? `参考：${byKind.custom_reference.join('、')}` : '',
  ].filter(Boolean).join('\n')
}

export function stripAutoReferenceBlock(prompt: string) {
  const lines = String(prompt || '').split('\n')
  let index = 0
  while (index < lines.length && /^(场景|角色|道具|参考)：/.test(lines[index].trim())) {
    index += 1
  }
  while (index < lines.length && !lines[index].trim()) index += 1
  return lines.slice(index).join('\n').trim()
}

function suffixResolvesToSameReference(value: string, refName: string, aliases: Array<{ alias: string; refName: string }>) {
  const raw = compactPromptRefText(value).replace(/^@+/, '')
  if (!raw) return false
  if (raw === refName || buildReferenceAliases(refName).includes(raw)) return true
  const rawKey = referenceKey(raw)
  return aliases
    .filter(item => item.refName === refName)
    .some((item) => {
      const aliasKey = referenceKey(item.alias)
      if (!rawKey.startsWith(aliasKey)) return false
      const rest = compactPromptRefText(raw.slice(item.alias.length))
      if (!rest) return true
      const open = rest[0]
      const close = matchingCloseBracket(open)
      return !!close && rest.endsWith(close)
    })
}

function skipAliasSuffix(text: string, index: number, refName: string, aliases: Array<{ alias: string; refName: string }>) {
  let cursor = index
  while (text[cursor] === ' ') cursor += 1
  const open = text[cursor]
  if (!matchingCloseBracket(open)) return index
  const closeIndex = findMatchingBracket(text, cursor)
  if (closeIndex < 0) return index
  const suffix = compactPromptRefText(text.slice(cursor + 1, closeIndex))
  return suffixResolvesToSameReference(suffix, refName, aliases) ? closeIndex + 1 : index
}

export function replaceLooseReferenceTokens(
  prompt: string,
  pool: PromptReferenceAsset[],
  options: { prefixBareReferences?: boolean } = {},
) {
  const text = String(prompt || '')
  const prefixBareReferences = options.prefixBareReferences !== false
  const tokenRecords = new Map<string, Array<{ alias: string; refName: string; isFullName: boolean }>>()
  for (const asset of pool || []) {
    const refName = compactPromptRefText(asset?.refName || '')
    if (!refName) continue
    for (const alias of buildReferenceAliases(refName)) {
      const key = referenceKey(alias)
      const records = tokenRecords.get(key) || []
      records.push({ alias, refName, isFullName: alias === refName })
      tokenRecords.set(key, records)
    }
  }
  const aliasRecords = [...tokenRecords.entries()]
    .map(([key, records]) => {
      const fullNameRecords = records.filter(item => item.isFullName)
      const candidateRecords = fullNameRecords.length ? fullNameRecords : records
      const refNames = [...new Set(candidateRecords.map(item => item.refName))]
      return {
        key,
        alias: records[0]?.alias || key,
        refName: refNames.length === 1 ? refNames[0] : '',
      }
    })
    .filter(record => record.refName)
    .sort((a, b) => b.key.length - a.key.length)
  let output = ''
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '@') {
      const tail = text.slice(index + 1)
      const tailKey = referenceKey(tail)
      const match = aliasRecords.find(record => (
        tailKey.startsWith(record.key)
        && isReferenceTagTerminator(text[index + 1 + record.alias.length] || '')
      ))
      if (!match) {
        output += text[index]
        continue
      }
      output += `@${match.refName}`
      index = skipAliasSuffix(text, index + match.alias.length + 1, match.refName, aliasRecords) - 1
      continue
    }
    if (!prefixBareReferences) {
      output += text[index]
      continue
    }
    const tail = text.slice(index + 1)
    const currentTail = text.slice(index)
    const tailKey = referenceKey(currentTail)
    const match = aliasRecords.find(record => (
      tailKey.startsWith(record.key)
      && isBareReferenceBoundary(text, index, record.alias.length, record.alias)
    ))
    if (!match) {
      output += text[index]
      continue
    }
    const next = text[index + match.alias.length] || ''
    const separator = isReferenceTagTerminator(next) ? '' : ' '
    output += `@${match.refName}${separator}`
    index += match.alias.length - 1
  }
  return output
}

export function refreshPromptAssetLinks(
  currentPrompt: string,
  contextPool: PromptReferenceAsset[],
  normalizeBody?: (value: string) => string,
) {
  const strippedPrompt = stripAutoReferenceBlock(currentPrompt)
  const bodyPrompt = normalizeBody ? normalizeBody(strippedPrompt) : strippedPrompt
  const referenceLines = buildPromptReferenceLines(contextPool)
  return [referenceLines, bodyPrompt.trim()].filter(Boolean).join('\n')
}

export function buildPromptReferenceModel({
  prompt,
  recognitionPool,
  contextPool,
  maxReferenceImages,
  reservedImageCount = 0,
}: {
  prompt: string
  recognitionPool: PromptReferenceAsset[]
  contextPool: PromptReferenceAsset[]
  maxReferenceImages: number
  reservedImageCount?: number
}): PromptReferenceModel {
  const parsed = extractPromptReferences(prompt, recognitionPool)
  const matchedRefNames = new Set(parsed.matches.map(item => item.refName))
  const matchedAssets = recognitionPool.filter(item => matchedRefNames.has(item.refName))
  const cards: PromptReferenceAsset[] = []
  const seenCards = new Set<string>()
  const addCard = (asset: PromptReferenceAsset) => {
    const key = `${asset.kind}:${asset.entityId}:${asset.refName}`
    if (!asset.refName || seenCards.has(key)) return
    seenCards.add(key)
    cards.push({ ...asset })
  }
  for (const asset of contextPool) addCard(asset)
  for (const asset of matchedAssets) addCard(asset)

  const limit = Math.max(0, Math.floor(Number(maxReferenceImages || 0)))
  const reserved = Math.max(0, Math.floor(Number(reservedImageCount || 0)))
  const availableSlots = Math.max(0, limit - reserved)
  const readyUrls = new Set<string>()
  const overflowUrls = new Set<string>()
  const sendableAssets: PromptReferenceAsset[] = []
  const sendableImageUrls: string[] = []
  for (const asset of matchedAssets) {
    const imageUrl = compactPromptRefText(asset.imageUrl)
    if (!imageUrl) continue
    if (readyUrls.has(imageUrl)) continue
    if (sendableImageUrls.length < availableSlots) {
      readyUrls.add(imageUrl)
      sendableImageUrls.push(imageUrl)
      sendableAssets.push(asset)
    } else {
      overflowUrls.add(imageUrl)
    }
  }

  const renderedCards = cards.map((asset) => {
    const referenced = matchedRefNames.has(asset.refName)
    const imageUrl = compactPromptRefText(asset.imageUrl)
    if (!referenced) {
      return { ...asset, status: 'unreferenced' as const, statusLabel: '未引用' }
    }
    if (!imageUrl) {
      return { ...asset, status: 'missing' as const, statusLabel: '缺图，仅文本' }
    }
    if (readyUrls.has(imageUrl)) return { ...asset, status: 'ready' as const, statusLabel: '会发送' }
    if (overflowUrls.has(imageUrl)) return { ...asset, status: 'unsent' as const, statusLabel: '超出上限' }
    return { ...asset, status: 'missing' as const, statusLabel: '缺图，仅文本' }
  })

  let validationMessage = ''
  if (parsed.ambiguous.length) {
    validationMessage = `引用不明确：${parsed.ambiguous.map(item => `@${item}`).join('、')}，请使用完整引用名`
  } else if (parsed.unknown.length) {
    validationMessage = `存在未识别引用：${parsed.unknown.map(item => `@${item}`).join('、')}`
  } else if (overflowUrls.size || reserved > limit) {
    const total = reserved + readyUrls.size + overflowUrls.size
    validationMessage = `当前模型最多发送 ${limit} 张参考图，当前会用到 ${total} 张；请减少 @引用或关闭额外参考图`
  }

  const text = String(prompt || '')
  let highlightedPrompt = ''
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '@') {
      highlightedPrompt += escapePromptHtml(text[index])
      continue
    }
    const tail = text.slice(index + 1)
    const tailKey = referenceKey(tail)
    const hit = parsed.matches.find(item => (
      tailKey.startsWith(referenceKey(item.token))
      && isReferenceTagTerminator(text[index + 1 + item.token.length] || '')
    ))
    if (hit) {
      highlightedPrompt += `<strong class="prompt-ref-hit">@${escapePromptHtml(hit.token)}</strong>`
      index += hit.token.length
      continue
    }
    highlightedPrompt += escapePromptHtml(text[index])
  }

  return {
    state: {
      pool: recognitionPool,
      matchedAssets,
      matched: parsed.matched,
      unknown: parsed.unknown,
      ambiguous: parsed.ambiguous,
    },
    cards: renderedCards,
    highlightedPrompt: highlightedPrompt || escapePromptHtml(text) || '&nbsp;',
    sendableAssets,
    sendableImageUrls,
    validationMessage,
  }
}
