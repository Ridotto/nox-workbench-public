import { recordBugReportApiEvent } from './useBugReportDiagnostics'

const BASE = '/api/v1'

function redactLogString(value: string) {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, 'Bearer ***')
    .replace(/\b(?:sk|rk|ak|pk|token|key)[-_][A-Za-z0-9._~+/=-]{12,}\b/gi, '***')
}

function sanitizeApiLogValue(value: any): any {
  if (value == null) return value
  if (typeof value === 'string') return redactLogString(value.length > 240 ? `${value.slice(0, 120)}...<trimmed>...${value.slice(-80)}` : value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map(item => sanitizeApiLogValue(item))
  if (typeof value === 'object') {
    const out: Record<string, any> = {}
    for (const [key, raw] of Object.entries(value)) {
      const lower = key.toLowerCase()
      if (lower.includes('api_key') || lower.includes('apikey') || lower.includes('token') || lower.includes('authorization') || lower.includes('secret') || lower.includes('password')) {
        out[key] = '***'
      } else {
        out[key] = sanitizeApiLogValue(raw)
      }
    }
    return out
  }
  return String(value)
}

async function parseApiJson(resp: Response, method: string, path: string) {
  const text = await resp.text()
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    const preview = text
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180)
    throw new Error(`接口返回非 JSON：${method} ${path} ${resp.status}${preview ? `，响应：${preview}` : ''}`)
  }
}

