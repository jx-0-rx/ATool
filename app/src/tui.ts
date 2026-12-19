import { Plugin } from "@opencode/plugin/tui"
import { AntigravityRpc } from "./rpc.ts"
import { buildUsageMessage } from "./usage-format.ts"

function transportLabel(transport: string): string {
  return transport === "direct" ? "Direct (OpenCode harness)" : "ACP (agy acp, fallback)"
}

export default Plugin.define({
  id: "antigravity-local.tui",
  setup(context) {
    const showUsage = async (title: string) => {
      try {
        const client = context.client as any
        const usage = await client.rpc(AntigravityRpc).usage({})
        const message = buildUsageMessage(usage)
        if (!message) {
          context.ui.toast.show({
            title: "Antigravity",
            message: "Could not read quota or usage. Did you sign in with `agy login`?",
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

    const switchMode = async () => {
      try {
        const client = context.client as any
        const currentStatus = await client.rpc(AntigravityRpc).mode({})
        const current: "acp" | "direct" = currentStatus?.transport === "direct" ? "direct" : "acp"
        const choice = await context.ui.dialog.select<"acp" | "direct">({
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
        if (choice === current) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `The ${transportLabel(current)} mode is already active.`,
            variant: "info",
          })
          return
        }
        const result = await client.rpc(AntigravityRpc).setMode({ transport: choice })
        const active: "acp" | "direct" =
          result?.transport === "direct" ? "direct" : result?.transport === "acp" ? "acp" : choice
        context.ui.toast.show({
          title: "Antigravity",
          message:
            active === "direct"
              ? "Direct mode active: OpenCode manages the harness and Antigravity only provides the model."
              : "ACP mode active: `agy acp` manages the agent and its tools again.",
          variant: "success",
        })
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
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-mode", aliases: ["antigravity-mode"] },
          run: () => switchMode(),
        },
        {
          id: "antigravity.usage",
          title: "Antigravity: view quota, context and cache",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-usage", aliases: ["antigravity-usage"] },
          run: () => showUsage("Antigravity - quota and usage"),
        },
        {
          id: "antigravity.stats",
          title: "Antigravity: session usage and cache",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-stats", aliases: ["antigravity-stats"] },
          run: () => showUsage("Antigravity - session usage and cache"),
        },
      ],
    }))
  },
})
