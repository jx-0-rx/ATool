// Waits for OpenCode to finish loading its plugins before its models are read.

const CATALOG = /^\/api\/(?:provider|model)(?:[/?]|$)/

/**
 * OpenCode loads plugins on the first request, and until then it answers with empty or
 * partial provider and model lists. Its plugin list stays empty while that happens.
 * Servers without that list are not waited for.
 */
export async function openCodeReady(service, pathname, { timeoutMs = 20_000 } = {}) {
  if (!CATALOG.test(pathname)) return
  const headers = { Authorization: `Basic ${Buffer.from(`opencode:${service.password}`, "utf8").toString("base64")}` }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${service.url}/api/plugin`, { headers, signal: AbortSignal.timeout(5_000) })
      const plugins = response.ok ? (await response.json())?.data : undefined
      if (!Array.isArray(plugins) || plugins.length > 0) return
    } catch {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}
