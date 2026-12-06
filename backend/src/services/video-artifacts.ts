import { and, eq, isNull, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { now } from '../utils/response.js'
import { getActiveEpisode } from './production-guards.js'

function sameEpisodeDramaMergeConditions(episodeId: number) {
  const conditions = [eq(schema.videoMerges.episodeId, episodeId)]
  const episode = getActiveEpisode(episodeId)
  if (!episode) return [eq(schema.videoMerges.id, -1)]
  conditions.push(or(
    isNull(schema.videoMerges.dramaId),
    eq(schema.videoMerges.dramaId, episode.dramaId),
  )!)
  return conditions
}

export function archiveEpisodeVideoMerges(episodeId: number) {
  return db.update(schema.videoMerges)
    .set({ deletedAt: now() })
    .where(and(...sameEpisodeDramaMergeConditions(episodeId)))
    .run()
}

export function archiveEpisodeStoryboardVersionVideoMerges(episodeId: number, storyboardVersionId: number) {
  return db.update(schema.videoMerges)
    .set({ deletedAt: now() })
    .where(and(
      ...sameEpisodeDramaMergeConditions(episodeId),
      eq(schema.videoMerges.storyboardVersionId, storyboardVersionId),
    ))
    .run()
}