async function req<T = any>(method: string, path: string, body?: any): Promise<T> {
  const opts: RequestInit = { method, headers: { 'Content-Type': 'application/json' } }
  if (body) opts.body = JSON.stringify(body)

  const start = performance.now()
  const diagnosticBody = body ? sanitizeApiLogValue(body) : undefined
  console.log(`%c[API] %c${method} %c${path}`, 'color:#888', 'color:#4fc3f7;font-weight:bold', 'color:#ccc', diagnosticBody || '')

  try {
    const resp = await fetch(`${BASE}${path}`, opts)
    const json = await parseApiJson(resp, method, path)
    const ms = Math.round(performance.now() - start)

    if (!resp.ok || (json.code && json.code >= 400)) {
      console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', json.message || '')
      recordBugReportApiEvent({ method, path, status: resp.status, ok: false, duration_ms: ms, body: diagnosticBody, message: json.message || `${resp.status}` })
      const apiError: any = new Error(json.message || `${resp.status}`)
      apiError.__bugReportRecorded = true
      throw apiError
    }

    console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#66bb6a', 'color:#66bb6a;font-weight:bold', 'color:#888')
    recordBugReportApiEvent({ method, path, status: resp.status, ok: true, duration_ms: ms, body: diagnosticBody })
    return json.data ?? json
  } catch (err: any) {
    if (!err.message?.match(/^\d{3}$/)) {
      const ms = Math.round(performance.now() - start)
      console.log(`%c[API] %c${method} ${path} %cERROR %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', err.message)
      if (!err.__bugReportRecorded) {
        recordBugReportApiEvent({ method, path, ok: false, duration_ms: ms, body: diagnosticBody, message: err.message })
      }
    }
    throw err
  }
}

async function reqForm<T = any>(method: string, path: string, body: FormData): Promise<T> {
  const opts: RequestInit = { method, body }
  const start = performance.now()
  console.log(`%c[API] %c${method} %c${path}`, 'color:#888', 'color:#4fc3f7;font-weight:bold', 'color:#ccc', '[form-data]')

  try {
    const resp = await fetch(`${BASE}${path}`, opts)
    const json = await parseApiJson(resp, method, path)
    const ms = Math.round(performance.now() - start)

    if (!resp.ok || (json.code && json.code >= 400)) {
      console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', json.message || '')
      recordBugReportApiEvent({ method, path, status: resp.status, ok: false, duration_ms: ms, body: '[form-data]', message: json.message || `${resp.status}` })
      const apiError: any = new Error(json.message || `${resp.status}`)
      apiError.__bugReportRecorded = true
      throw apiError
    }

    console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#66bb6a', 'color:#66bb6a;font-weight:bold', 'color:#888')
    recordBugReportApiEvent({ method, path, status: resp.status, ok: true, duration_ms: ms, body: '[form-data]' })
    return json.data ?? json
  } catch (err: any) {
    if (!err.message?.match(/^\d{3}$/)) {
      const ms = Math.round(performance.now() - start)
      console.log(`%c[API] %c${method} ${path} %cERROR %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', err.message)
      if (!err.__bugReportRecorded) {
        recordBugReportApiEvent({ method, path, ok: false, duration_ms: ms, body: '[form-data]', message: err.message })
      }
    }
    throw err
  }
}

async function reqDownload(path: string): Promise<{ blob: Blob; filename: string; fileCount?: number; totalBytes?: number }> {
  const method = 'GET'
  const start = performance.now()
  console.log(`%c[API] %c${method} %c${path}`, 'color:#888', 'color:#4fc3f7;font-weight:bold', 'color:#ccc')

  try {
    const resp = await fetch(`${BASE}${path}`)
    const ms = Math.round(performance.now() - start)
    if (!resp.ok) {
      const contentType = resp.headers.get('Content-Type') || ''
      let message = `${resp.status}`
      if (contentType.includes('application/json')) {
        const json = await resp.json().catch(() => null)
        message = json?.message || message
      } else {
        const text = await resp.text().catch(() => '')
        message = text.trim().slice(0, 180) || message
      }
      console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', message)
      recordBugReportApiEvent({ method, path, status: resp.status, ok: false, duration_ms: ms, message })
      const apiError: any = new Error(message)
      apiError.__bugReportRecorded = true
      throw apiError
    }

    const disposition = resp.headers.get('Content-Disposition') || ''
    const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
    const quotedName = disposition.match(/filename="([^"]+)"/i)?.[1]
    const filename = encodedName
      ? decodeURIComponent(encodedName)
      : (quotedName || 'nox_assets.zip')
    const blob = await resp.blob()
    console.log(`%c[API] %c${method} ${path} %c${resp.status} %c${ms}ms`, 'color:#888', 'color:#66bb6a', 'color:#66bb6a;font-weight:bold', 'color:#888')
    recordBugReportApiEvent({ method, path, status: resp.status, ok: true, duration_ms: ms, response_bytes: blob.size })
    return {
      blob,
      filename,
      fileCount: Number(resp.headers.get('X-Huobao-Export-File-Count') || 0) || undefined,
      totalBytes: Number(resp.headers.get('X-Huobao-Export-Total-Bytes') || 0) || undefined,
    }
  } catch (err: any) {
    if (!err.message?.match(/^\d{3}$/)) {
      const ms = Math.round(performance.now() - start)
      console.log(`%c[API] %c${method} ${path} %cERROR %c${ms}ms`, 'color:#888', 'color:#ef5350', 'color:#ef5350;font-weight:bold', 'color:#888', err.message)
      if (!err.__bugReportRecorded) {
        recordBugReportApiEvent({ method, path, ok: false, duration_ms: ms, message: err.message })
      }
    }
    throw err
  }
}

export const api = {
  get: <T = any>(p: string) => req<T>('GET', p),
  post: <T = any>(p: string, b?: any) => req<T>('POST', p, b),
  postForm: <T = any>(p: string, b: FormData) => reqForm<T>('POST', p, b),
  download: (p: string) => reqDownload(p),
  put: <T = any>(p: string, b?: any) => req<T>('PUT', p, b),
  patch: <T = any>(p: string, b?: any) => req<T>('PATCH', p, b),
  del: <T = any>(p: string) => req<T>('DELETE', p),
}

export const bugReportAPI = {
  create: (data: any) => api.post('/bug-reports', data),
}

