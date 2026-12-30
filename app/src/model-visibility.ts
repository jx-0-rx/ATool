import { execFile } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resolveNodeBinary } from "./runtime.ts"
import { resolveSpawnTarget } from "../scripts/windows-shim.mjs"

export type VisibilityApp = "antigravity" | "claude" | "codex"

export interface VisibleHarness {
  readonly owner: string
  readonly mode: string
  readonly promptPreserved?: boolean
  readonly toolsPreserved?: boolean
  readonly permissions?: string
  readonly reason?: string
}

export interface VisibleProvider {
  readonly id: string
  readonly name: string
  /** Runs in another harness and only returns text, without the calling app's tools. */
  readonly textOnly: boolean
  /** Harness owners used by this provider (host vs antigravity/opencode/codex/claude-code). */
  readonly harnessOwners?: readonly string[]
  readonly harnessModes?: readonly string[]
  readonly models: readonly {
    readonly id: string
    readonly name: string
    readonly protocol?: string
    readonly harness?: VisibleHarness
  }[]
}

export interface VisibilityCatalog {
  readonly apps: Readonly<
    Record<VisibilityApp, { readonly name: string; readonly limit: number | null; readonly selection: readonly string[] | null }>
  >
  readonly providers: readonly VisibleProvider[]
}

/** Providers an app can list. Codex is not offered inside Codex; Antigravity is not offered inside Antigravity. */
export function providersForApp(catalog: VisibilityCatalog, app: VisibilityApp): readonly VisibleProvider[] {
  if (app === "codex") return catalog.providers.filter((provider) => provider.id !== "codex")
  if (app === "antigravity") return catalog.providers.filter((provider) => provider.id !== "antigravity")
  return catalog.providers
}

/** Expands a saved selection (model IDs and `provider/*`) into model IDs. */
export function expandSelection(providers: readonly VisibleProvider[], selection: readonly string[] | null): Set<string> {
  const ids = new Set<string>()
  for (const provider of providers) {
    for (const model of provider.models) {
      if (!selection || selection.includes(`${provider.id}/*`) || selection.includes(model.id)) ids.add(model.id)
    }
  }
  return ids
}

/** Fully selected providers are saved as `provider/*` so their new models appear too. */
export function compactSelection(providers: readonly VisibleProvider[], ids: ReadonlySet<string>): string[] {
  return providers.flatMap((provider) => {
    const chosen = provider.models.filter((model) => ids.has(model.id)).map((model) => model.id)
    return chosen.length > 0 && chosen.length === provider.models.length ? [`${provider.id}/*`] : chosen
  })
}

function runGateway(args: readonly string[]): Promise<string> {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "opencode-gateway.mjs")
  return new Promise((resolve, reject) => {
    const nodeBinary = resolveNodeBinary() || process.execPath
    let target: { command: string; args: string[] }
    try {
      target = resolveSpawnTarget(nodeBinary, [script, ...args])
    } catch {
      target = { command: nodeBinary, args: [script, ...args] }
    }
    execFile(
      target.command,
      target.args,
      { encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr).trim().split(/\r?\n/).at(-1) || error.message))
        else resolve(String(stdout))
      },
    )
  })
}

export async function loadVisibilityCatalog(): Promise<VisibilityCatalog> {
  return JSON.parse(await runGateway(["--visible-models", "--json"]))
}

export async function saveVisibility(app: VisibilityApp, selection: readonly string[] | null): Promise<string> {
  return (await runGateway(["--app", app, "--select", selection ? selection.join(",") : "all"])).trim()
}
