<template>
  <button
    class="bug-report-trigger"
    title="反馈问题"
    aria-label="反馈问题"
    @click="open = true"
  >
    <Bug :size="15" />
    <span>反馈</span>
  </button>

  <div v-if="open" class="overlay bug-report-overlay" @click.self="close">
    <section class="card bug-report-card" role="dialog" aria-modal="true" aria-labelledby="bug-report-title">
      <header class="bug-report-head">
        <div>
          <div id="bug-report-title" class="bug-report-title">反馈问题</div>
          <p class="bug-report-desc">提交后会附带当前页面和最近操作，方便定位。</p>
        </div>
        <button class="btn btn-ghost btn-icon" type="button" title="关闭" @click="close">
          <X :size="15" />
        </button>
      </header>

      <form class="bug-report-form" @submit.prevent="submit">
        <label class="field">
          <span class="field-label">标题</span>
          <input v-model="form.title" class="input" maxlength="120" placeholder="例如：故事板图生成后没有刷新" />
        </label>

        <label class="field">
          <span class="field-label">问题描述 <span class="required">*</span></span>
          <textarea
            v-model="form.description"
            class="textarea"
            rows="5"
            maxlength="4000"
            placeholder="你刚才想做什么？点完后发生了什么？"
            required
          />
        </label>

        <div class="field-row compact">
          <label class="field">
            <span class="field-label">期望结果</span>
            <textarea v-model="form.expected" class="textarea" rows="2" maxlength="1200" placeholder="本来应该怎样" />
          </label>
          <label class="field">
            <span class="field-label">实际结果</span>
            <textarea v-model="form.actual" class="textarea" rows="2" maxlength="1200" placeholder="实际发生了什么" />
          </label>
        </div>

        <label class="field">
          <span class="field-label">影响程度</span>
          <select v-model="form.severity" class="input">
            <option value="normal">一般问题</option>
            <option value="blocked">阻塞当前工作</option>
            <option value="data-risk">可能影响数据</option>
          </select>
        </label>

        <label class="bug-report-check">
          <input v-model="includeDiagnostics" type="checkbox" />
          <span>附带最近 API 请求、点击操作和前端错误</span>
        </label>

        <div class="bug-report-context">
          <div class="context-line">
            <span>页面</span>
            <strong>{{ route.fullPath }}</strong>
          </div>
          <div class="context-line">
            <span>诊断</span>
            <strong>{{ includeDiagnostics ? '会附带最近记录' : '仅提交文字描述' }}</strong>
          </div>
        </div>

        <footer class="bug-report-foot">
          <button class="btn" type="button" @click="close">取消</button>
          <button class="btn btn-primary" type="submit" :disabled="submitting || !form.description.trim()">
            <Loader2 v-if="submitting" :size="14" class="animate-spin" />
            <Send v-else :size="14" />
            提交
          </button>
        </footer>
      </form>
    </section>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Bug, Loader2, Send, X } from 'lucide-vue-next'
import { bugReportAPI } from '~/composables/useApi'
import {
  getBugReportDiagnostics,
  recordBugReportActionEvent,
  recordBugReportConsoleEvent,
} from '~/composables/useBugReportDiagnostics'

const route = useRoute()
const open = ref(false)
const submitting = ref(false)
const includeDiagnostics = ref(true)
const form = reactive({
  title: '',
  description: '',
  expected: '',
  actual: '',
  severity: 'normal',
})

let originalConsoleError: typeof console.error | null = null

function compactTargetText(value: string | null | undefined) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 120)
}

function describeTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return null
  const el = target.closest('button,a,[role="button"],summary,select,input[type="checkbox"],input[type="radio"]')
  if (!el) return null
  const htmlEl = el as HTMLElement
  return {
    tag: el.tagName.toLowerCase(),
    text: compactTargetText(htmlEl.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || ''),
    title: compactTargetText(el.getAttribute('title') || ''),
    href: el instanceof HTMLAnchorElement ? el.getAttribute('href') || '' : '',
  }
}

function onDocumentClick(event: MouseEvent) {
  const target = describeTarget(event.target)
  if (!target) return
  recordBugReportActionEvent({
    type: 'click',
    route: route.fullPath,
    target,
  })
}

function onWindowError(event: ErrorEvent) {
  recordBugReportConsoleEvent({
    type: 'error',
    route: route.fullPath,
    message: event.message,
    source: event.filename,
    line: event.lineno,
    column: event.colno,
    stack: event.error?.stack,
  })
}

