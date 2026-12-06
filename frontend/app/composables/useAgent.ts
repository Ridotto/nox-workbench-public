import { toast } from 'vue-sonner'
import { api } from './useApi'

export function useAgent() {
  const running = ref(false)
  const runningType = ref<string | null>(null)

  async function run(
    type: string,
    msg: string,
    dramaId: number,
    episodeId: number,
    onDone?: () => void,
    options?: { background?: boolean; successMessage?: string; payload?: Record<string, any> },
  ) {
    if (running.value) { toast.warning('操作执行中'); return }
    running.value = true
    runningType.value = type
    try {
      const data = await api.post<any>(`/agent/${type}/chat`, {
        message: msg,
        drama_id: dramaId,
        episode_id: episodeId,
        async: !!options?.background,
        ...(options?.payload || {}),
      })
      const queued = !!data?.queued
      toast.success(options?.successMessage || (queued || options?.background ? '已转入后台执行' : '完成'))
      onDone?.()
      return data
    } catch (err: any) {
      toast.error(err.message)
    } finally {
      running.value = false
      runningType.value = null
    }
  }

  return { running, runningType, run }
}
