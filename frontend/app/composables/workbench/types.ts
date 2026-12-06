export type WorkbenchRecord = Record<string, unknown>

export interface WorkbenchEntity extends WorkbenchRecord {
  id: number
}

export type PromptEditorKind = '' | 'character' | 'scene' | 'prop' | 'image' | 'video'

export interface PromptEditorState {
  open: boolean
  kind: PromptEditorKind
  title: string
  prompt: string
  originalPrompt: string
  targetId: number
  confirmLabel: string
  submitting: boolean
  saving?: boolean
  compileStatus?: 'idle' | 'pending' | 'completed' | 'failed'
  compileError?: string
  compiledAt?: string
  lastCompiledPrompt?: string
  compileTarget?: null | { type: 'storyboard' | 'segment' | 'custom_shot_repair'; id: number }
}

export interface RebreakDialogState {
  open: boolean
  instruction: string
  submitting: boolean
  mode?: 'optimize_from_version' | 'full_rebreak_from_script'
}

export type GridMode = 'first_frame' | 'first_last' | 'multi_ref'
export type GridFrameType = 'first_frame' | 'last_frame' | 'reference'

export interface GridAssignment {
  storyboard_id: number | null
  frame_type: GridFrameType
}

export interface GridLayout {
  rows: number
  cols: number
}

export interface GridPromptCell extends WorkbenchRecord {
  shot_number: number
  frame_type: string
  prompt: string
}

export interface GridHistoryItem extends WorkbenchRecord {
  id?: number
  localPath: string
  layout: GridLayout
  modeLabel?: string
  createdAtLabel?: string
  generationId?: number | null
  shotIds?: number[]
  assignments?: GridAssignment[]
  recoveredAt?: string
  recoveredMode?: string
}

export interface GridCellHistoryItem extends WorkbenchRecord {
  id: number
  cell_index?: number
  cellIndex?: number
  base_image_generation_id?: number | null
  baseImageGenerationId?: number | null
  local_path?: string
  localPath?: string
  image_url?: string
  imageUrl?: string
  label?: string
  prompt?: string
  created_at?: string
  createdAt?: string
  selected?: boolean
}

export type AssetFailureMap = Record<number, string>

export interface AssetImageStatusMap {
  pendingIds: number[]
  failedMessages: AssetFailureMap
}

export interface ImageGenerationEntry extends WorkbenchRecord {
  id?: number
  storyboard_id?: number
  storyboardId?: number
  character_id?: number
  characterId?: number
  scene_id?: number
  sceneId?: number
  prop_id?: number
  propId?: number
  status?: string
  error_msg?: string
  errorMsg?: string
  frame_type?: string
  frameType?: string
  image_url?: string
  imageUrl?: string
  local_path?: string
  localPath?: string
  label?: string
  created_at?: string
  createdAt?: string
}

export interface ImageGenerationState {
  latest: ImageGenerationEntry | null
  history: ImageGenerationEntry[]
}

export type ImageGenerationStateMap = Record<string, ImageGenerationState>

export interface VideoGenerationEntry extends WorkbenchRecord {
  id?: number
  storyboard_id?: number
  storyboardId?: number
  status?: string
  error_msg?: string
  errorMsg?: string
  created_at?: string
  createdAt?: string
  local_path?: string
  localPath?: string
}

export interface VideoGenerationState {
  latest: VideoGenerationEntry | null
  history: VideoGenerationEntry[]
}

export type VideoGenerationStateMap = Record<number, VideoGenerationState>

export interface VideoReuseHint {
  generationId: number
}

export type VideoReuseHintMap = Record<number, VideoReuseHint>

export type PromptReferenceKind = 'character' | 'scene' | 'prop' | 'custom_reference' | 'prompt_reference'

export interface PromptReferenceAsset extends WorkbenchRecord {
  kind: PromptReferenceKind
  entityId: number
  refName: string
  label: string
  imageUrl: string
  versionLabel?: string
  status?: 'ready' | 'missing' | 'unsent' | 'unreferenced'
  statusLabel?: string
}

export interface PromptReferenceState {
  matchedAssets: PromptReferenceAsset[]
  matched: string[]
  unknown: string[]
  ambiguous: string[]
  pool: PromptReferenceAsset[]
}
