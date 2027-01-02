// Syncs Antigravity's model catalog through the official `agy acp` runtime and
// writes the same file the OpenCode plugin writes. Used by the local gateway and
// agent connectors when OpenCode has not synced it yet. No model quota is used.
import { discoverModels } from "../src/acp.ts"
import { enrichCatalogWithAgentMetadata, loadAgentModelDetails } from "../src/model-catalog-api.ts"
import { writeCatalogMetadata } from "../src/model-meta.ts"

export { checkDirectCredential } from "../src/agy-auth.ts"

export interface AntigravityCatalogSyncResult {
  readonly models: number
  readonly tier?: string
}

export async function syncAntigravityCatalog(options: {
  readonly cwd?: string
  readonly binary?: string
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
} = {}): Promise<AntigravityCatalogSyncResult> {
  const discovered = await discoverModels({
    cwd: options.cwd ?? process.cwd(),
    ...(options.binary ? { binary: options.binary } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  })
  const details = await loadAgentModelDetails()
  const enriched = enrichCatalogWithAgentMetadata(discovered.models, details)
  writeCatalogMetadata(enriched)
  return {
    models: enriched.length,
    ...(typeof discovered.tier === "string" ? { tier: discovered.tier } : {}),
  }
}
