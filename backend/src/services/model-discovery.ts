import { joinProviderUrl } from './adapters/url.js'
import { getProviderProfile } from './adapters/profiles'
import { bearerHeaders, normalizeOpenAIModelList } from './adapters/profiles/helpers'

interface FetchProviderModelsParams {
  protocol: string
  baseUrl: string
  apiKey?: string
  queryEndpoint?: string
  serviceType?: string
}

interface FetchProviderModelsResult {
  models: string[]
  queryUrl: string
  method: string
}

function buildModelQuery(params: FetchProviderModelsParams) {
  const protocol = String(params.protocol || '').trim().toLowerCase()
  const serviceType = String(params.serviceType || '').trim().toLowerCase()
  const queryEndpoint = String(params.queryEndpoint || '').trim()

  if (queryEndpoint) {
    const queryUrl = queryEndpoint.startsWith('http://') || queryEndpoint.startsWith('https://')
      ? queryEndpoint
      : joinProviderUrl(params.baseUrl, '', queryEndpoint)
    return { queryUrl, method: 'GET', headers: bearerHeaders(params.apiKey), protocol, serviceType }
  }

  const profile = getProviderProfile(protocol)
  if (profile?.buildModelQuery) {
    return profile.buildModelQuery({
      serviceType,
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
    })
  }

  throw new Error(`当前协议「${protocol || 'unknown'}」暂不支持自动抓取模型列表`)
}

function normalizeModelList(protocol: string, payload: any, serviceType: string) {
  return getProviderProfile(protocol)?.normalizeModelList?.(payload, serviceType)
    || normalizeOpenAIModelList(payload)
}

function getFallbackModels(protocol: string, serviceType: string) {
  return getProviderProfile(protocol)?.fallbackModels?.[serviceType as 'text' | 'image' | 'video' | 'audio'] || []
}

function parseProviderError(rawText: string, fallback: string) {
  try {
    const payload = JSON.parse(rawText || '{}')
    return String(
      payload?.error?.message
      || payload?.error?.code
      || payload?.message
      || payload?.msg
      || payload?.code
      || fallback,
    )
  } catch {
    return rawText.slice(0, 240) || fallback
  }
}

export async function fetchProviderModels(params: FetchProviderModelsParams): Promise<FetchProviderModelsResult> {
  const query = buildModelQuery(params)
  let resp: Response
  try {
    resp = await fetch(query.queryUrl, {
      method: query.method,
      headers: query.headers,
      body: 'body' in query && query.body ? JSON.stringify(query.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error: any) {
    const message = String(error?.message || '')
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || message.toLowerCase().includes('timeout')) {
      throw new Error('模型列表拉取超时：服务商长时间未响应，请检查 Base URL、模型列表地址或 API Key。')
    }
    throw new Error(`模型列表请求失败：${message || '无法连接服务商'}`)
  }

  const rawText = await resp.text()
  if (!resp.ok) {
    throw new Error(`模型列表拉取失败（${resp.status}）：${parseProviderError(rawText, resp.statusText)}`)
  }

  let payload: any
  try {
    payload = rawText ? JSON.parse(rawText) : {}
  } catch {
    throw new Error('模型列表接口未返回有效 JSON')
  }

  let models = Array.from(new Set<string>(normalizeModelList(query.protocol, payload, query.serviceType) as string[]))
  if (query.protocol !== 'volcengine') {
    models = models.sort((a: string, b: string) => a.localeCompare(b))
  }
  if (!models.length) models = [...getFallbackModels(query.protocol, query.serviceType)]
  if (!models.length) {
    throw new Error('模型列表接口已响应，但没有解析到可用模型。若这是第三方中转，请检查模型列表地址是否正确，或先手动填写模型名。')
  }

  return {
    models,
    queryUrl: query.queryUrl,
    method: query.method,
  }
}
