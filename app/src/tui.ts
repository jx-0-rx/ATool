import { Plugin } from "@opencode/plugin/tui"
import { AntigravityRpc } from "./rpc.ts"
import { buildUsageMessage } from "./usage-format.ts"

function transportLabel(transport: string): string {
  return transport === "direct" ? "Directo (harness de OpenCode)" : "ACP (agy acp)"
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
            message: "No se pudo leer la cuota ni el uso. Iniciaste sesion con `agy login`?",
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
          title: "Antigravity - modo de ejecución",
          placeholder: "Elige cómo se ejecutan los turnos",
          current,
          options: [
            {
              title: "Directo (harness de OpenCode)",
              value: "direct",
              description:
                "OpenCode controla contexto, herramientas, planes, compactación y uso exacto. Antigravity solo aporta el modelo (requiere sesión de `agy`).",
            },
            {
              title: "ACP (agy acp, respaldo)",
              value: "acp",
              description:
                "Antigravity ejecuta su agente nativo con sus herramientas y contexto propios. Se conserva como respaldo y para comparar.",
            },
          ],
        })
        if (!choice) return
        if (choice === current) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `Ya está activo el modo ${transportLabel(current)}.`,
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
              ? "Modo directo activo: OpenCode gestiona el harness y Antigravity solo el modelo."
              : "Modo ACP activo: `agy acp` vuelve a gestionar el agente y sus herramientas.",
          variant: "success",
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `No se pudo cambiar el modo: ${error instanceof Error ? error.message : String(error)}`,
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
          title: "Antigravity: cambiar modo (Directo / ACP)",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-mode", aliases: ["antigravity-mode"] },
          run: () => switchMode(),
        },
        {
          id: "antigravity.usage",
          title: "Antigravity: ver cuota, contexto y cache",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-usage", aliases: ["antigravity-usage"] },
          run: () => showUsage("Antigravity - cuota y uso"),
        },
        {
          id: "antigravity.stats",
          title: "Antigravity: uso y cache de sesion",
          group: "Antigravity",
          palette: true,
          slash: { name: "agy-stats", aliases: ["antigravity-stats"] },
          run: () => showUsage("Antigravity - uso y cache"),
        },
      ],
    }))
  },
})
