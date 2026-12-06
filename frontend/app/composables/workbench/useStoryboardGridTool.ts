import { computed, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { toast } from 'vue-sonner'
import { gridAPI, imageAPI } from '~/composables/useApi'
import { usePolling } from '~/composables/usePolling'
import type { PollingController } from '~/composables/usePolling'
import type {
  GridAssignment,
  GridCellHistoryItem,
  GridFrameType,
  GridHistoryItem,
  GridLayout,
  GridMode,
  GridPromptCell,
  WorkbenchEntity,
} from './types'

interface StoryboardLike extends WorkbenchEntity {
  title?: string
  description?: string
  frame_type?: string
  frameType?: string
  local_path?: string
  localPath?: string
  created_at?: string
  createdAt?: string
  status?: string
}

interface UseStoryboardGridToolOptions {
  dramaId: number
  episodeNumber: number
  epId: ComputedRef<number>
  sbs: Ref<StoryboardLike[]>
  refresh: () => Promise<void>
  polling?: PollingController
  confirmExternalAiCall?: (label: string, detail?: string) => Promise<boolean>
}

type GridAssignmentField = 'storyboard_id' | 'frame_type'

interface GridStateCache {
  activeImagePath?: string
  entries?: Record<string, Partial<GridHistoryItem>>
}

export function useStoryboardGridTool(options: UseStoryboardGridToolOptions) {
  const { dramaId, episodeNumber, epId, sbs, refresh } = options
  const { isPollingActive, poll } = options.polling || usePolling()
  const { confirmExternalAiCall } = options

  const gridDialog = ref(false)
  const gridStep = ref(0)
  const gridLayout = ref('3x3')
  const gridMode = ref<GridMode>('first_frame')
  const gridSelected = ref<number[]>([])
  const gridSingleTarget = ref<number | null>(null)
  const gridGenId = ref<number | null>(null)
  const gridImagePath = ref('')
  const gridStatusText = ref('')
  const gridActualLayout = ref<GridLayout>({ rows: 3, cols: 3 })
  const gridRecoveredAt = ref('')
  const gridRecoveredMode = ref('')
  const gridPromptText = ref('')
  const gridCellPrompts = ref<GridPromptCell[]>([])
  const gridPromptSource = ref('')
  const gridPromptLoading = ref(false)
  const gridPromptStatus = ref('')
  const gridAssignmentsState = ref<GridAssignment[]>([])
  const gridActiveShotIds = ref<number[]>([])
  const gridHistory = ref<GridHistoryItem[]>([])
  const showAllGridHistory = ref(false)
  const activeGridCell = ref(0)
  const gridAssignmentPage = ref(0)
  const gridCellEditPrompt = ref('')
  const gridCellEditLoading = ref(false)
  const gridCellEditStatus = ref('')
  const gridCellHistory = ref<GridCellHistoryItem[]>([])
  const gridCellHistoryLoading = ref(false)
  const gridCellApplyLoadingId = ref<number | null>(null)

  const gridLayoutOptions = [
    { label: '2x2', value: '2x2' },
    { label: '3x3', value: '3x3' },
    { label: '4x4', value: '4x4' },
    { label: '5x5', value: '5x5' },
  ]

  const gridModes = [
    { id: 'first_frame' as GridMode, label: '片段排布', desc: '按多个片段生成一张连续故事板图' },
    { id: 'first_last' as GridMode, label: '连续推进', desc: '强调片段前后推进关系的故事板图' },
    { id: 'multi_ref' as GridMode, label: '单片段扩展', desc: '围绕一个片段生成多格参考故事板图' },
  ]

  const gridStorageKey = computed(() => `huobao:grid:${dramaId}:${epId.value || episodeNumber}`)

  async function confirmAi(label: string, detail?: string) {
    return confirmExternalAiCall ? await confirmExternalAiCall(label, detail) : true
  }

  const gridLayoutShape = computed(() => {
    const [rows, cols] = String(gridLayout.value || '3x3').split('x').map(Number)
    return {
      rows: rows || 3,
      cols: cols || 3,
    }
  })

  const gridTotalCells = computed(() => gridLayoutShape.value.rows * gridLayoutShape.value.cols)

  const gridCanStart = computed(() => {
    if (gridMode.value === 'multi_ref') return !!gridSingleTarget.value
    return gridSelected.value.length > 0
  })

  const gridSummary = computed(() => {
    if (gridMode.value === 'multi_ref') {
      const index = sbs.value.findIndex(item => item.id === gridSingleTarget.value) + 1
      return gridSingleTarget.value
        ? `${gridLayoutShape.value.rows}x${gridLayoutShape.value.cols} 故事板图 → 镜头 #${index}`
        : '请选择一个片段'
    }
    if (!gridSelected.value.length) return '请选择片段'
    const count = gridSelected.value.length
    const { rows, cols } = gridLayoutShape.value
    if (gridMode.value === 'first_last') {
      return `${count} 个片段 → ${rows}x${cols} 故事板图（强调片段推进关系）`
    }
    return `${count} 个片段 → ${rows}x${cols} 故事板图`
  })

  const gridAssignments = computed(() => gridAssignmentsState.value)

  const gridAssignableShotIds = computed(() => {
    const assignedIds = [...new Set(gridAssignments.value.map(item => item?.storyboard_id).filter(Boolean))] as number[]
    const ids = Array.isArray(gridActiveShotIds.value) && gridActiveShotIds.value.length
      ? gridActiveShotIds.value
      : assignedIds.length
        ? assignedIds
        : gridMode.value === 'multi_ref'
          ? (gridSingleTarget.value ? [gridSingleTarget.value] : [])
          : gridSelected.value.length
            ? [...gridSelected.value]
            : sbs.value.map(item => item.id)
    return ids.filter(id => sbs.value.some(item => item.id === id))
  })

  const gridAssignmentShotOptions = computed(() => [
    { label: '未分配', value: null },
    ...gridAssignableShotIds.value.map((id) => {
      const index = sbs.value.findIndex(item => item.id === id) + 1
      const sb = sbs.value.find(item => item.id === id)
      return {
        label: `#${String(index).padStart(2, '0')} ${sb?.title || sb?.description || '镜头'}`,
        value: id,
      }
    }),
  ])

  const gridFrameTypeOptions = computed(() => ([
    { label: '主要片段', value: 'first_frame' },
    { label: '推进片段', value: 'last_frame' },
    { label: '参考图', value: 'reference' },
  ]))

  const gridAssignedCount = computed(() => gridAssignments.value.filter(item => !!item.storyboard_id).length)
  const gridAssignmentPageSize = computed(() => {
    if (gridAssignments.value.length >= 25) return 8
    if (gridAssignments.value.length >= 16) return 10
    if (gridAssignments.value.length >= 9) return 9
    return Math.max(1, gridAssignments.value.length || 1)
  })
  const gridAssignmentTotalPages = computed(() => Math.max(1, Math.ceil(gridAssignments.value.length / gridAssignmentPageSize.value)))
  const gridAssignmentPageStart = computed(() => gridAssignmentPage.value * gridAssignmentPageSize.value)
  const gridAssignmentPageEnd = computed(() => Math.min(gridAssignments.value.length, gridAssignmentPageStart.value + gridAssignmentPageSize.value))
  const pagedGridAssignments = computed(() => (
    gridAssignments.value
      .slice(gridAssignmentPageStart.value, gridAssignmentPageEnd.value)
      .map((assignment, offset) => ({
        assignment,
        index: gridAssignmentPageStart.value + offset,
      }))
  ))

  const gridOverlayStyle = computed(() => {
    const { rows, cols } = gridActualLayout.value
    return { 'grid-template-columns': `repeat(${cols}, 1fr)`, 'grid-template-rows': `repeat(${rows}, 1fr)` }
  })

  const gridAutoLayout = computed(() => gridLayoutShape.value)

  const gridBlankStyle = computed(() => {
    const { rows, cols } = gridAutoLayout.value
    return { 'grid-template-columns': `repeat(${cols}, 1fr)`, 'grid-template-rows': `repeat(${rows}, 1fr)` }
  })

  function createGridAssignments() {
    return Array.from({ length: gridActualLayout.value.rows * gridActualLayout.value.cols }, () => ({
      storyboard_id: null,
      frame_type: 'first_frame' as GridFrameType,
    }))
  }

  function resetGridAssignments() {
    gridAssignmentsState.value = createGridAssignments()
    activeGridCell.value = 0
    gridAssignmentPage.value = 0
  }

  function gridCellLabel(assignment: GridAssignment) {
    if (!assignment?.storyboard_id) return '未分配'
    const index = sbs.value.findIndex(item => item.id === assignment.storyboard_id) + 1
    const suffix = { first_frame: '主', last_frame: '推', reference: '参' }[assignment.frame_type] || ''
    return `#${index}${suffix ? ` ${suffix}` : ''}`
  }

  function gridCellTitle(storyboardId: number | null) {
    if (!storyboardId) return '未分配'
    const index = sbs.value.findIndex(item => item.id === storyboardId) + 1
    const sb = sbs.value.find(item => item.id === storyboardId)
    return `#${String(index).padStart(2, '0')} ${sb?.title || sb?.description || '镜头'}`
  }

  function updateGridAssignment(index: number, field: GridAssignmentField, value: number | string | null) {
    const next = [...gridAssignmentsState.value]
    next[index] = { ...next[index], [field]: value } as GridAssignment
    gridAssignmentsState.value = next
    activeGridCell.value = index
    void loadActiveGridCellHistory()
    if (gridImagePath.value) persistGridImagePath(gridImagePath.value)
  }

  function focusGridCell(index: number) {
    activeGridCell.value = index
    gridAssignmentPage.value = Math.floor(index / gridAssignmentPageSize.value)
    void loadActiveGridCellHistory()
  }

  function gridSelectAll() {
    if (gridSelected.value.length === sbs.value.length) {
      gridSelected.value = []
      return
    }
    gridSelected.value = sbs.value.map(item => item.id)
  }

  function openGridTool() {
    gridStep.value = 0
    gridSelected.value = []
    gridSingleTarget.value = null
    gridActiveShotIds.value = []
    gridPromptText.value = ''
    gridCellPrompts.value = []
    gridPromptSource.value = ''
    gridPromptStatus.value = ''
    gridAssignmentsState.value = []
    gridDialog.value = true
  }

  function closeGridTool() {
    gridDialog.value = false
  }

  function persistGridImagePath(value: string) {
    if (typeof window === 'undefined') return
    if (!value) {
      window.localStorage.removeItem(gridStorageKey.value)
      return
    }
    const current = restoreGridState() || {}
    const entries: Record<string, Partial<GridHistoryItem>> = { ...(current.entries || {}) }
    entries[value] = {
      generationId: gridGenId.value,
      layout: gridActualLayout.value,
      shotIds: gridActiveShotIds.value,
      assignments: gridAssignmentsState.value,
      recoveredAt: gridRecoveredAt.value,
      recoveredMode: gridRecoveredMode.value,
    }
    const payload = {
      activeImagePath: value,
      entries,
    }
    window.localStorage.setItem(gridStorageKey.value, JSON.stringify(payload))
  }

  function restoreGridState(): GridStateCache | null {
    if (typeof window === 'undefined') return null
    const raw = window.localStorage.getItem(gridStorageKey.value)
    if (!raw) return null
    try {
      return JSON.parse(raw) as GridStateCache
    } catch {
      return { activeImagePath: raw, entries: { [raw]: {} as Partial<GridHistoryItem> } }
    }
  }

  function applyGridState(imagePath: string, meta: Partial<GridHistoryItem> = {}) {
    gridImagePath.value = imagePath || ''
    gridGenId.value = Number(meta.generationId || meta.id || 0) || null
    if (meta.layout?.rows && meta.layout?.cols) gridActualLayout.value = meta.layout
    if (Array.isArray(meta.shotIds)) gridActiveShotIds.value = meta.shotIds
    else gridActiveShotIds.value = []
    if (Array.isArray(meta.assignments)) gridAssignmentsState.value = meta.assignments
    else gridAssignmentsState.value = []
    gridRecoveredAt.value = meta.recoveredAt || meta.createdAtLabel || ''
    gridRecoveredMode.value = meta.recoveredMode || meta.modeLabel || ''
  }

  function selectGridHistory(item: GridHistoryItem) {
    const cached = restoreGridState()
    const cachedEntry = (cached?.entries?.[item.localPath] || {}) as Partial<GridHistoryItem>
    applyGridState(item.localPath, {
      ...item,
      ...cachedEntry,
      generationId: cachedEntry.generationId || item.id,
      recoveredAt: cachedEntry.recoveredAt || item.createdAtLabel,
      recoveredMode: cachedEntry.recoveredMode || item.modeLabel,
    })
    if (!gridAssignmentsState.value.length) resetGridAssignments()
    persistGridImagePath(item.localPath)
    void loadActiveGridCellHistory()
  }

  function reopenGridPreview() {
    if (!gridImagePath.value) {
      openGridTool()
      return
    }
    gridDialog.value = true
    if (!gridAssignmentsState.value.length) resetGridAssignments()
    gridStep.value = 3
  }

  function parseGridLayoutFromFrameType(value: string) {
    const match = String(value || '').match(/^grid_.+_(\d+)x(\d+)$/)
    if (!match) return null
    return { rows: Number(match[1]) || 3, cols: Number(match[2]) || 3 }
  }

  function continueGridSplit() {
    if (!gridImagePath.value) {
      toast.warning('还没有可继续处理的故事板图')
      return
    }
    if (!gridAssignmentsState.value.length) resetGridAssignments()
    gridDialog.value = true
    gridStep.value = 3
  }

  function getGridPromptShotIds() {
    if (gridMode.value === 'multi_ref') return gridSingleTarget.value ? [gridSingleTarget.value] : []
    if (gridMode.value === 'first_last') return [...gridSelected.value]
    return gridSelected.value.slice(0, gridTotalCells.value)
  }

  async function generateGridPrompt() {
    if (!gridCanStart.value) {
      toast.warning('请先选择片段')
      return
    }
    if (!await confirmAi('生成故事板图提示词')) return
    gridPromptLoading.value = true
    gridPromptStatus.value = '正在调用 AI 生成故事板图提示词...'
    gridPromptText.value = ''
    gridCellPrompts.value = []
    gridPromptSource.value = ''
    try {
      const shotIds = getGridPromptShotIds()
      const { rows, cols } = gridAutoLayout.value
      const result = await gridAPI.prompt({
        storyboard_ids: shotIds,
        drama_id: dramaId,
        episode_id: epId.value,
        rows,
        cols,
        mode: gridMode.value,
      })

      gridPromptText.value = result?.grid_prompt || ''
      gridCellPrompts.value = Array.isArray(result?.cell_prompts) ? result.cell_prompts : []
      gridPromptSource.value = result?.source || ''

      if (gridPromptText.value) {
        resetGridAssignments()
        gridPromptStatus.value = gridPromptSource.value === 'agent' ? 'AI 提示词已生成' : '已使用模板提示词'
        gridStep.value = 1
      } else {
        gridPromptStatus.value = ''
        toast.error('故事板图提示词生成失败')
      }
    } catch (error: any) {
      gridPromptStatus.value = ''
      toast.error(error?.message || '生成故事板图提示词失败')
    } finally {
      gridPromptLoading.value = false
    }
  }

  async function startGridGen() {
    let rows: number
    let cols: number
    let ids: Array<number | null>
    if (gridMode.value === 'multi_ref') {
      rows = gridAutoLayout.value.rows
      cols = gridAutoLayout.value.cols
      ids = [gridSingleTarget.value]
    } else {
      rows = gridAutoLayout.value.rows
      cols = gridAutoLayout.value.cols
      ids = gridSelected.value.slice(0, gridTotalCells.value)
      if (gridMode.value === 'first_last') ids = [...gridSelected.value]
    }

    gridActiveShotIds.value = ids.filter(Boolean) as number[]
    gridActualLayout.value = { rows, cols }
    if (!gridAssignmentsState.value.length) resetGridAssignments()
    if (!await confirmAi('生成故事板图', `将提交 ${rows}x${cols} 故事板图生成任务。`)) return
    gridStep.value = 2
    gridStatusText.value = '提交生成请求...'

    try {
      const result = await gridAPI.generate({
        storyboard_ids: ids,
        drama_id: dramaId,
        rows,
        cols,
        mode: gridMode.value,
        custom_prompt: gridPromptText.value || undefined,
      })
      gridGenId.value = result.image_generation_id
      gridActualLayout.value = result.grid || { rows, cols }
      gridStatusText.value = '等待图片生成...'
      await pollGridStatus()
    } catch (error: any) {
      toast.error(error?.message || '故事板图生成失败')
      gridStep.value = 0
    }
  }

  async function pollGridStatus() {
    const generationId = gridGenId.value
    if (generationId == null) {
      toast.error('缺少故事板图任务 ID')
      gridStep.value = 0
      return
    }
    const pollResult = await poll(async () => {
      try {
        const result = await gridAPI.status(generationId)
        if (!isPollingActive()) return true
        gridStatusText.value = `状态: ${result.status}`
        if (result.status === 'completed' && result.local_path) {
          gridImagePath.value = result.local_path
          gridGenId.value = gridGenId.value || result.id || null
          persistGridImagePath(result.local_path)
          void loadActiveGridCellHistory()
          gridStep.value = 3
          return true
        }
        if (result.status === 'failed') {
          toast.error(result.error_msg || '生成失败')
          gridStep.value = 0
          return true
        }
      } catch {
        // Keep polling until timeout.
      }
      return false
    }, { attempts: 120, delay: 3000 })
    if (pollResult === 'cancelled' || pollResult === 'completed') return
    toast.error('生成超时')
    gridStep.value = 0
  }

  async function loadLatestGridImage() {
    try {
      const rows = await imageAPI.list({ drama_id: dramaId })
      if (!isPollingActive()) return
      const list = Array.isArray(rows) ? rows : []
      const grids = list
        .filter((row) => row?.status === 'completed'
          && String(row?.frame_type || row?.frameType || '').startsWith('grid_')
          && (row?.local_path || row?.localPath))
        .sort((a, b) => Number(b?.id || 0) - Number(a?.id || 0))
        .map((row) => {
          const frameType = String(row?.frame_type || row?.frameType || '')
          const parsedLayout = parseGridLayoutFromFrameType(frameType) || { rows: 3, cols: 3 }
          return {
            id: row.id,
            localPath: row?.local_path || row?.localPath || '',
            layout: parsedLayout,
            modeLabel: frameType.replace(/^grid_/, '').replace(/_/g, ' · '),
            createdAtLabel: row?.created_at || row?.createdAt || '',
          } satisfies GridHistoryItem
        })

      gridHistory.value = grids

      const cached = restoreGridState()
      const preferredPath = cached?.activeImagePath && grids.some(item => item.localPath === cached.activeImagePath)
        ? cached.activeImagePath
        : grids[0]?.localPath
      const current = grids.find(item => item.localPath === preferredPath)
      if (current) {
        const cachedEntry = (cached?.entries?.[current.localPath] || {}) as Partial<GridHistoryItem>
        applyGridState(current.localPath, {
          ...current,
          ...cachedEntry,
          generationId: cachedEntry.generationId || current.id,
          recoveredAt: cachedEntry.recoveredAt || current.createdAtLabel,
          recoveredMode: cachedEntry.recoveredMode || current.modeLabel,
        })
        if (!gridAssignmentsState.value.length) resetGridAssignments()
        persistGridImagePath(current.localPath)
        void loadActiveGridCellHistory()
        return
      }
    } catch {
      // Ignore history load errors and fall back to cached state.
    }

    if (!isPollingActive()) return

    const cached = restoreGridState()
    if (cached?.activeImagePath) {
      const cachedEntry = (cached?.entries?.[cached.activeImagePath] || {}) as Partial<GridHistoryItem>
      applyGridState(cached.activeImagePath, {
        ...cachedEntry,
        recoveredAt: cachedEntry.recoveredAt || '',
        recoveredMode: cachedEntry.recoveredMode || '',
      })
      void loadActiveGridCellHistory()
    }
  }

  async function loadActiveGridCellHistory() {
    const generationId = Number(gridGenId.value || 0)
    const { rows, cols } = gridActualLayout.value
    if (!generationId || !rows || !cols) {
      gridCellHistory.value = []
      return
    }
    gridCellHistoryLoading.value = true
    try {
      const rowsForCell = await gridAPI.cellHistory({
        image_generation_id: generationId,
        rows,
        cols,
        cell_index: activeGridCell.value,
      })
      if (!isPollingActive()) return
      gridCellHistory.value = Array.isArray(rowsForCell) ? rowsForCell : []
    } catch {
      if (isPollingActive()) gridCellHistory.value = []
    } finally {
      if (isPollingActive()) gridCellHistoryLoading.value = false
    }
  }

  async function applyGridCellHistory(item: GridCellHistoryItem) {
    const cellGenerationId = Number(item?.id || 0)
    if (!cellGenerationId || !gridGenId.value || !gridImagePath.value) return
    const { rows, cols } = gridActualLayout.value
    gridCellApplyLoadingId.value = cellGenerationId
    gridCellEditStatus.value = '正在使用历史版本...'
    try {
      const result = await gridAPI.applyCell({
        image_generation_id: gridGenId.value,
        cell_image_generation_id: cellGenerationId,
        rows,
        cols,
        cell_index: activeGridCell.value,
      })
      if (result?.local_path) {
        gridImagePath.value = result.local_path
        gridGenId.value = Number(result.image_generation_id || 0) || gridGenId.value
        persistGridImagePath(result.local_path)
        await loadActiveGridCellHistory()
        toast.success('已使用该格历史版本')
      }
    } catch (error: any) {
      toast.error(error?.message || '使用历史版本失败')
    } finally {
      gridCellApplyLoadingId.value = null
      gridCellEditStatus.value = ''
    }
  }

  async function doGridSplit() {
    const { rows, cols } = gridActualLayout.value
    try {
      const assignments = gridAssignments.value
        .filter(item => !!item.storyboard_id)
        .map(item => ({ storyboard_id: item.storyboard_id, frame_type: item.frame_type }))
      if (!assignments.length) {
        toast.warning('请至少分配一个格子')
        return
      }
      await gridAPI.split({ image_generation_id: gridGenId.value, rows, cols, assignments })
      persistGridImagePath(gridImagePath.value)
      gridStep.value = 4
      toast.success('切分分配完成')
    } catch (error: any) {
      toast.error(error?.message || '切分分配失败')
    }
  }

  async function editActiveGridCell() {
    if (!gridGenId.value || !gridImagePath.value) {
      toast.warning('请先生成或选择一张故事板图')
      return
    }
    const prompt = gridCellEditPrompt.value.trim()
    if (!prompt) {
      toast.warning('请先填写单格重绘要求')
      return
    }
    const { rows, cols } = gridActualLayout.value
    if (!await confirmAi('重绘故事板图单格', `将重绘第 ${activeGridCell.value + 1} 格，并合成回当前故事板图。`)) return
    gridCellEditLoading.value = true
    gridCellEditStatus.value = '提交单格重绘任务...'
    try {
      const result = await gridAPI.editCell({
        image_generation_id: gridGenId.value,
        drama_id: dramaId,
        rows,
        cols,
        cell_index: activeGridCell.value,
        prompt,
        reference_images: [gridImagePath.value],
      })
      const cellGenerationId = Number(result?.cell_image_generation_id || 0)
      if (!cellGenerationId) throw new Error('缺少单格任务 ID')
      await poll(async () => {
        try {
          const status = await gridAPI.cellStatus(cellGenerationId)
          if (!isPollingActive()) return true
          gridCellEditStatus.value = `状态: ${status.status}`
          if (status.status === 'completed' && status.local_path) {
            gridImagePath.value = status.local_path
            gridGenId.value = Number(status.image_generation_id || 0) || gridGenId.value
            gridCellEditPrompt.value = ''
            gridCellEditStatus.value = ''
            persistGridImagePath(status.local_path)
            await loadActiveGridCellHistory()
            toast.success('单格重绘已合成到整图')
            return true
          }
          if (status.status === 'failed') {
            toast.error(status.error_msg || '单格重绘失败')
            return true
          }
        } catch {
          // Keep polling until timeout.
        }
        return false
      }, { attempts: 120, delay: 3000 })
    } catch (error: any) {
      toast.error(error?.message || '单格重绘失败')
    } finally {
      gridCellEditLoading.value = false
      gridCellEditStatus.value = ''
    }
  }

  async function handleDoneClose() {
    gridDialog.value = false
    await refresh()
  }

  watch(
    () => [gridGenId.value, activeGridCell.value, gridActualLayout.value.rows, gridActualLayout.value.cols],
    () => { void loadActiveGridCellHistory() },
  )

  return {
    gridDialog,
    gridStep,
    gridLayout,
    gridMode,
    gridSelected,
    gridSingleTarget,
    gridImagePath,
    gridStatusText,
    gridActualLayout,
    gridPromptText,
    gridCellPrompts,
    gridPromptSource,
    gridPromptLoading,
    gridPromptStatus,
    gridAssignmentsState,
    gridHistory,
    showAllGridHistory,
    activeGridCell,
    gridAssignmentPage,
    gridCellEditPrompt,
    gridCellEditLoading,
    gridCellEditStatus,
    gridCellHistory,
    gridCellHistoryLoading,
    gridCellApplyLoadingId,
    gridModes,
    gridLayoutOptions,
    gridCanStart,
    gridSummary,
    gridAssignments,
    gridAssignmentShotOptions,
    gridFrameTypeOptions,
    gridAssignedCount,
    gridAssignmentTotalPages,
    gridAssignmentPageStart,
    gridAssignmentPageEnd,
    pagedGridAssignments,
    gridOverlayStyle,
    gridAutoLayout,
    gridBlankStyle,
    gridCellLabel,
    gridCellTitle,
    updateGridAssignment,
    focusGridCell,
    editActiveGridCell,
    applyGridCellHistory,
    gridSelectAll,
    openGridTool,
    closeGridTool,
    selectGridHistory,
    reopenGridPreview,
    continueGridSplit,
    generateGridPrompt,
    startGridGen,
    loadLatestGridImage,
    doGridSplit,
    handleDoneClose,
  }
}