export const dramaAPI = {
  list: () => api.get<{ items: any[] }>('/dramas'),
  get: (id: number, params: { governance?: 'none' | 'summary' | 'full' } = {}) => {
    const query = new URLSearchParams()
    if (params.governance) query.set('governance', params.governance)
    const suffix = query.size ? `?${query.toString()}` : ''
    return api.get(`/dramas/${id}${suffix}`)
  },
  workbenchContext: (id: number, params: { episode_number?: number; episode_id?: number; sv?: number | string | null }) => {
    const query = new URLSearchParams()
    if (params.episode_number) query.set('episode_number', String(params.episode_number))
    if (params.episode_id) query.set('episode_id', String(params.episode_id))
    if (params.sv) query.set('sv', String(params.sv))
    return api.get(`/dramas/${id}/workbench-context?${query.toString()}`)
  },
  create: (data: any) => api.post('/dramas', data),
  importScriptFile: (id: number, formData: FormData) => api.postForm(`/dramas/${id}/import-script-file`, formData),
  splitPreview: (id: number, data: any) => api.post(`/dramas/${id}/split-preview`, data),
  applySplit: (id: number, data: any) => api.post(`/dramas/${id}/apply-split`, data),
  update: (id: number, data: any) => api.put(`/dramas/${id}`, data),
  del: (id: number) => api.del(`/dramas/${id}`),
  runPipeline: (id: number) => api.post(`/dramas/${id}/run-pipeline`, {}),
  stopPipeline: (id: number) => api.post(`/dramas/${id}/stop-pipeline`, {}),
}

export const episodeAPI = {
  create: (data: any) => api.post('/episodes', data),
  update: (id: number, data: any) => api.put(`/episodes/${id}`, data),
  del: (id: number) => api.del(`/episodes/${id}`),
  characters: (id: number) => api.get(`/episodes/${id}/characters`),
  scenes: (id: number) => api.get(`/episodes/${id}/scenes`),
  props: (id: number) => api.get(`/props/episodes/${id}`),
  storyboards: (id: number, storyboardVersionId?: number | null) => api.get(`/episodes/${id}/storyboards${storyboardVersionId ? `?storyboard_version_id=${storyboardVersionId}` : ''}`),
  storyboardVersions: (id: number) => api.get(`/episodes/${id}/storyboard-versions`),
  lockStoryboardVersion: (id: number, storyboardVersionId: number) => api.post(`/episodes/${id}/storyboard-versions/${storyboardVersionId}/lock`, {}),
  duplicateStoryboardVersion: (id: number, storyboardVersionId: number) => api.post(`/episodes/${id}/storyboard-versions/${storyboardVersionId}/duplicate`, {}),
  rebreakStoryboards: (id: number, data: any) => api.post(`/episodes/${id}/storyboard-versions/rebreak`, data),
  pipelineStatus: (id: number, storyboardVersionId?: number | null) => api.get(`/episodes/${id}/pipeline-status${storyboardVersionId ? `?storyboard_version_id=${storyboardVersionId}` : ''}`),
  stageRuns: (id: number, storyboardVersionId?: number | null) => api.get(`/episodes/${id}/stage-runs${storyboardVersionId ? `?storyboard_version_id=${storyboardVersionId}` : ''}`),
  retryPipeline: (id: number) => api.post(`/episodes/${id}/retry-pipeline`, {}),
  pause: (id: number) => api.post(`/episodes/${id}/pause`, {}),
  resume: (id: number) => api.post(`/episodes/${id}/resume`, {}),
  rollbackStage: (id: number, stageType: string) => api.post(`/episodes/${id}/rollback-stage`, { stage_type: stageType }),
  forceReleaseQueue: (id: number, reason = '') => api.post(`/episodes/${id}/force-release-queue`, { reason }),
}

export const storyboardAPI = {
  create: (data: any) => api.post('/storyboards', data),
  reorder: (storyboardIds: number[]) => api.post('/storyboards/reorder', { storyboard_ids: storyboardIds }),
  update: (id: number, data: any) => api.put(`/storyboards/${id}`, data),
  generateTTS: (id: number) => api.post(`/storyboards/${id}/generate-tts`),
  del: (id: number) => api.del(`/storyboards/${id}`),
  props: (id: number) => api.get(`/props/storyboards/${id}`),
  updateProps: (id: number, propIds: number[]) => api.patch(`/props/storyboards/${id}`, { prop_ids: propIds }),
}

