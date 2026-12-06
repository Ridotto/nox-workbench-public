export type ReferenceNameMatch = {
  token: string
  refName: string
}

export type ReferenceNameParseResult = {
  matched: string[]
  unknown: string[]
  ambiguous: string[]
  matches: ReferenceNameMatch[]
}

type ReferenceAliasRecord = {
  key: string
  token: string
  refName: string
}

function compact(value: unknown) {
  return String(value ?? '').trim()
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

function isBareReferenceBoundary(text: string, start: number, length: number, alias: string) {
  const previous = start > 0 ? text[start - 1] : ''
  const next = text[start + length] || ''
  if (previous === '@') return false
  if (/^[A-Za-z0-9]/.test(alias) && previous && isAsciiReferenceBoundaryChar(previous)) return false
  if (/[A-Za-z0-9]$/.test(alias) && next && isAsciiReferenceBoundaryChar(next)) return false
  return true
}

function isTaggedReferenceBoundary(text: string, start: number, length: number) {
  const next = text[start + length] || ''
  return isReferenceTagTerminator(next)
}

function shouldRepairTaggedReferenceGlue(text: string, start: number, length: number) {
  const next = text[start + length] || ''
  return !!next && !isReferenceTagTerminator(next) && !isAsciiReferenceBoundaryChar(next)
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

export function buildReferenceAliases(refName: string) {
  const aliases = new Set<string>()
  const fullName = compact(refName)
  if (!fullName) return []
  aliases.add(fullName)

  const beforeParen = compact(fullName.split(/[（(]/)[0])
  if (beforeParen && beforeParen !== fullName) aliases.add(beforeParen)

  const parenPattern = /[（(]([^（）()]+)[）)]/g
  for (const match of fullName.matchAll(parenPattern)) {
    const inner = compact(match[1])
    if (inner) aliases.add(inner)
  }

  return Array.from(aliases)
}

function buildReferenceAliasRecords(registeredNames: string[]): ReferenceAliasRecord[] {
  const tokenRecords = new Map<string, Array<{ token: string; refName: string; isFullName: boolean }>>()
  for (const rawName of registeredNames || []) {
    const refName = compact(rawName)
    if (!refName) continue
    for (const token of buildReferenceAliases(refName)) {
      const key = referenceKey(token)
      const records = tokenRecords.get(key) || []
      records.push({ token, refName, isFullName: token === refName })
      tokenRecords.set(key, records)
    }
  }
  return Array.from(tokenRecords.entries())
    .map(([key, records]) => {
      const fullNameRecords = records.filter(item => item.isFullName)
      const candidateRecords = fullNameRecords.length ? fullNameRecords : records
      const refNames = Array.from(new Set(candidateRecords.map(item => item.refName)))
      return {
        key,
        token: records[0]?.token || key,
        refName: refNames.length === 1 ? refNames[0] : '',
      }
    })
    .filter(item => item.refName)
    .sort((a, b) => b.key.length - a.key.length)
}

function suffixResolvesToSameReference(value: string, refName: string, aliases: ReferenceAliasRecord[]) {
  const raw = compact(value).replace(/^@+/, '')
  if (!raw) return false
  if (raw === refName || buildReferenceAliases(refName).includes(raw)) return true
  const rawKey = referenceKey(raw)
  return aliases
    .filter(item => item.refName === refName)
    .some((item) => {
      if (!rawKey.startsWith(item.key)) return false
      const rest = compact(raw.slice(item.token.length))
      if (!rest) return true
      const open = rest[0]
      const close = matchingCloseBracket(open)
      return !!close && rest.endsWith(close)
    })
}

function skipDuplicateReferenceSuffix(text: string, index: number, refName: string, aliases: ReferenceAliasRecord[]) {
  let cursor = index
  while (text[cursor] === ' ') cursor += 1
  const open = text[cursor]
  if (!matchingCloseBracket(open)) return index
  const closeIndex = findMatchingBracket(text, cursor)
  if (closeIndex < 0) return index
  const suffix = text.slice(cursor + 1, closeIndex)
  return suffixResolvesToSameReference(suffix, refName, aliases) ? closeIndex + 1 : index
}

export function normalizeReferenceNamesInPrompt(
  prompt: string,
  registeredNames: string[],
  options?: { skipDialogueLines?: boolean; prefixBareReferences?: boolean },
) {
  const aliases = buildReferenceAliasRecords(registeredNames || [])
  if (!aliases.length) return String(prompt || '')
  const prefixBareReferences = options?.prefixBareReferences !== false

  const normalizeLine = (text: string) => {
    if (options?.skipDialogueLines && isDialogueLikeLine(text)) return text
    let output = ''
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === '@') {
        const tail = text.slice(index + 1)
        const tailKey = referenceKey(tail)
        const tagged = aliases.find(item => (
          tailKey.startsWith(item.key)
          && isTaggedReferenceBoundary(text, index + 1, item.token.length)
        ))
        if (tagged) {
          output += `@${tagged.refName}`
          index = skipDuplicateReferenceSuffix(text, index + 1 + tagged.token.length, tagged.refName, aliases) - 1
          continue
        }
        const glued = aliases.find(item => (
          tailKey.startsWith(item.key)
          && shouldRepairTaggedReferenceGlue(text, index + 1, item.token.length)
        ))
        if (glued) {
          const nextIndex = skipDuplicateReferenceSuffix(text, index + 1 + glued.token.length, glued.refName, aliases)
          const next = text[nextIndex] || ''
          const separator = isReferenceTagTerminator(next) ? '' : ' '
          output += `@${glued.refName}${separator}`
          index = nextIndex - 1
          continue
        }
        output += text[index]
        continue
      }
      if (!prefixBareReferences) {
        output += text[index]
        continue
      }
      const tail = text.slice(index)
      const tailKey = referenceKey(tail)
      const match = aliases.find(item => (
        tailKey.startsWith(item.key)
        && isBareReferenceBoundary(text, index, item.token.length, item.token)
      ))
      if (!match) {
        output += text[index]
        continue
      }
      const separator = isTaggedReferenceBoundary(text, index, match.token.length) ? '' : ' '
      output += `@${match.refName}${separator}`
      index += match.token.length - 1
    }
    return output
  }

  return String(prompt || '').split(/(\r?\n)/).map((part) => (
    part === '\n' || part === '\r\n' ? part : normalizeLine(part)
  )).join('')
}

function isDialogueLikeLine(line: string) {
  return /^(?:\s*)(?:台词\d*|对白\d*|旁白\d*|画外音\d*|内心独白\d*)[（(:：]/.test(line)
}

function isPromptBodyHeading(line: string) {
  return /^(?:全局要求|风格|镜头|画面|台词\d*|对白\d*|旁白\d*|画外音\d*|内心独白\d*|音效|时长)\s*[:：]/.test(line)
    || /^\d+(?:\s*[-–—~至]\s*\d+)?\s*(?:秒|s)\s*[:：]/i.test(line)
}

export function stripLeadingReferenceBlock(prompt: string) {
  const lines = String(prompt || '').split(/\r?\n/)
  let index = 0
  while (index < lines.length && !compact(lines[index])) index += 1
  if (!/^参考\s*[:：]/.test(compact(lines[index] || ''))) return String(prompt || '').trim()

  index += 1
  while (index < lines.length) {
    const line = compact(lines[index] || '')
    if (!line) {
      index += 1
      break
    }
    if (isPromptBodyHeading(line)) break
    index += 1
  }
  return lines.slice(index).join('\n').trim()
}

export function prefixBareReferenceNames(
  prompt: string,
  registeredNames: string[],
  options?: { skipDialogueLines?: boolean },
) {
  const aliases = buildReferenceAliasRecords(registeredNames || [])
  if (!aliases.length) return String(prompt || '')

  const prefixLine = (text: string) => {
    if (options?.skipDialogueLines && isDialogueLikeLine(text)) return text
    let output = ''
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === '@') {
        const tail = text.slice(index + 1)
        const tailKey = referenceKey(tail)
        const tagged = aliases.find(item => (
          tailKey.startsWith(item.key)
          && isTaggedReferenceBoundary(text, index + 1, item.token.length)
        ))
        if (tagged) {
          output += `@${tail.slice(0, tagged.token.length)}`
          index += tagged.token.length
          continue
        }
        const glued = aliases.find(item => (
          tailKey.startsWith(item.key)
          && shouldRepairTaggedReferenceGlue(text, index + 1, item.token.length)
        ))
        if (glued) {
          output += `@${glued.refName} `
          index += glued.token.length
          continue
        }
        output += text[index]
        continue
      }
      const tail = text.slice(index)
      const tailKey = referenceKey(tail)
      const match = aliases.find(item => (
        tailKey.startsWith(item.key)
        && isBareReferenceBoundary(text, index, item.token.length, item.token)
      ))
      if (!match) {
        output += text[index]
        continue
      }
      const separator = isTaggedReferenceBoundary(text, index, match.token.length) ? '' : ' '
      output += `@${match.refName}${separator}`
      index += match.token.length - 1
    }
    return output
  }

  return String(prompt || '').split(/(\r?\n)/).map((part) => (
    part === '\n' || part === '\r\n' ? part : prefixLine(part)
  )).join('')
}

