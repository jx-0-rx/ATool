import { Plugin } from "@opencode/plugin/tui"
import { normalizeTransport, type AntigravityTransport } from "./mode.ts"
import { AntigravityRpc } from "./rpc.ts"
import { buildUsageMessage, type UsageMessageOptions } from "./usage-format.ts"
import {
  checkForUpdateCached,
  markUpdateNotified,
  resolveCurrentVersion,
  wasUpdateNotified,
} from "./update.ts"
import { resolveTuiOptions, TUI_COMMAND_DEFAULTS, type TuiCommandKey } from "./tui-options.ts"

function transportLabel(transport: string): string {
  return transport === "direct" ? "Direct (OpenCode harness)" : "ACP (agy acp, fallback)"
}

function updateNotes(notes: string | undefined): string {
  const text = typeof notes === "string" ? notes.trim() : ""
  if (!text) return ""
  return text.length > 1200 ? `${text.slice(0, 1197)}...` : text
}

function currentVersionLabel(): string {
  try {
    return resolveCurrentVersion()
  } catch {
    return "?"
  }
}

export default Plugin.define({
  id: "antigravity-local.tui",
  setup(context) {
    const tuiOptions = resolveTuiOptions((context.options as any)?.tui)
    const notifyAvailableUpdate = async () => {
      if (!tuiOptions.enabled || !tuiOptions.updateNotifications) return
      if (process.env.ATOOL_DISABLE_UPDATE_CHECK === "1") return
      try {
        const result = await checkForUpdateCached()
        if (!result.updateAvailable || wasUpdateNotified(result.latestVersion)) return
        markUpdateNotified(result.latestVersion)
        context.ui.toast.show({
          title: "Antigravity",
          message: `ATool v${result.latestVersion} is available (current v${result.currentVersion}). Run /agy-update to install.`,
          variant: "info",
          duration: 8000,
        })
      } catch {}
    }

    const runUpdate = async (input?: string) => {
      const raw = typeof input === "string" ? input.trim().toLowerCase() : ""
      if (raw && raw !== "check" && raw !== "install") {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Unknown update option "${raw}". Use /agy-update, /agy-update check or /agy-update install.`,
          variant: "warning",
        })
        return
      }
      try {
        const client = context.client as any
        const check = await client.rpc(AntigravityRpc).checkUpdate({})
        const current = String(check?.currentVersion ?? currentVersionLabel())
        const latest = String(check?.latestVersion ?? current)
        if (!check?.updateAvailable) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool is up to date (v${current}).`,
            variant: "success",
          })
          return
        }
        const lines = [`ATool v${latest} is available (current v${current}).`]
        if (check.releaseName) lines.push(String(check.releaseName))
        if (check.releaseUrl) lines.push(String(check.releaseUrl))
        const notes = updateNotes(check.notes)
        if (notes) lines.push("", notes)
        if (raw === "check") {
          lines.push("", "Run /agy-update or /agy-update install to update.")
          await context.ui.dialog.alert({ title: "Antigravity - ATool update", message: lines.join("\n") })
          return
        }
        if (raw !== "install") {
          const confirmed = await context.ui.dialog.confirm({
            title: "Antigravity - ATool update available",
            message: `${lines.join("\n")}\n\nThe update is verified against its SHA-256 checksum and OpenCode will need to be reloaded afterwards.`,
            label: { confirm: "Update ATool", cancel: "Later" },
          })
          if (!confirmed) return
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: `Downloading and installing ATool v${latest}...`,
          variant: "info",
        })
        const result = await client.rpc(AntigravityRpc).installUpdate({})
        if (!result?.updated) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool is already up to date (v${result?.installedVersion ?? current}).`,
            variant: "info",
          })
          return
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: `ATool updated to v${result.installedVersion}. Restart OpenCode (or run "opencode reload") to apply it.`,
          variant: "success",
          duration: 10000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not update ATool: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }
    const showUsage = async (
      title: string,
      options: UsageMessageOptions = {},
      emptyMessage = "Could not read quota or usage. Did you sign in with `agy login`?",
    ) => {
      try {
        const client = context.client as any
        const includeQuota = options.includeQuota !== false
        const usage = await client.rpc(AntigravityRpc).usage({ includeQuota })
        const message = buildUsageMessage(usage, options)
        if (!message) {
          context.ui.toast.show({
            title: "Antigravity",
            message: emptyMessage,
            variant: "warning",
          })
          return
        }
        await context.ui.dialog.alert({ title, message })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Error: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const showStatus = async () => {
      try {
        const client = context.client as any
        const status = await client.rpc(AntigravityRpc).status({})
        const active: AntigravityTransport = status?.transport === "acp" ? "acp" : "direct"
        const lines = [
          `ATool: v${currentVersionLabel()}`,
          `Transport: ${transportLabel(active)}`,
          `Connected: ${status?.connected ? "yes" : "no"}`,
          `Models: ${typeof status?.modelCount === "number" ? status.modelCount : "?"}`,
          `agy binary: ${status?.binary || "?"}`,
        ]
        if (status?.lastError) lines.push(`Last error: ${status.lastError}`)
        await context.ui.dialog.alert({ title: "Antigravity - provider status", message: lines.join("\n") })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not read provider status: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const reloadModels = async () => {
      try {
        context.ui.toast.show({
          title: "Antigravity",
          message: "Reloading the model catalog from agy acp...",
          variant: "info",
        })
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).reloadModels({})
        const count = typeof result?.modelCount === "number" ? result.modelCount : 0
        context.ui.toast.show({
          title: "Antigravity",
          message: `Model catalog reloaded (${count} model${count === 1 ? "" : "s"}).`,
          variant: "success",
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not reload models: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const applyMode = async (choice: AntigravityTransport, current?: AntigravityTransport) => {
      const client = context.client as any
      const activeCurrent =
        current ?? ((await client.rpc(AntigravityRpc).mode({}))?.transport === "acp" ? "acp" : "direct")
      if (choice === activeCurrent) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `The ${transportLabel(activeCurrent)} mode is already active.`,
          variant: "info",
        })
        return
      }
      const result = await client.rpc(AntigravityRpc).setMode({ transport: choice })
      const active: AntigravityTransport =
        result?.transport === "direct" ? "direct" : result?.transport === "acp" ? "acp" : choice
      context.ui.toast.show({
        title: "Antigravity",
        message:
          active === "direct"
            ? "Direct mode active: OpenCode manages the harness and Antigravity only provides the model."
            : "ACP mode active: `agy acp` manages the agent and its tools again.",
        variant: "success",
      })
    }

    const switchMode = async (input?: string) => {
      try {
        const raw = typeof input === "string" ? input.trim() : ""
        if (raw) {
          const requested = normalizeTransport(raw)
          if (!requested) {
            context.ui.toast.show({
              title: "Antigravity",
              message: `Unknown mode "${raw}". Use "direct" or "acp".`,
              variant: "warning",
            })
            return
          }
          await applyMode(requested)
          return
        }
        const client = context.client as any
        const currentStatus = await client.rpc(AntigravityRpc).mode({})
        const current: AntigravityTransport = currentStatus?.transport === "direct" ? "direct" : "acp"
        const choice = await context.ui.dialog.select<AntigravityTransport>({
          title: "Antigravity - execution mode",
          placeholder: "Choose how turns are executed",
          current,
          options: [
            {
              title: "Direct (OpenCode harness)",
              value: "direct",
              description:
                "OpenCode controls context, tools, plans, compaction, and exact usage. Antigravity only provides the model (requires an `agy` session).",
            },
            {
              title: "ACP (agy acp, fallback)",
              value: "acp",
              description:
                "Antigravity runs its native agent with its own tools and context. Kept as a fallback and for comparison.",
            },
          ],
        })
        if (!choice) return
        await applyMode(choice, current)
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not switch mode: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const tuiCommand = (
      key: TuiCommandKey,
      base: {
        readonly title: string
        readonly description: string
        readonly group: string
        readonly slash?: { readonly name: string; readonly aliases?: string[]; readonly arguments?: true }
        readonly run: (input?: string) => void | false | Promise<void>
      },
    ) => {
      const settings = tuiOptions.commands[key]
      if (!settings.enabled) return undefined
      const { slash, ...rest } = base
      return {
        ...rest,
        id: TUI_COMMAND_DEFAULTS[key].id,
        bind: settings.bind,
        ...(settings.palette ? { palette: true as const } : {}),
        ...(settings.slash && slash ? { slash } : {}),
      }
    }
    const tuiCommands = [
      tuiCommand("mode", {
        title: "Antigravity: switch mode (Direct / ACP)",
        description:
          "Switch between Direct (OpenCode harness) and ACP (`agy acp`) execution. Accepts `/agy-mode direct` or `/agy-mode acp`.",
        group: "Antigravity",
        slash: { name: "agy-mode", aliases: ["antigravity-mode"], arguments: true },
        run: (input?: string) => switchMode(input),
      }),
      tuiCommand("usage", {
        title: "Antigravity: view quota, context and cache",
        description:
          "Show weekly Antigravity quota plus per-session context, cache, tokens and equivalent API cost.",
        group: "Antigravity",
        slash: { name: "agy-usage", aliases: ["antigravity-usage"] },
        run: () => showUsage("Antigravity - quota and usage"),
      }),
      tuiCommand("stats", {
        title: "Antigravity: session usage and cache",
        description: "Show recent turn usage, cache and equivalent API cost for recorded sessions.",
        group: "Antigravity",
        slash: { name: "agy-stats", aliases: ["antigravity-stats"] },
        run: () =>
          showUsage(
            "Antigravity - session usage and cache",
            { includeQuota: false },
            "No session usage recorded yet. Run a turn through the Antigravity provider first.",
          ),
      }),
      tuiCommand("status", {
        title: "Antigravity: provider status",
        description: "Show the active transport, model count, agy binary and last provider error.",
        group: "Antigravity",
        slash: { name: "agy-status", aliases: ["antigravity-status"] },
        run: () => showStatus(),
      }),
      tuiCommand("reload", {
        title: "Antigravity: reload model catalog",
        description:
          "Re-discover models from `agy acp` and refresh limits, modalities and variant IDs from the Antigravity agent.",
        group: "Antigravity",
        slash: { name: "agy-reload", aliases: ["antigravity-reload", "agy-models"] },
        run: () => reloadModels(),
      }),
      tuiCommand("update", {
        title: "Antigravity: check for ATool updates",
        description:
          "Check GitHub for a newer ATool release and install it after confirmation. Accepts `check` or `install`.",
        group: "Antigravity",
        slash: { name: "agy-update", aliases: ["antigravity-update"], arguments: true },
        run: (input?: string) => runUpdate(input),
      }),
    ].filter((command): command is NonNullable<typeof command> => Boolean(command))

    if (tuiOptions.enabled && tuiCommands.length > 0) {
      context.keymap.layer(() => ({
        mode: "global",
        priority: 10,
        commands: tuiCommands,
      }))
    }

    void notifyAvailableUpdate()
  },
})