export const segmentAPI = {
  list: (episodeId: number, storyboardVersionId?: number | null) => {
    const query = new URLSearchParams()
    query.set('episode_id', String(episodeId))
    if (storyboardVersionId) query.set('storyboard_version_id', String(storyboardVersionId))
    return api.get(`/segments?${query.toString()}`)
  },
  preview: (episodeId: number, storyboardVersionId?: number | null) => {
    const query = new URLSearchParams()
    query.set('episode_id', String(episodeId))
    if (storyboardVersionId) query.set('storyboard_version_id', String(storyboardVersionId))
    return api.get(`/segments/preview?${query.toString()}`)
  },
  arrangementStatus: (episodeId: number, storyboardVersionId?: number | null) => {
    const query = new URLSearchParams()
    query.set('episode_id', String(episodeId))
    if (storyboardVersionId) query.set('storyboard_version_id', String(storyboardVersionId))
    return api.get(`/segments/arrangement-status?${query.toString()}`)
  },
  autoArrange: (data: { episode_id: number; storyboard_version_id?: number | null; force?: boolean }) => api.post('/segments/auto-arrange', data),
  update: (id: number, data: any) => api.patch(`/segments/${id}`, data),
  ensureStoryContext: (id: number, data: { force?: boolean; text_config_id?: number | null; textConfigId?: number | null } = {}) => api.post(`/segments/${id}/story-context`, data),
  split: (id: number, data: { storyboard_id?: number; storyboardId?: number; position?: number }) => api.post(`/segments/${id}/split`, data),
  merge: (id: number, direction: 'previous' | 'next') => api.post(`/segments/${id}/merge`, { direction }),
  rearrange: (data: { episode_id: number; storyboard_version_id?: number | null; groups: Array<{ storyboard_ids: number[] }> }) => api.post('/segments/rearrange', data),
}

export const characterAPI = {
  list: (dramaId?: number) => api.get(`/characters${dramaId ? `?drama_id=${dramaId}` : ''}`),
  create: (data: any) => api.post('/characters', data),
  update: (id: number, data: any) => api.put(`/characters/${id}`, data),
  del: (id: number) => api.del(`/characters/${id}`),
  unlinkFromEpisode: (id: number, episodeId: number) => api.del(`/characters/${id}/episodes/${episodeId}`),
  voiceSample: (id: number, episodeId: number) => api.post(`/characters/${id}/generate-voice-sample`, { episode_id: episodeId }),
  generateImage: (id: number, episodeId: number, prompt?: string, size?: string, configId?: number | null, quality?: string) => api.post(`/characters/${id}/generate-image`, { episode_id: episodeId, target_type: 'character', prompt, size, quality, config_id: configId }),
  batchImages: (ids: number[], episodeId: number, size?: string, configId?: number | null, quality?: string) => api.post('/characters/batch-generate-images', { character_ids: ids, episode_id: episodeId, target_type: 'character', size, quality, config_id: configId }),
}

export const sceneAPI = {
  list: (dramaId?: number) => api.get(`/scenes${dramaId ? `?drama_id=${dramaId}` : ''}`),
  create: (data: any) => api.post('/scenes', data),
  update: (id: number, data: any) => api.put(`/scenes/${id}`, data),
  del: (id: number) => api.del(`/scenes/${id}`),
  unlinkFromEpisode: (id: number, episodeId: number) => api.del(`/scenes/${id}/episodes/${episodeId}`),
  generateImage: (id: number, episodeId: number, prompt?: string, size?: string, configId?: number | null, quality?: string) => api.post(`/scenes/${id}/generate-image`, { episode_id: episodeId, target_type: 'scene', prompt, size, quality, config_id: configId }),
  batchImages: (ids: number[], episodeId: number, size?: string, configId?: number | null, quality?: string) => api.post('/scenes/batch-generate-images', { scene_ids: ids, episode_id: episodeId, target_type: 'scene', size, quality, config_id: configId }),
}

export const propAPI = {
  list: (dramaId?: number) => api.get(`/props${dramaId ? `?drama_id=${dramaId}` : ''}`),
  create: (data: any) => api.post('/props', data),
  update: (id: number, data: any) => api.put(`/props/${id}`, data),
  del: (id: number) => api.del(`/props/${id}`),
  unlinkFromEpisode: (id: number, episodeId: number) => api.del(`/props/${id}/episodes/${episodeId}`),
  generateImage: (id: number, episodeId: number, prompt?: string, size?: string, configId?: number | null, quality?: string) => api.post(`/props/${id}/generate-image`, { episode_id: episodeId, target_type: 'prop', prompt, size, quality, config_id: configId }),
  batchImages: (ids: number[], episodeId: number, size?: string, configId?: number | null, quality?: string) => api.post('/props/batch-generate-images', { prop_ids: ids, episode_id: episodeId, target_type: 'prop', size, quality, config_id: configId }),
  updateEpisodeProps: (episodeId: number, propIds: number[]) => api.patch(`/props/episodes/${episodeId}`, { prop_ids: propIds }),
}

