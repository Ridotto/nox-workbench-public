import { onBeforeUnmount } from 'vue'

type PollResult = 'completed' | 'timeout' | 'cancelled'

interface PollOptions {
  attempts?: number
  delay?: number
}

export interface PollingController {
  cancelActivePolling: () => void
  cancelAllPolling: () => void
  isPollingActive: () => boolean
  poll: (check: () => boolean | Promise<boolean>, options?: PollOptions) => Promise<PollResult>
  startPolling: (check: () => boolean | Promise<boolean>, options?: PollOptions) => void
}

interface PollTimer {
  timer: ReturnType<typeof setTimeout>
  resolve: (canContinue: boolean) => void
}

export function usePolling() {
  let disposed = false
  let generation = 0
  const timers = new Set<PollTimer>()

  function isPollingActive() {
    return !disposed
  }

  function cancelActivePolling() {
    generation += 1
    timers.forEach((entry) => {
      clearTimeout(entry.timer)
      entry.resolve(false)
    })
    timers.clear()
  }

  function cancelAllPolling() {
    disposed = true
    cancelActivePolling()
  }

  function wait(delay: number, runGeneration: number) {
    if (disposed || runGeneration !== generation) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      let entry: PollTimer
      const timer = setTimeout(() => {
        timers.delete(entry)
        resolve(!disposed && runGeneration === generation)
      }, delay)
      entry = { timer, resolve }
      timers.add(entry)
    })
  }

  async function poll(
    check: () => boolean | Promise<boolean>,
    options: PollOptions = {},
  ): Promise<PollResult> {
    const attempts = Math.max(1, options.attempts ?? 24)
    const delay = Math.max(0, options.delay ?? 2500)
    const runGeneration = generation

    for (let index = 0; index < attempts; index += 1) {
      const canContinue = await wait(delay, runGeneration)
      if (!canContinue) return 'cancelled'
      const done = await check()
      if (disposed || runGeneration !== generation) return 'cancelled'
      if (done) return 'completed'
    }

    return disposed || runGeneration !== generation ? 'cancelled' : 'timeout'
  }

  function startPolling(check: () => boolean | Promise<boolean>, options: PollOptions = {}) {
    void poll(check, options)
  }

  onBeforeUnmount(cancelAllPolling)

  return {
    cancelActivePolling,
    cancelAllPolling,
    isPollingActive,
    poll,
    startPolling,
  }
}
