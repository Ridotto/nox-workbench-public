export class StructuredOutputParseError extends Error {}

type ExtractJsonPayloadOptions = {
  arrayKey?: string
  recoverArrayKeys?: string[]
}

type TopLevelEntry = {
  key: string
  valueText: string
}

function compact(value: unknown) {
  return String(value ?? '').trim()
}

export function stripCodeFence(text: string) {
  return text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
}

export function loosenTrailingCommas(text: string) {
  return text.replace(/,\s*([}\]])/g, '$1')
}

export function parseCandidateJson(candidate: string) {
  const firstPass = stripCodeFence(candidate.trim())
  try {
    return JSON.parse(firstPass)
  } catch {
    return JSON.parse(loosenTrailingCommas(firstPass))
  }
}

function skipWhitespace(text: string, index: number) {
  let next = index
  while (next < text.length && /\s/.test(text[next])) next += 1
  return next
}

function readJsonString(text: string, index: number) {
  if (text[index] !== '"') throw new StructuredOutputParseError('AI 结构化输出 JSON 字段名格式异常')
  let next = index + 1
  while (next < text.length) {
    const char = text[next]
    if (char === '\\') {
      next += 2
      continue
    }
    if (char === '"') {
      const raw = text.slice(index, next + 1)
      return { value: JSON.parse(raw) as string, end: next + 1 }
    }
    next += 1
  }
  throw new StructuredOutputParseError('AI 结构化输出 JSON 字符串未闭合')
}

function findJsonValueEnd(text: string, index: number, limit: number) {
  let depth = 0
  let inString = false
  let next = index
  while (next < limit) {
    const char = text[next]
    if (inString) {
      if (char === '\\') {
        next += 2
        continue
      }
      if (char === '"') inString = false
      next += 1
      continue
    }
    if (char === '"') {
      inString = true
      next += 1
      continue
    }
    if (char === '{' || char === '[') depth += 1
    else if (char === '}' || char === ']') depth -= 1
    else if (char === ',' && depth === 0) break
    next += 1
  }
  return next
}

function readTopLevelEntries(candidate: string): TopLevelEntry[] {
  const raw = loosenTrailingCommas(stripCodeFence(candidate.trim()))
  const start = skipWhitespace(raw, 0)
  if (raw[start] !== '{') return []
  let end = raw.length - 1
  while (end > start && /\s/.test(raw[end])) end -= 1
  if (raw[end] !== '}') return []

  const entries: TopLevelEntry[] = []
  let index = start + 1
  while (index < end) {
    index = skipWhitespace(raw, index)
    if (raw[index] === ',') {
      index += 1
      continue
    }
    if (index >= end) break

    const key = readJsonString(raw, index)
    index = skipWhitespace(raw, key.end)
    if (raw[index] !== ':') throw new StructuredOutputParseError('AI 结构化输出 JSON 字段缺少冒号')
    index = skipWhitespace(raw, index + 1)
    const valueEnd = findJsonValueEnd(raw, index, end)
    const valueText = raw.slice(index, valueEnd).trim()
    if (!valueText) throw new StructuredOutputParseError('AI 结构化输出 JSON 字段值为空')
    entries.push({ key: key.value, valueText })
    index = valueEnd
  }
  return entries
}

function recoverDuplicateArrayKeys(candidate: string, recoverArrayKeys: string[]) {
  if (!recoverArrayKeys.length) return null
  const entries = readTopLevelEntries(candidate)
  if (!entries.length) return null

  const entriesByKey = new Map<string, TopLevelEntry[]>()
  for (const entry of entries) {
    entriesByKey.set(entry.key, [...(entriesByKey.get(entry.key) || []), entry])
  }

  const duplicates = [...entriesByKey.entries()].filter(([, items]) => items.length > 1)
  if (!duplicates.length) return null

  const recoverableKeys = new Set(recoverArrayKeys.map(compact).filter(Boolean))
  const recovered: Record<string, unknown[]> = {}
  for (const [key, items] of duplicates) {
    if (!recoverableKeys.has(key)) {
      throw new StructuredOutputParseError(`AI 结构化输出含有重复顶层字段: ${key}`)
    }
    const arrays = items.map((item) => {
      const parsed = parseCandidateJson(item.valueText)
      if (!Array.isArray(parsed)) {
        throw new StructuredOutputParseError(`AI 结构化输出重复字段 ${key} 不是数组`)
      }
      return parsed
    })
    const nonEmpty = arrays.filter(item => item.length > 0)
    if (nonEmpty.length === 1) {
      recovered[key] = nonEmpty[0]
      continue
    }
    if (nonEmpty.length > 1) {
      const first = JSON.stringify(nonEmpty[0])
      if (nonEmpty.every(item => JSON.stringify(item) === first)) {
        recovered[key] = nonEmpty[0]
        continue
      }
      throw new StructuredOutputParseError(`AI 结构化输出重复字段 ${key} 包含多组非空内容，请重试`)
    }
    throw new StructuredOutputParseError(`AI 结构化输出重复字段 ${key} 均为空，请重试`)
  }

  const parsed = parseCandidateJson(candidate)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return { ...parsed, ...recovered }
}

export function extractJsonPayload(text: string, options: ExtractJsonPayloadOptions = {}) {
  const raw = stripCodeFence(compact(text))
  if (!raw) throw new StructuredOutputParseError('AI 结构化输出返回为空')

  const objectStart = raw.indexOf('{')
  const objectEnd = raw.lastIndexOf('}')
  const arrayStart = raw.indexOf('[')
  const arrayEnd = raw.lastIndexOf(']')

  const candidates: string[] = []
  if (options.arrayKey && arrayStart >= 0 && arrayEnd > arrayStart && (objectStart < 0 || arrayStart < objectStart)) {
    candidates.push(`{"${options.arrayKey}":${raw.slice(arrayStart, arrayEnd + 1)}}`)
  }
  if (objectStart >= 0 && objectEnd > objectStart) {
    candidates.push(raw.slice(objectStart, objectEnd + 1))
  }
  if (options.arrayKey && arrayStart >= 0 && arrayEnd > arrayStart) {
    candidates.push(`{"${options.arrayKey}":${raw.slice(arrayStart, arrayEnd + 1)}}`)
  }

  let lastError = ''
  const recoverArrayKeys = [
    ...(options.arrayKey ? [options.arrayKey] : []),
    ...(options.recoverArrayKeys || []),
  ]
  for (const candidate of candidates) {
    try {
      const recovered = recoverDuplicateArrayKeys(candidate, recoverArrayKeys)
      if (recovered) return recovered
      return parseCandidateJson(candidate)
    } catch (error: any) {
      lastError = error?.message || String(error)
    }
  }

  const suffix = lastError ? `：${lastError}` : ''
  throw new StructuredOutputParseError(`AI 结构化输出没有返回可解析的 JSON${suffix}`)
}

export function normalizeNullishOptionals<T = unknown>(value: T): T {
  if (value === null) return undefined as T
  if (Array.isArray(value)) {
    return value.map(item => normalizeNullishOptionals(item)) as T
  }
  if (typeof value === 'object' && value) {
    const next: Record<string, unknown> = {}
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      const normalized = normalizeNullishOptionals(raw)
      if (normalized !== undefined) next[key] = normalized
    }
    return next as T
  }
  return value
}

export function formatStructuredOutputError(error: unknown) {
  const issues = (error as any)?.issues
  if (Array.isArray(issues) && issues.length) {
    return JSON.stringify(issues.slice(0, 20), null, 2)
  }
  if (error instanceof Error) return error.message
  return String(error || '输出格式异常')
}