export function replaceReferenceTagsWithNames(prompt: string, registeredNames: string[]) {
  const aliases = buildReferenceAliasRecords(registeredNames || [])
  if (!aliases.length) return String(prompt || '')

  const text = String(prompt || '')
  let output = ''
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '@') {
      output += text[index]
      continue
    }
    const tail = text.slice(index + 1)
    const tailKey = referenceKey(tail)
    const match = aliases.find(item => (
      tailKey.startsWith(item.key)
      && isTaggedReferenceBoundary(text, index + 1, item.token.length)
    ))
    if (!match) {
      output += text[index]
      continue
    }
    output += match.refName
    index += match.token.length
  }
  return output
}

export function extractReferenceTags(prompt: string): string[] {
  const tags: string[] = []
  const seen = new Set<string>()
  for (const match of String(prompt || '').matchAll(/@([^\s@，。！？、,.;:：；｜|\]】]+)/g)) {
    const tag = match[1]?.trim()
    if (tag && !seen.has(tag)) {
      seen.add(tag)
      tags.push(tag)
    }
  }
  return tags
}

export function extractReferenceNamesFromPrompt(prompt: string, registeredNames: string[]): ReferenceNameParseResult {
  const tokenRecords = new Map<string, Array<{ token: string; refName: string; isFullName: boolean }>>()
  for (const rawName of registeredNames || []) {
    const refName = compact(rawName)
    if (!refName) continue
    for (const token of buildReferenceAliases(refName)) {
      const key = referenceKey(token)
      const records = tokenRecords.get(key) || []
      records.push({ token, refName, isFullName: token === refName })
      tokenRecords.set(key, records)
    }
  }
  const names = Array.from(tokenRecords.keys()).sort((a, b) => b.length - a.length)
  const matched = new Set<string>()
  const unknown = new Set<string>()
  const ambiguous = new Set<string>()
  const matches: ReferenceNameMatch[] = []
  const text = String(prompt || '')

  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '@') continue
    const tail = text.slice(i + 1)
    const tailKey = referenceKey(tail)
    const hit = names.find((name) => (
      tailKey.startsWith(name)
      && isTaggedReferenceBoundary(text, i + 1, tokenRecords.get(name)?.[0]?.token.length || name.length)
    ))
    if (hit) {
      const records = tokenRecords.get(hit) || []
      const fullNameRecords = records.filter(item => item.isFullName)
      const candidateRecords = fullNameRecords.length ? fullNameRecords : records
      const refNames = Array.from(new Set(candidateRecords.map(item => item.refName)))
      const matchedToken = tail.slice(0, records[0]?.token.length || hit.length)
      if (refNames.length === 1) {
        matched.add(matchedToken)
        matches.push({ token: matchedToken, refName: refNames[0] })
      } else {
        ambiguous.add(matchedToken)
      }
      i += matchedToken.length
      continue
    }

    const unknownMatch = tail.match(/^([^\s，。！？、:：;；,.!?()[\]{}<>@｜|]+)/)
    if (unknownMatch?.[1]) {
      unknown.add(unknownMatch[1])
      i += unknownMatch[1].length
    }
  }

  return {
    matched: Array.from(matched),
    unknown: Array.from(unknown),
    ambiguous: Array.from(ambiguous),
    matches,
  }
}