export const uploadAPI = {
  image: (formData: FormData) => api.postForm('/upload/image', formData),
}

export const assetGovernanceAPI = {
  scopeCandidates: (params: { drama_id: number; min_episode_count?: number }) => {
    const query = new URLSearchParams()
    query.set('drama_id', String(params.drama_id))
    if (params.min_episode_count) query.set('min_episode_count', String(params.min_episode_count))
    return api.get(`/asset-governance/scope-candidates?${query.toString()}`)
  },
  mergeScopeCandidate: (params: { drama_id: number; kind: string; target_legacy_id: number; source_legacy_ids: number[]; promote_to_global?: boolean; confirm_same_visual_asset: boolean }) =>
    api.post('/asset-governance/scope-candidates/merge', params),
  resolvePendingConflict: (episodeId: number, params: {
    drama_id: number
    kind: 'character' | 'scene' | 'prop'
    legacy_id: number
    candidate_name: string
    action: 'keep_existing' | 'split_new'
    split_name?: string
  }) => api.post(`/asset-governance/episodes/${episodeId}/pending-conflicts/resolve`, params),
}

export const customReferenceAPI = {
  list: (params?: { drama_id?: number; episode_id?: number }) => {
    const query = new URLSearchParams()
    if (params?.drama_id) query.set('drama_id', String(params.drama_id))
    if (params?.episode_id) query.set('episode_id', String(params.episode_id))
    return api.get(`/custom-references${query.size ? `?${query.toString()}` : ''}`)
  },
  create: (data: any) => api.post('/custom-references', data),
  update: (id: number, data: any) => api.patch(`/custom-references/${id}`, data),
  delete: (id: number) => api.del(`/custom-references/${id}`),
  generateImage: (id: number, data: any) => api.post(`/custom-references/${id}/generate-image`, data),
  applyGeneration: (id: number, imageGenerationId: number, data: any = {}) => api.post(`/custom-references/${id}/apply-generation`, { ...data, image_generation_id: imageGenerationId }),
  saveAsProductionAsset: (id: number, data: { target_kind: 'character' | 'scene' | 'prop'; name?: string; episode_id?: number; is_global?: boolean }) =>
    api.post(`/custom-references/${id}/save-as-production-asset`, data),
}

export const promptReferenceAPI = {
  list: (params?: { drama_id?: number; episode_id?: number; storyboard_id?: number; segment_id?: number; custom_repair_shot_id?: number }) => {
    const query = new URLSearchParams()
    if (params?.drama_id) query.set('drama_id', String(params.drama_id))
    if (params?.episode_id) query.set('episode_id', String(params.episode_id))
    if (params?.storyboard_id) query.set('storyboard_id', String(params.storyboard_id))
    if (params?.segment_id) query.set('segment_id', String(params.segment_id))
    if (params?.custom_repair_shot_id) query.set('custom_repair_shot_id', String(params.custom_repair_shot_id))
    return api.get(`/prompt-references${query.size ? `?${query.toString()}` : ''}`)
  },
  create: (data: any) => api.post('/prompt-references', data),
  validate: (data: any) => api.post('/prompt-references/validate', data),
  update: (id: number, data: any) => api.patch(`/prompt-references/${id}`, data),
  delete: (id: number) => api.del(`/prompt-references/${id}`),
  generateImage: (id: number, data: any) => api.post(`/prompt-references/${id}/generate-image`, data),
  applyGeneration: (id: number, imageGenerationId: number, data: any = {}) => api.post(`/prompt-references/${id}/apply-generation`, { ...data, image_generation_id: imageGenerationId }),
  saveAsProductionAsset: (id: number, data: { target_kind: 'character' | 'scene' | 'prop'; name?: string; episode_id?: number; is_global?: boolean }) =>
    api.post(`/prompt-references/${id}/save-as-production-asset`, data),
}

