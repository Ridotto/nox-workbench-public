type DiagnosticKind = 'api' | 'action' | 'console'

interface DiagnosticEvent {
  kind: DiagnosticKind
  ts: string
  [key: string]: any
}

const MAX_API_EVENTS = 30
const MAX_ACTION_EVENTS = 50
const MAX_CONSOLE_EVENTS = 50

const diagnosticState = {
  api: [] as DiagnosticEvent[],
  action: [] as DiagnosticEvent[],
  console: [] as DiagnosticEvent[],
}

function nowText() {
  return new Date().toISOString()
}

function trimString(value: string, max = 1200) {
  if (value.length <= max) return value
  const head = Math.max(80, Math.floor(max * 0.6))
  const tail = Math.max(40, max - head - 32)
  return `${value.slice(0, head)}...<trimmed>...${value.slice(-tail)}`
}

function redactLogString(value: string) {
  return value
    .replace(/\b(Bearer|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\b(?:sk|rk|ak|pk|token|key)[-_][A-Za-z0-9._~+/=-]{12,}\b/gi, '[redacted]')
    .replace(/([?&](?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|secret|password|authorization|jwt|cookie)=)[^&\s]+/gi, '$1[redacted]')
}

function isSensitiveKey(key: string) {
  return /(authorization|api[_-]?key|apikey|token|secret|password|access[_-]?token|refresh[_-]?token|jwt|cookie)/i.test(key)
}

export function sanitizeBugDiagnosticValue(value: any): any {
  if (value == null) return value
  if (typeof value === 'string') return trimString(redactLogString(value))
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.slice(0, 80).map(item => sanitizeBugDiagnosticValue(item))
  if (typeof value === 'object') {
    const out: Record<string, any> = {}
    for (const [key, raw] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? '[redacted]' : sanitizeBugDiagnosticValue(raw)
    }
    return out
  }
  return String(value)
}

function pushEvent(kind: DiagnosticKind, event: Record<string, any>, max: number) {
  const item = sanitizeBugDiagnosticValue({
    kind,
    ts: nowText(),
    ...event,
  }) as DiagnosticEvent
  diagnosticState[kind].push(item)
  if (diagnosticState[kind].length > max) {
    diagnosticState[kind].splice(0, diagnosticState[kind].length - max)
  }
}

export function recordBugReportApiEvent(event: Record<string, any>) {
  pushEvent('api', event, MAX_API_EVENTS)
}

export function recordBugReportActionEvent(event: Record<string, any>) {
  pushEvent('action', event, MAX_ACTION_EVENTS)
}

export function recordBugReportConsoleEvent(event: Record<string, any>) {
  pushEvent('console', event, MAX_CONSOLE_EVENTS)
}

export function getBugReportDiagnostics(extra: Record<string, any> = {}) {
  return sanitizeBugDiagnosticValue({
    ...extra,
    captured_at: nowText(),
    recent_api: diagnosticState.api,
    recent_actions: diagnosticState.action,
    recent_console: diagnosticState.console,
  })
}

export function resetBugReportDiagnosticsForTests() {
  diagnosticState.api.splice(0)
  diagnosticState.action.splice(0)
  diagnosticState.console.splice(0)
}