function onUnhandledRejection(event: PromiseRejectionEvent) {
  const reason = event.reason
  recordBugReportConsoleEvent({
    type: 'unhandledrejection',
    route: route.fullPath,
    message: reason?.message || String(reason || 'Unhandled promise rejection'),
    stack: reason?.stack,
  })
}

function installConsoleCapture() {
  if (originalConsoleError) return
  originalConsoleError = console.error
  console.error = (...args: any[]) => {
    recordBugReportConsoleEvent({
      type: 'console.error',
      route: route.fullPath,
      message: args.map(item => item?.message || String(item)).join(' '),
      stack: args.find(item => item?.stack)?.stack,
    })
    originalConsoleError?.(...args)
  }
}

function resetForm() {
  form.title = ''
  form.description = ''
  form.expected = ''
  form.actual = ''
  form.severity = 'normal'
  includeDiagnostics.value = true
}

function close() {
  if (submitting.value) return
  open.value = false
}

async function submit() {
  if (!form.description.trim()) return
  submitting.value = true
  try {
    const diagnostics = includeDiagnostics.value
      ? getBugReportDiagnostics({
        viewport: typeof window !== 'undefined' ? { width: window.innerWidth, height: window.innerHeight } : null,
        user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      })
      : {}
    const result = await bugReportAPI.create({
      title: form.title,
      description: form.description,
      expected: form.expected,
      actual: form.actual,
      severity: form.severity,
      page_url: typeof window !== 'undefined' ? window.location.href : route.fullPath,
      route_path: route.fullPath,
      client_context: {
        route_name: route.name,
        route_params: route.params,
        route_query: route.query,
      },
      diagnostics,
    })
    toast.success(`问题已提交：${result.public_id}`)
    open.value = false
    resetForm()
  } catch (error: any) {
    toast.error(error?.message || '提交失败')
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick, true)
  window.addEventListener('error', onWindowError)
  window.addEventListener('unhandledrejection', onUnhandledRejection)
  installConsoleCapture()
})

onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick, true)
  window.removeEventListener('error', onWindowError)
  window.removeEventListener('unhandledrejection', onUnhandledRejection)
  if (originalConsoleError) {
    console.error = originalConsoleError
    originalConsoleError = null
  }
})
</script>

<style scoped>
.bug-report-trigger {
  position: fixed;
  right: 18px;
  bottom: calc(env(safe-area-inset-bottom, 0px) + 76px);
  z-index: 80;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid rgba(143, 183, 255, 0.3);
  border-radius: var(--radius);
  background: rgba(15, 21, 32, 0.92);
  color: var(--text-1);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 12.5px;
  font-weight: 700;
  backdrop-filter: blur(12px);
}

.bug-report-trigger:hover {
  background: var(--bg-hover);
  color: var(--text-0);
  border-color: var(--border-strong);
}

.bug-report-overlay {
  z-index: 320;
  padding: 22px;
}

.bug-report-card {
  width: min(680px, calc(100vw - 28px));
  max-height: min(760px, calc(100vh - 32px));
  display: flex;
  flex-direction: column;
  padding: 20px;
  overflow: hidden;
  background: var(--bg-0);
  box-shadow: var(--shadow-elevated);
}

.bug-report-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.bug-report-title {
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 750;
  color: var(--text-0);
}

.bug-report-desc {
  margin-top: 4px;
  color: var(--text-2);
  font-size: 13px;
}

.bug-report-form {
  display: flex;
  flex-direction: column;
  gap: 13px;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.field-label {
  color: var(--text-2);
  font-size: 12px;
  font-weight: 700;
}

.required {
  color: var(--warning);
}

.field-row.compact {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}

.bug-report-check {
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--text-2);
  font-size: 13px;
}

.bug-report-check input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}

.bug-report-context {
  display: grid;
  gap: 7px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: rgba(8, 12, 18, 0.58);
}

.context-line {
  display: grid;
  grid-template-columns: 54px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
  font-size: 12px;
}

.context-line span {
  color: var(--text-3);
}

.context-line strong {
  color: var(--text-1);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bug-report-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 5px;
}

@media (max-width: 680px) {
  .bug-report-trigger {
    right: 12px;
    bottom: calc(env(safe-area-inset-bottom, 0px) + 72px);
  }

  .bug-report-trigger span {
    display: none;
  }

  .field-row.compact {
    grid-template-columns: 1fr;
  }

  .bug-report-card {
    padding: 16px;
  }
}
</style>
