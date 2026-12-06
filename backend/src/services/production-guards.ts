import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'

export function getActiveDrama(dramaId: number) {
  if (!dramaId) return null
  const [drama] = db.select().from(schema.dramas).where(eq(schema.dramas.id, dramaId)).all()
  return drama && !drama.deletedAt ? drama : null
}

export function getActiveEpisode(episodeId: number) {
  if (!episodeId) return null
  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  if (!episode || episode.deletedAt) return null
  return getActiveDrama(episode.dramaId) ? episode : null
}

export function requireActiveDrama(dramaId: number, message = 'Drama not found') {
  const drama = getActiveDrama(dramaId)
  if (!drama) throw new Error(message)
  return drama
}

export function requireActiveEpisode(episodeId: number, message = 'Episode not found') {
  const episode = getActiveEpisode(episodeId)
  if (!episode) throw new Error(message)
  return episode
}

export function requireActiveEpisodeForDrama(
  episodeId: number,
  dramaId: number,
  mismatchMessage = 'Episode does not belong to this drama',
) {
  const episode = requireActiveEpisode(episodeId)
  if (episode.dramaId !== dramaId) throw new Error(mismatchMessage)
  return episode
}