export const imageAPI = {
  generate: (d: any) => api.post('/images', d),
  get: (id: number) => api.get(`/images/${id}`),
  select: (id: number) => api.post(`/images/${id}/select`, {}),
  cancel: (id: number) => api.post(`/images/${id}/cancel`, {}),
  update: (id: number, data: any) => api.patch(`/images/${id}`, data),
  list: (params?: { drama_id?: number; storyboard_id?: number; segment_id?: number; target_type?: string }) => {
    const query = new URLSearchParams()
    if (params?.drama_id) query.set('drama_id', String(params.drama_id))
    if (params?.storyboard_id) query.set('storyboard_id', String(params.storyboard_id))
    if (params?.segment_id) query.set('segment_id', String(params.segment_id))
    if (params?.target_type) query.set('target_type', params.target_type)
    return api.get(`/images${query.size ? `?${query.toString()}` : ''}`)
  },
}
export const gridAPI = {
  prompt: (d: any) => api.post('/grid/prompt', d),
  generate: (d: any) => api.post('/grid/generate', d),
  editCell: (d: any) => api.post('/grid/edit-cell', d),
  cellHistory: (params: { image_generation_id: number; rows: number; cols: number; cell_index: number }) => {
    const query = new URLSearchParams()
    query.set('image_generation_id', String(params.image_generation_id))
    query.set('rows', String(params.rows))
    query.set('cols', String(params.cols))
    query.set('cell_index', String(params.cell_index))
    return api.get(`/grid/cell-history?${query.toString()}`)
  },
  applyCell: (d: any) => api.post('/grid/apply-cell', d),
  cellStatus: (id: number) => api.get(`/grid/cell-status/${id}`),
  status: (id: number) => api.get(`/grid/status/${id}`),
  split: (d: any) => api.post('/grid/split', d),
}
export const videoAPI = {
  generate: (d: any) => api.post('/videos', d),
  get: (id: number) => api.get(`/videos/${id}`),
  select: (id: number) => api.post(`/videos/${id}/select`, {}),
  list: (params?: { drama_id?: number; storyboard_id?: number; storyboard_version_id?: number | null; segment_id?: number; custom_repair_shot_id?: number; target_type?: string }) => {
    const query = new URLSearchParams()
    if (params?.drama_id) query.set('drama_id', String(params.drama_id))
    if (params?.storyboard_id) query.set('storyboard_id', String(params.storyboard_id))
    if (params?.storyboard_version_id) query.set('storyboard_version_id', String(params.storyboard_version_id))
    if (params?.segment_id) query.set('segment_id', String(params.segment_id))
    if (params?.custom_repair_shot_id) query.set('custom_repair_shot_id', String(params.custom_repair_shot_id))
    if (params?.target_type) query.set('target_type', params.target_type)
    return api.get(`/videos${query.size ? `?${query.toString()}` : ''}`)
  },
}
function compactQuery(params: Record<string, any>) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
  }
  return query.toString()
}

