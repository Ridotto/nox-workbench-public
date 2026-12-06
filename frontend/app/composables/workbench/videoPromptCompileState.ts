export type VideoPromptCompileStatus = 'idle' | 'pending' | 'completed' | 'failed'
export type VideoPromptCompilePhase = 'story_context' | 'compile'

export interface VideoPromptEditorState {
  prompt: string
  originalPrompt: string
  lastCompiledPrompt: string
  compileStatus: VideoPromptCompileStatus
  compileError: string
  compiledAt: string
  compilePendingLabel: string
}

function normalizePrompt(value: unknown) {
  return String(value || '').trim()
}

export function createVideoPromptEditorState(
  overrides: Partial<VideoPromptEditorState> = {},
): VideoPromptEditorState {
  return {
    prompt: '',
    originalPrompt: '',
    lastCompiledPrompt: '',
    compileStatus: 'idle',
    compileError: '',
    compiledAt: '',
    compilePendingLabel: '',
    ...overrides,
  }
}

export function setCompilePendingPhase(editor: VideoPromptEditorState, phase: VideoPromptCompilePhase) {
  editor.compileStatus = 'pending'
  editor.compileError = ''
  editor.compilePendingLabel = phase === 'story_context'
    ? '正在补齐剧情说明...'
    : '正在生成视频 Prompt...'
}

export function setCompileIdle(editor: VideoPromptEditorState) {
  editor.compileStatus = 'idle'
  editor.compileError = ''
  editor.compilePendingLabel = ''
}

export function setCompileFailed(editor: VideoPromptEditorState, error = '视频 Prompt 生成失败') {
  editor.compileStatus = 'failed'
  editor.compileError = error
  editor.compilePendingLabel = ''
}

export function setCompiledPrompt(
  editor: VideoPromptEditorState,
  result: any,
  options: { markSaved?: boolean } = {},
) {
  const prompt = normalizePrompt(result?.prompt || result?.result?.prompt)
  if (!prompt) return ''
  editor.prompt = prompt
  if (options.markSaved) editor.originalPrompt = prompt
  editor.lastCompiledPrompt = prompt
  editor.compileStatus = 'completed'
  editor.compileError = ''
  editor.compilePendingLabel = ''
  editor.compiledAt = String(
    result?.evidence?.compile_timestamp
    || result?.result?.evidence?.compile_timestamp
    || new Date().toISOString(),
  )
  return prompt
}

export function markPromptSaved(editor: VideoPromptEditorState, prompt: unknown) {
  const savedPrompt = normalizePrompt(prompt)
  if (!savedPrompt) return
  editor.prompt = savedPrompt
  editor.originalPrompt = savedPrompt
  editor.lastCompiledPrompt = savedPrompt
}

export async function applyLatestCompileState(
  editor: VideoPromptEditorState,
  latest: any,
  onCompleted: ((prompt: string) => Promise<string | void> | string | void) | null = null,
) {
  if (latest?.status === 'completed') {
    const prompt = setCompiledPrompt(editor, latest.result)
    if (prompt && onCompleted) {
      const savedPrompt = await onCompleted(prompt)
      if (savedPrompt) markPromptSaved(editor, savedPrompt)
    }
    return 'completed'
  }
  if (latest?.status === 'failed') {
    setCompileFailed(editor, latest.message || latest.errorCode || '视频 Prompt 生成失败')
    return 'failed'
  }
  if (latest?.status === 'pending' || latest?.status === 'processing' || latest?.status === 'running') {
    setCompilePendingPhase(editor, 'compile')
    return 'pending'
  }
  setCompileIdle(editor)
  return 'idle'
}
