export type NormalizedGenerationStatus = 'idle' | 'pending' | 'completed' | 'failed' | 'superseded'

const pendingStatuses = new Set([
  'pending',
  'queued',
  'queueing',
  'waiting',
  'running',
  'processing',
  'in_progress',
])

const completedStatuses = new Set([
  'completed',
  'complete',
  'done',
  'success',
  'succeeded',
])

const failedStatuses = new Set([
  'failed',
  'fail',
  'error',
  'errored',
])

const pendingSuffixes = ['_pending', '_queued', '_queueing', '_waiting', '_running', '_processing', '_in_progress']
const completedSuffixes = ['_completed', '_complete', '_done', '_success', '_succeeded']
const failedSuffixes = ['_failed', '_fail', '_error', '_errored']

function normalizeStatusKey(status: unknown) {
  return String(status || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
}

function hasStatusSuffix(status: string, suffixes: string[]) {
  return suffixes.some(suffix => status.endsWith(suffix))
}

export function normalizeGenerationStatus(status: unknown): NormalizedGenerationStatus {
  const key = normalizeStatusKey(status)
  if (!key) return 'idle'
  if (key === 'superseded') return 'superseded'
  if (completedStatuses.has(key) || hasStatusSuffix(key, completedSuffixes)) return 'completed'
  if (failedStatuses.has(key) || hasStatusSuffix(key, failedSuffixes)) return 'failed'
  if (pendingStatuses.has(key) || hasStatusSuffix(key, pendingSuffixes)) return 'pending'
  return 'idle'
}

export function isGenerationPending(status: unknown) {
  return normalizeGenerationStatus(status) === 'pending'
}

export function isGenerationCompleted(status: unknown) {
  return normalizeGenerationStatus(status) === 'completed'
}

export function isGenerationFailed(status: unknown) {
  return normalizeGenerationStatus(status) === 'failed'
}

export function generationFailureMessage(task: Record<string, any> | null | undefined, fallback: string) {
  const raw = String(task?.error_msg || task?.errorMsg || '').trim()
  return raw || fallback
}

export function isStoryboardImageFrameGeneration(row: Record<string, any> | null | undefined) {
  const frameType = String(row?.frame_type || row?.frameType || '').trim()
  return !frameType || frameType.startsWith('storyboard_')
}

export function resolveTerminalMediaPath(input: {
  currentPath?: unknown
  selectedGenerationId?: unknown
  selectedPath?: unknown
  latestCompletedPath?: unknown
  preferSelected?: boolean
}) {
  const currentPath = String(input.currentPath || '').trim()
  const selectedPath = String(input.selectedPath || '').trim()
  const latestCompletedPath = String(input.latestCompletedPath || '').trim()

  if (input.preferSelected && selectedPath) return selectedPath
  if (currentPath) return currentPath
  if (!input.preferSelected && selectedPath) return selectedPath
  return latestCompletedPath
}
