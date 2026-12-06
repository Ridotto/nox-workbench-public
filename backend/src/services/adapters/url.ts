export function joinProviderUrl(baseUrl: string, requiredPrefix: string, path: string) {
  const normalizedBase = (baseUrl || '').replace(/\/+$/, '')
  const normalizedPrefix = normalizeSegment(requiredPrefix)
  const normalizedPath = normalizeSegment(path)

  if (!normalizedBase) {
    return `${normalizedPrefix}${normalizedPath}`
  }

  try {
    const url = new URL(normalizedBase)
    const currentPath = url.pathname.replace(/\/+$/, '')
    const mergedPrefix = currentPath.endsWith(normalizedPrefix)
      ? currentPath
      : `${currentPath}${normalizedPrefix}`

    url.pathname = `${mergedPrefix}${normalizedPath}`.replace(/\/{2,}/g, '/')
    return url.toString()
  } catch {
    const basePath = normalizedBase.endsWith(normalizedPrefix)
      ? normalizedBase
      : `${normalizedBase}${normalizedPrefix}`
    return `${basePath}${normalizedPath}`
  }
}

function normalizeSegment(segment: string) {
  if (!segment) return ''
  return segment.startsWith('/') ? segment : `/${segment}`
}

export const ALLOWED_DOWNLOAD_HOSTS: readonly string[] = [
  'aliyuncs.com',
  'aliyun.com',
  'volces.com',
  'openai.com',
  'openai.azure.com',
  'googleapis.com',
  'generativelanguage.googleapis.com',
  'minimax.io',
  'minimaxi.com',
  'vidu.studio',
  'chatfire.site',
  'chatfire.cn',
  'cool.tv',
] as const

export function isAllowedDownloadHost(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '')
  if (!host) return false
  const configuredHosts = String(process.env.DOWNLOAD_HOST_ALLOWLIST || '')
    .split(',')
    .map(item => item.trim().toLowerCase().replace(/^\.+|\.+$/g, ''))
    .filter(Boolean)
  return [...ALLOWED_DOWNLOAD_HOSTS, ...configuredHosts]
    .some(suffix => host === suffix || host.endsWith(`.${suffix}`))
}
