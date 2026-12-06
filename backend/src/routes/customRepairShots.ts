import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { badRequest, created, now, success } from '../utils/response.js'
import { toSnakeCase } from '../utils/transform.js'
import { requireActiveEpisode } from '../services/production-guards.js'
import {
  requireLockedEpisodeStoryboardVersion,
  resolveEpisodeStoryboardVersion,
} from '../services/storyboard-versions.js'
import { normalizeReferencesForTarget } from '../services/prompt-reference-validation.js'

const app = new Hono()

function normalizeColor(value: unknown) {
  const raw = String(value || '').trim()
  return /^#[0-9a-f]{6}$/i.test(raw) ? raw : ''
}

function normalizeDuration(value: unknown, fallback = 5) {
  const parsed = Math.round(Number(value))
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.max(1, Math.min(parsed, 15))
}

function serialize(row: typeof schema.customRepairShots.$inferSelect) {
  return toSnakeCase(row)
}

function requireRepairShot(id: number) {
  const [row] = db.select().from(schema.customRepairShots)
    .where(eq(schema.customRepairShots.id, id))
    .all()
  if (!row || row.deletedAt) throw new Error('Custom repair shot not found')
  requireActiveEpisode(row.episodeId)
  requireLockedEpisodeStoryboardVersion(row.episodeId, row.storyboardVersionId)
  return row
}

// GET /custom-repair-shots?episode_id=...&storyboard_version_id=...
app.get('/', async (c) => {
  try {
    const episodeId = Number(c.req.query('episode_id') || 0)
    if (!episodeId) return badRequest(c, 'episode_id is required')
    requireActiveEpisode(episodeId)
    const version = resolveEpisodeStoryboardVersion(
      episodeId,
      c.req.query('storyboard_version_id') ? Number(c.req.query('storyboard_version_id')) : null,
    )
    if (!version) return success(c, [])
    const rows = db.select().from(schema.customRepairShots)
      .where(and(
        eq(schema.customRepairShots.episodeId, episodeId),
        eq(schema.customRepairShots.storyboardVersionId, version.id),
        isNull(schema.customRepairShots.deletedAt),
      ))
      .orderBy(schema.customRepairShots.id)
      .all()
    return success(c, rows.map(serialize))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// POST /custom-repair-shots
app.post('/', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}))
    const episodeId = Number(body.episode_id || body.episodeId || 0)
    if (!episodeId) return badRequest(c, 'episode_id is required')
    requireActiveEpisode(episodeId)
    const version = requireLockedEpisodeStoryboardVersion(
      episodeId,
      body.storyboard_version_id ?? body.storyboardVersionId,
    )
    const ts = now()
    const title = String(body.title || '自定义镜头').trim() || '自定义镜头'
    const rawVideoPrompt = String(body.video_prompt ?? body.videoPrompt ?? body.description ?? '').trim()
    const res = db.insert(schema.customRepairShots).values({
      episodeId,
      storyboardVersionId: version.id,
      title,
      description: String(body.description || '').trim(),
      duration: normalizeDuration(body.duration, 5),
      videoPrompt: rawVideoPrompt,
      titleColor: normalizeColor(body.title_color ?? body.titleColor) || '#2563eb',
      referenceMode: String(body.reference_mode || body.referenceMode || 'first_last') === 'all_in_one' ? 'all_in_one' : 'first_last',
      status: 'pending',
      createdAt: ts,
      updatedAt: ts,
    }).run()
    const id = Number(res.lastInsertRowid)
    if (rawVideoPrompt) {
      db.update(schema.customRepairShots)
        .set({
          videoPrompt: normalizeReferencesForTarget(rawVideoPrompt, { type: 'custom_shot_repair', customRepairShotId: id }),
          updatedAt: ts,
        })
        .where(eq(schema.customRepairShots.id, id))
        .run()
    }
    const [row] = db.select().from(schema.customRepairShots)
      .where(eq(schema.customRepairShots.id, id))
      .all()
    return created(c, serialize(row))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// PATCH /custom-repair-shots/:id
app.patch('/:id', async (c) => {
  try {
	    const id = Number(c.req.param('id'))
	    const body = await c.req.json().catch(() => ({}))
	    const current = requireRepairShot(id)
	    const updates: Record<string, any> = { updatedAt: now() }
    if (body.title !== undefined) updates.title = String(body.title || '').trim() || '自定义镜头'
    if (body.description !== undefined) updates.description = String(body.description || '').trim()
    if (body.duration !== undefined) updates.duration = normalizeDuration(body.duration, current.duration || 5)
    if (body.video_prompt !== undefined || body.videoPrompt !== undefined) {
      updates.videoPrompt = normalizeReferencesForTarget(
        String(body.video_prompt ?? body.videoPrompt ?? ''),
        { type: 'custom_shot_repair', customRepairShotId: id },
      )
    }
    if (body.title_color !== undefined || body.titleColor !== undefined) updates.titleColor = normalizeColor(body.title_color ?? body.titleColor)
    if (body.reference_mode !== undefined || body.referenceMode !== undefined) {
      updates.referenceMode = String(body.reference_mode || body.referenceMode) === 'first_last' ? 'first_last' : 'all_in_one'
    }
	    if (body.first_frame_url !== undefined || body.firstFrameUrl !== undefined) updates.firstFrameUrl = String(body.first_frame_url ?? body.firstFrameUrl ?? '')
	    if (body.last_frame_url !== undefined || body.lastFrameUrl !== undefined) updates.lastFrameUrl = String(body.last_frame_url ?? body.lastFrameUrl ?? '')
	    const preserveVideoPromptOutputs = body.preserve_video_outputs === true || body.preserveVideoOutputs === true
	    const videoPromptChanged = (body.video_prompt !== undefined || body.videoPrompt !== undefined) && !preserveVideoPromptOutputs
	    const referenceChanged = body.reference_mode !== undefined || body.referenceMode !== undefined
	      || body.first_frame_url !== undefined || body.firstFrameUrl !== undefined
	      || body.last_frame_url !== undefined || body.lastFrameUrl !== undefined
	    const durationChanged = body.duration !== undefined
	    const descriptionFeedsPrompt = !String(current.videoPrompt || '').trim()
	    const descriptionChanged = descriptionFeedsPrompt && body.description !== undefined
	    if (videoPromptChanged || referenceChanged || descriptionChanged || durationChanged) {
	      updates.videoUrl = null
	      updates.selectedVideoGenId = null
	      updates.status = 'pending'
	    }
	    db.update(schema.customRepairShots).set(updates).where(eq(schema.customRepairShots.id, id)).run()
    const [row] = db.select().from(schema.customRepairShots).where(eq(schema.customRepairShots.id, id)).all()
    return success(c, serialize(row))
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

// DELETE /custom-repair-shots/:id
app.delete('/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    requireRepairShot(id)
    const ts = now()
    db.update(schema.customRepairShots)
      .set({ deletedAt: ts, updatedAt: ts })
      .where(eq(schema.customRepairShots.id, id))
      .run()
    return success(c)
  } catch (err: any) {
    return badRequest(c, err.message)
  }
})

export default app
