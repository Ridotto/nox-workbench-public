function compact(value: unknown, max = 1000) {
  return String(value ?? '').trim().slice(0, max)
}

function normalizeName(value: unknown) {
  return compact(value).toLowerCase().replace(/[\s·・\-_/（）()【】\[\]{}]/g, '')
}

function explicitVariant(value: unknown) {
  const raw = compact(value)
  if (!raw) return null
  const match = raw.match(/^(.+?)[（(]([^（）()]+)[）)]$/)
  if (!match) return null
  const base = compact(match[1])
  const suffix = compact(match[2])
  if (!base || !suffix) return null
  return { base, suffix }
}

export function getSceneStorageLocation(scene: { location?: string | null; time?: string | null }) {
  const location = compact(scene.location, 120)
  const time = compact(scene.time, 120)
  if (location && time) {
    for (const suffix of [`（${time}）`, `(${time})`]) {
      if (location.endsWith(suffix) && location.length > suffix.length) {
        return compact(location.slice(0, -suffix.length), 120)
      }
    }
  }
  const variant = explicitVariant(location)
  if (variant && time && normalizeName(variant.suffix) === normalizeName(time)) {
    return variant.base
  }
  return location
}

export function getSceneReferenceName(scene: { location?: string | null; time?: string | null }) {
  const location = getSceneStorageLocation(scene)
  const time = compact(scene.time, 120)
  if (!location) return ''
  return time ? `${location}（${time}）` : location
}

export function sceneLocationMatches(
  existing: { location?: string | null; time?: string | null },
  incoming: { location?: string | null; time?: string | null },
) {
  return normalizeName(getSceneStorageLocation(existing)) === normalizeName(getSceneStorageLocation(incoming))
}

export function sceneTimeMatches(
  existing: { time?: string | null },
  incoming: { time?: string | null },
) {
  const existingTime = normalizeName(existing.time)
  const incomingTime = normalizeName(incoming.time)
  if (!existingTime && !incomingTime) return true
  if (!existingTime || !incomingTime) return false
  return existingTime === incomingTime
}

export function sceneReferenceMatches(
  existing: { location?: string | null; time?: string | null },
  incoming: { location?: string | null; time?: string | null },
) {
  return sceneLocationMatches(existing, incoming) && sceneTimeMatches(existing, incoming)
}