export const videoPromptCompileAPI = {
  compile: (data: any) => api.post('/prompts/video/compile', data),
  latest: (params: Record<string, any>) => {
    const query = compactQuery(params)
    return api.get(`/prompts/video/compile/latest${query ? `?${query}` : ''}`)
  },
  cancel: (params: Record<string, any>) => {
    const query = compactQuery(params)
    return api.del(`/prompts/video/compile${query ? `?${query}` : ''}`)
  },
}
export const customRepairShotAPI = {
  list: (episodeId: number, storyboardVersionId?: number | null) => {
    const query = new URLSearchParams()
    query.set('episode_id', String(episodeId))
    if (storyboardVersionId) query.set('storyboard_version_id', String(storyboardVersionId))
    return api.get(`/custom-repair-shots?${query.toString()}`)
  },
  create: (d: any) => api.post('/custom-repair-shots', d),
  update: (id: number, d: any) => api.patch(`/custom-repair-shots/${id}`, d),
  del: (id: number) => api.del(`/custom-repair-shots/${id}`),
}
export const composeAPI = {
  shot: (id: number) => api.post(`/compose/storyboards/${id}/compose`),
  history: (id: number) => api.get(`/compose/storyboards/${id}/compose-history`),
  selectHistory: (storyboardId: number, composeId: number) => api.post(`/compose/storyboards/${storyboardId}/compose-history/${composeId}/select`, {}),
  all: (epId: number, storyboardVersionId?: number | null) => api.post(`/compose/episodes/${epId}/compose-all`, storyboardVersionId ? { storyboard_version_id: storyboardVersionId } : {}),
  status: (epId: number, storyboardVersionId?: number | null) => api.get(`/compose/episodes/${epId}/compose-status${storyboardVersionId ? `?storyboard_version_id=${storyboardVersionId}` : ''}`),
}
export const mergeAPI = {
  merge: (epId: number, storyboardVersionId?: number | null) => api.post(`/merge/episodes/${epId}/merge`, storyboardVersionId ? { storyboard_version_id: storyboardVersionId } : {}),
  status: (epId: number, storyboardVersionId?: number | null) => api.get(`/merge/episodes/${epId}/merge${storyboardVersionId ? `?storyboard_version_id=${storyboardVersionId}` : ''}`),
  history: (epId: number, storyboardVersionId?: number | null) => api.get(`/merge/episodes/${epId}/merge-history${storyboardVersionId ? `?storyboard_version_id=${storyboardVersionId}` : ''}`),
  selectHistory: (epId: number, mergeId: number, storyboardVersionId?: number | null) => api.post(`/merge/episodes/${epId}/merge-history/${mergeId}/select`, storyboardVersionId ? { storyboard_version_id: storyboardVersionId } : {}),
}
export const exportAPI = {
  stageAssets: (episodeId: number, stage: string, storyboardVersionId?: number | null) => {
    const query = new URLSearchParams()
    if (storyboardVersionId) query.set('storyboard_version_id', String(storyboardVersionId))
    return api.download(`/exports/episodes/${episodeId}/${stage}${query.size ? `?${query.toString()}` : ''}`)
  },
}
export const aiConfigAPI = {
  list: (t?: string) => api.get(`/ai-configs${t ? `?service_type=${t}` : ''}`),
  deleted: (t?: string) => api.get(`/ai-configs/deleted${t ? `?service_type=${t}` : ''}`),
  create: (d: any) => api.post('/ai-configs', d),
  update: (id: number, d: any) => api.put(`/ai-configs/${id}`, d),
  apply: (id: number) => api.post(`/ai-configs/${id}/apply`, {}),
  del: (id: number) => api.del(`/ai-configs/${id}`),
  restore: (id: number) => api.post(`/ai-configs/${id}/restore`, {}),
  test: (d: any) => api.post('/ai-configs/test', d),
  fetchModels: (d: any) => api.post('/ai-configs/fetch-models', d),
}

export const aiProvidersAPI = {
  list: (t?: string) => api.get(`/ai-providers${t ? `?service_type=${t}` : ''}`),
  protocols: () => api.get('/ai-providers/protocols'),
  create: (d: any) => api.post('/ai-providers', d),
  update: (id: number, d: any) => api.put(`/ai-providers/${id}`, d),
  del: (id: number) => api.del(`/ai-providers/${id}`),
}

export const agentConfigAPI = {
  list: () => api.get('/agent-configs'),
  get: (id: number) => api.get(`/agent-configs/${id}`),
  create: (d: any) => api.post('/agent-configs', d),
  update: (id: number, d: any) => api.put(`/agent-configs/${id}`, d),
  del: (id: number) => api.del(`/agent-configs/${id}`),
}

export const skillsAPI = {
  list: () => api.get('/skills'),
  get: (id: string) => api.get(`/skills/${id}`),
  create: (data: { id: string; name: string; description?: string }) => api.post('/skills', data),
  update: (id: string, content: string) => api.put(`/skills/${id}`, { content }),
  updateEnabled: (id: string, enabled: boolean) => api.patch(`/skills/${id}`, { enabled }),
  del: (id: string) => api.del(`/skills/${id}`),
}

export const voicesAPI = {
  list: (provider?: string) => api.get(`/ai-voices${provider ? `?provider=${provider}` : ''}`),
  sync: () => api.post('/ai-voices/sync', {}),
}

export const promptTemplatesAPI = {
  list: (dramaId?: number) => api.get(`/prompt-templates${dramaId ? `?drama_id=${dramaId}` : ''}`),
  update: (templateType: string, data: any) => api.put(`/prompt-templates/${templateType}`, data),
}
