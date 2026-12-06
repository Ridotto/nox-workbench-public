import { Hono } from 'hono'
import { badRequest } from '../utils/response.js'
import { buildStageExportZip } from '../services/stage-export.js'

const app = new Hono()

function contentDispositionFilename(filename: string) {
  const fallback = filename.replace(/[^\w.-]/g, '_')
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

// GET /exports/episodes/:episodeId/:stage?storyboard_version_id=8
app.get('/episodes/:episodeId/:stage', async (c) => {
  const episodeId = Number(c.req.param('episodeId') || 0)
  const stage = c.req.param('stage')
  const storyboardVersionId = c.req.query('storyboard_version_id') != null
    ? Number(c.req.query('storyboard_version_id'))
    : null

  try {
    const result = await buildStageExportZip({ episodeId, stage, storyboardVersionId })
    return new Response(Uint8Array.from(result.buffer), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDispositionFilename(result.filename),
        'Content-Length': String(result.buffer.length),
        'X-Huobao-Export-File-Count': String(result.fileCount),
        'X-Huobao-Export-Total-Bytes': String(result.totalBytes),
      },
    })
  } catch (error: any) {
    return badRequest(c, error?.message || '导出失败')
  }
})

export default app
