import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import path from 'path'
import { fileURLToPath } from 'url'

import dramas from './routes/dramas.js'
import episodes from './routes/episodes.js'
import storyboards from './routes/storyboards.js'
import scenes from './routes/scenes.js'
import characters from './routes/characters.js'
import images from './routes/images.js'
import videos from './routes/videos.js'
import upload from './routes/upload.js'
import aiConfigs, { aiProviders } from './routes/aiConfigs.js'
import agentConfigs from './routes/agentConfigs.js'
import agent from './routes/agent.js'
import compose from './routes/compose.js'
import merge from './routes/merge.js'
import grid from './routes/grid.js'
import skills from './routes/skills.js'
import webhooks from './routes/webhooks.js'
import aiVoices from './routes/aiVoices.js'
import props from './routes/props.js'
import assetGovernance from './routes/assetGovernance.js'
import assets from './routes/assets.js'
import customReferences from './routes/customReferences.js'
import promptReferences from './routes/promptReferences.js'
import segments from './routes/segments.js'
import customRepairShots from './routes/customRepairShots.js'
import promptTemplates from './routes/promptTemplates.js'
import exports from './routes/exports.js'
import promptCompile from './routes/promptCompile.js'
import bugReports from './routes/bugReports.js'
import { requestLogger, errorHandler } from './middleware/logger.js'
import { recoverStuckImageGenerations } from './services/image-generation.js'
import { recoverStuckVideoGenerations } from './services/video-generation.js'
import { recoverStuckEpisodePipelineTasks } from './services/episode-pipeline-runner.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '../..')

const app = new Hono()

// Middleware
app.use('*', cors({
  origin: ['http://localhost:3013', 'http://localhost:5679'],
  credentials: true,
}))
app.use('*', requestLogger)
app.onError(errorHandler)

// Health check
app.get('/api/v1/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }))

// API routes
const api = new Hono()
api.route('/dramas', dramas)
api.route('/episodes', episodes)
api.route('/storyboards', storyboards)
api.route('/scenes', scenes)
api.route('/characters', characters)
api.route('/images', images)
api.route('/videos', videos)
api.route('/upload', upload)
api.route('/ai-configs', aiConfigs)
api.route('/ai-providers', aiProviders)
api.route('/agent-configs', agentConfigs)
api.route('/agent', agent)
api.route('/compose', compose)
api.route('/merge', merge)
api.route('/grid', grid)
api.route('/skills', skills)
api.route('/ai-voices', aiVoices)
api.route('/props', props)
api.route('/asset-governance', assetGovernance)
api.route('/assets', assets)
api.route('/custom-references', customReferences)
api.route('/prompt-references', promptReferences)
api.route('/segments', segments)
api.route('/custom-repair-shots', customRepairShots)
api.route('/prompt-templates', promptTemplates)
api.route('/exports', exports)
api.route('/prompts/video', promptCompile)
api.route('/bug-reports', bugReports)

app.route('/api/v1', api)

// Webhook callbacks (Vidu, etc.) - outside /api/v1
app.route('/webhooks', webhooks)

// Serve static files (storage)
const staticRoot = path.join(projectRoot, 'data', 'static')
app.use('/static/*', serveStatic({
  root: staticRoot,
  rewriteRequestPath: (requestPath) => requestPath.replace(/^\/static\//, '/'),
}))

// Serve frontend (production build)
const distPath = path.join(projectRoot, 'frontend', 'dist')
app.use('*', serveStatic({ root: distPath }))
app.get('*', serveStatic({ root: distPath, path: 'index.html' }))

const port = Number(process.env.PORT || 5679)
const hostname = process.env.HOST || '0.0.0.0'
try {
  const recovered = {
    images: recoverStuckImageGenerations().recovered,
    videos: recoverStuckVideoGenerations({ blankTaskOlderThanMs: 0 }).recovered,
    pipeline: recoverStuckEpisodePipelineTasks().recovered,
  }
  if (recovered.images || recovered.videos || recovered.pipeline) {
    console.warn('[startup-recovery] marked stale tasks failed', recovered)
  }
} catch (error: any) {
  console.error('[startup-recovery] failed', error?.message || error)
}
console.log(`🚀 NOX TS server on http://${hostname === '0.0.0.0' ? 'localhost' : hostname}:${port}`)
serve({ fetch: app.fetch, port, hostname })
