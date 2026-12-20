import { Plugin } from "@opencode/plugin/tui"
import { normalizeTransport, type AntigravityTransport } from "./mode.ts"
import { AntigravityRpc } from "./rpc.ts"
import { buildUsageMessage, type UsageMessageOptions } from "./usage-format.ts"

function transportLabel(transport: string): string {
  return transport === "direct" ? "Direct (OpenCode harness)" : "ACP (agy acp, fallback)"
}

export default Plugin.define({
  id: "antigravity-local.tui",
  setup(context) {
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

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "antigravity.mode",
          title: "Antigravity: switch mode (Direct / ACP)",
          description:
            "Switch between Direct (OpenCode harness) and ACP (`agy acp`) execution. Accepts `/agy-mode direct` or `/agy-mode acp`.",
          group: "Antigravity",
          bind: "<leader>d",
          palette: true,
          slash: { name: "agy-mode", aliases: ["antigravity-mode"], arguments: true },
          run: (input) => switchMode(input),
        },
        {
          id: "antigravity.usage",
          title: "Antigravity: view quota, context and cache",
          description:
            "Show weekly Antigravity quota plus per-session context, cache, tokens and equivalent API cost.",
          group: "Antigravity",
          bind: "<leader>v",
          palette: true,
          slash: { name: "agy-usage", aliases: ["antigravity-usage"] },
          run: () => showUsage("Antigravity - quota and usage"),
        },
        {
          id: "antigravity.stats",
          title: "Antigravity: session usage and cache",
          description: "Show recent turn usage, cache and equivalent API cost for recorded sessions.",
          group: "Antigravity",
          bind: "<leader>shift+v",
          palette: true,
          slash: { name: "agy-stats", aliases: ["antigravity-stats"] },
          run: () =>
            showUsage(
              "Antigravity - session usage and cache",
              { includeQuota: false },
              "No session usage recorded yet. Run a turn through the Antigravity provider first.",
            ),
        },
        {
          id: "antigravity.status",
          title: "Antigravity: provider status",
          description: "Show the active transport, model count, agy binary and last provider error.",
          group: "Antigravity",
          bind: "<leader>shift+s",
          palette: true,
          slash: { name: "agy-status", aliases: ["antigravity-status"] },
          run: () => showStatus(),
        },
        {
          id: "antigravity.reload",
          title: "Antigravity: reload model catalog",
          description:
            "Re-discover models from `agy acp` and refresh limits, modalities and variant IDs from the Antigravity agent.",
          group: "Antigravity",
          bind: "<leader>shift+r",
          palette: true,
          slash: { name: "agy-reload", aliases: ["antigravity-reload", "agy-models"] },
          run: () => reloadModels(),
        },
      ],
    }))
  },
})
