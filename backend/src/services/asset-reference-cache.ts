type ReferenceCacheScope = {
  dramaId?: number | null
  episodeId?: number | null
  episodeIds?: Array<number | null | undefined>
  episodeContextId?: number | null
  episodeContextIds?: Array<number | null | undefined>
  storyboardId?: number | null
  storyboardIds?: Array<number | null | undefined>
}

let globalRevision = 0
const dramaRevisions = new Map<number, number>()
const dramaScopedRevisions = new Map<number, number>()
const episodeRevisions = new Map<number, number>()
const episodeContextRevisions = new Map<number, number>()
const storyboardRevisions = new Map<number, number>()

function positiveId(value: number | null | undefined) {
  const id = Number(value || 0)
  return Number.isFinite(id) && id > 0 ? id : 0
}

function bump(map: Map<number, number>, id: number) {
  if (!id) return
  map.set(id, (map.get(id) || 0) + 1)
}

export function invalidateReferenceResolutionCache(scope?: ReferenceCacheScope) {
  if (!scope) {
    globalRevision += 1
    return
  }

  const dramaId = positiveId(scope.dramaId)
  const episodeIds = [
    positiveId(scope.episodeId),
    ...(scope.episodeIds || []).map(positiveId),
  ].filter(Boolean)
  const episodeContextIds = [
    positiveId(scope.episodeContextId),
    ...(scope.episodeContextIds || []).map(positiveId),
  ].filter(Boolean)
  const storyboardIds = [
    positiveId(scope.storyboardId),
    ...(scope.storyboardIds || []).map(positiveId),
  ].filter(Boolean)

  if (!dramaId && !episodeIds.length && !episodeContextIds.length && !storyboardIds.length) {
    globalRevision += 1
    return
  }

  if (dramaId) {
    bump(dramaRevisions, dramaId)
  }
  if (dramaId && !episodeIds.length && !episodeContextIds.length && !storyboardIds.length) bump(dramaScopedRevisions, dramaId)
  for (const episodeId of episodeIds) bump(episodeRevisions, episodeId)
  for (const episodeId of episodeContextIds) bump(episodeContextRevisions, episodeId)
  for (const storyboardId of storyboardIds) bump(storyboardRevisions, storyboardId)
}

export function referenceResolutionRevision(scope: {
  dramaId?: number | null
  episodeId?: number | null
  storyboardId?: number | null
  scopedOnly?: boolean
}) {
  const dramaId = positiveId(scope.dramaId)
  const episodeId = positiveId(scope.episodeId)
  const storyboardId = positiveId(scope.storyboardId)
  const dramaRevision = scope.scopedOnly
    ? dramaScopedRevisions.get(dramaId) || 0
    : dramaRevisions.get(dramaId) || 0
  return [
    globalRevision,
    dramaId ? dramaRevision : 0,
    episodeId ? episodeRevisions.get(episodeId) || 0 : 0,
    storyboardId ? storyboardRevisions.get(storyboardId) || 0 : 0,
  ].join(':')
}

export function referenceDramaListRevision(scope: {
  dramaId?: number | null
}) {
  const dramaId = positiveId(scope.dramaId)
  return [
    globalRevision,
    dramaId ? dramaRevisions.get(dramaId) || 0 : 0,
  ].join(':')
}

export function referenceEpisodeContextRevision(scope: {
  dramaId?: number | null
  episodeId?: number | null
}) {
  const dramaId = positiveId(scope.dramaId)
  const episodeId = positiveId(scope.episodeId)
  return [
    globalRevision,
    dramaId ? dramaScopedRevisions.get(dramaId) || 0 : 0,
    episodeId ? episodeRevisions.get(episodeId) || 0 : 0,
    episodeId ? episodeContextRevisions.get(episodeId) || 0 : 0,
  ].join(':')
}

export function __resetReferenceResolutionRevisions_FOR_TESTS() {
  globalRevision = 0
  dramaRevisions.clear()
  dramaScopedRevisions.clear()
  episodeRevisions.clear()
  episodeContextRevisions.clear()
  storyboardRevisions.clear()
}
