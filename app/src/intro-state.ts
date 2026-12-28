import fs from "node:fs"
import path from "node:path"
import { defaultConfigPath } from "./mode.ts"

export const INTRO_STATE_FILE = "antigravity-intro.json"

export interface IntroState {
  readonly version: 1
  readonly shown?: boolean
  readonly shownVersion?: string
  readonly shownAt?: number
  /** Older state files recorded the version instead of `shown: true`. */
  readonly lastShownVersion?: string
}

export interface IntroStateOptions {
  readonly stateFile?: string
  readonly env?: NodeJS.ProcessEnv
}

/**
 * The welcome intro is shown automatically once, ever, per user profile:
 * reinstalling, updating or switching between OpenCode CLI/App does not show
 * it again. `/atool-intro` opens it manually whenever wanted.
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
      const shown =
        parsed.shown === true ||
        (typeof parsed.lastShownVersion === "string" && parsed.lastShownVersion.trim().length > 0)
      return {
        version: 1,
        shown,
        ...(typeof parsed.shownVersion === "string" && parsed.shownVersion.trim()
          ? { shownVersion: parsed.shownVersion.trim() }
          : {}),
        ...(typeof parsed.lastShownVersion === "string" && parsed.lastShownVersion.trim()
          ? { lastShownVersion: parsed.lastShownVersion.trim() }
          : {}),
        ...(typeof parsed.shownAt === "number" && Number.isFinite(parsed.shownAt) ? { shownAt: parsed.shownAt } : {}),
      }
    }
  } catch {}
  return { version: 1, shown: false }
}

export function shouldShowIntro(_version = "", options: IntroStateOptions = {}): boolean {
  return readIntroState(options).shown !== true
}

export function markIntroShown(version = "", options: IntroStateOptions = {}): IntroState {
  const value = String(version || "").trim()
  const state: IntroState = {
    version: 1,
    shown: true,
    ...(value ? { shownVersion: value } : {}),
    shownAt: Date.now(),
  }
  const file = resolveIntroStateFile(options)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8")
  } catch {}
  return state
}
