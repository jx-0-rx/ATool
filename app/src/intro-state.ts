import fs from "node:fs"
import path from "node:path"
import { defaultConfigPath } from "./mode.ts"

export const INTRO_STATE_FILE = "antigravity-intro.json"

export interface IntroState {
  readonly version: 1
  readonly lastShownVersion?: string
  readonly shownAt?: number
}

export interface IntroStateOptions {
  readonly stateFile?: string
  readonly env?: NodeJS.ProcessEnv
}

/**
 * The welcome intro is shown automatically once after each install/update of
 * a version and has no manual command, palette entry or shortcut.
 */
export function resolveIntroStateFile(options: IntroStateOptions = {}): string {
  const env = options.env ?? process.env
  const override = options.stateFile?.trim() || env.ATOOL_INTRO_STATE_FILE?.trim()
  if (override) return path.resolve(override)
  return path.join(path.dirname(defaultConfigPath()), INTRO_STATE_FILE)
}

export function readIntroState(options: IntroStateOptions = {}): IntroState {
  const file = resolveIntroStateFile(options)
  try {
    const raw = fs.readFileSync(file, "utf8")
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        version: 1,
        ...(typeof parsed.lastShownVersion === "string" && parsed.lastShownVersion.trim()
          ? { lastShownVersion: parsed.lastShownVersion.trim() }
          : {}),
        ...(typeof parsed.shownAt === "number" && Number.isFinite(parsed.shownAt) ? { shownAt: parsed.shownAt } : {}),
      }
    }
  } catch {}
  return { version: 1 }
}

export function shouldShowIntro(version: string, options: IntroStateOptions = {}): boolean {
  const value = String(version || "").trim()
  if (!value) return false
  return readIntroState(options).lastShownVersion !== value
}

export function markIntroShown(version: string, options: IntroStateOptions = {}): IntroState {
  const value = String(version || "").trim()
  const state: IntroState = {
    version: 1,
    ...(value ? { lastShownVersion: value } : {}),
    shownAt: Date.now(),
  }
  const file = resolveIntroStateFile(options)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8")
  } catch {}
  return state
}

export function clearIntroState(options: IntroStateOptions = {}): void {
  try {
    fs.rmSync(resolveIntroStateFile(options), { force: true })
  } catch {}
}
