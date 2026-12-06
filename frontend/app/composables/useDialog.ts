import { reactive, readonly } from 'vue'

type DialogMode = 'confirm' | 'prompt'

interface DialogState {
  open: boolean
  mode: DialogMode
  title: string
  message: string
  detail: string
  confirmLabel: string
  cancelLabel: string
  placeholder: string
  value: string
  destructive: boolean
  resolve: ((value: boolean | string | null) => void) | null
}

interface ConfirmOptions {
  title?: string
  message: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
}

interface PromptOptions extends ConfirmOptions {
  placeholder?: string
  defaultValue?: string
}

const dialogState = reactive<DialogState>({
  open: false,
  mode: 'confirm',
  title: '',
  message: '',
  detail: '',
  confirmLabel: '确定',
  cancelLabel: '取消',
  placeholder: '',
  value: '',
  destructive: false,
  resolve: null,
})

function resetDialog() {
  dialogState.open = false
  dialogState.mode = 'confirm'
  dialogState.title = ''
  dialogState.message = ''
  dialogState.detail = ''
  dialogState.confirmLabel = '确定'
  dialogState.cancelLabel = '取消'
  dialogState.placeholder = ''
  dialogState.value = ''
  dialogState.destructive = false
  dialogState.resolve = null
}

function openDialog<T extends boolean | string | null>(mode: DialogMode, options: ConfirmOptions | PromptOptions) {
  if (dialogState.open && dialogState.resolve) {
    dialogState.resolve(dialogState.mode === 'prompt' ? null : false)
  }

  return new Promise<T>((resolve) => {
    dialogState.open = true
    dialogState.mode = mode
    dialogState.title = options.title || (mode === 'prompt' ? '请输入内容' : '请确认操作')
    dialogState.message = options.message
    dialogState.detail = options.detail || ''
    dialogState.confirmLabel = options.confirmLabel || '确定'
    dialogState.cancelLabel = options.cancelLabel || '取消'
    dialogState.placeholder = 'placeholder' in options ? options.placeholder || '' : ''
    dialogState.value = 'defaultValue' in options ? options.defaultValue || '' : ''
    dialogState.destructive = !!options.destructive
    dialogState.resolve = resolve as (value: boolean | string | null) => void
  })
}

export function useDialog() {
  function confirm(options: string | ConfirmOptions) {
    const normalized = typeof options === 'string' ? { message: options } : options
    return openDialog<boolean>('confirm', normalized)
  }

  function prompt(options: string | PromptOptions) {
    const normalized = typeof options === 'string' ? { message: options } : options
    return openDialog<string | null>('prompt', normalized)
  }

  function resolveDialog(value: boolean | string | null) {
    const resolve = dialogState.resolve
    resetDialog()
    if (resolve) resolve(value)
  }

  function updateDialogValue(value: string) {
    dialogState.value = value
  }

  return {
    dialogState: readonly(dialogState),
    confirm,
    prompt,
    resolveDialog,
    updateDialogValue,
  }
}
