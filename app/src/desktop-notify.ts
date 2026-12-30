import { spawn } from "node:child_process"
import { resolvePowerShell } from "./runtime.ts"

function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
}

/**
 * Best-effort desktop warning shown while another application owns the
 * screen. Antigravity does not expose an injection point for its own UI, so
 * this uses the operating system's notification surface instead.
 */
export function showDesktopNotification(title: string, message: string): boolean {
  if (process.env.ATOOL_DISABLE_DESKTOP_NOTIFY === "1") return false
  const safeTitle = String(title || "Antigravity").slice(0, 80)
  const safeMessage = String(message || "").slice(0, 400)
  try {
    if (process.platform === "win32") {
      const powershell = resolvePowerShell() ?? "powershell.exe"
      const script = [
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -AssemblyName System.Drawing",
        "$n = New-Object System.Windows.Forms.NotifyIcon",
        "$n.Icon = [System.Drawing.SystemIcons]::Warning",
        "$n.BalloonTipTitle = $env:ATOOL_NOTIFY_TITLE",
        "$n.BalloonTipText = $env:ATOOL_NOTIFY_MESSAGE",
        "$n.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning",
        "$n.Visible = $true",
        "$n.ShowBalloonTip(8000)",
        "Start-Sleep -Seconds 9",
        "$n.Dispose()",
      ].join("; ")
      const child = spawn(
        powershell,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
        {
          env: { ...process.env, ATOOL_NOTIFY_TITLE: safeTitle, ATOOL_NOTIFY_MESSAGE: safeMessage },
          windowsHide: true,
          stdio: "ignore",
          detached: true,
        },
      )
      child.on("error", () => {})
      child.unref()
      return true
    }
    if (process.platform === "darwin") {
      const script = `display notification ${appleScriptString(safeMessage)} with title ${appleScriptString(safeTitle)}`
      const child = spawn("osascript", ["-e", script], { stdio: "ignore", detached: true })
      child.on("error", () => {})
      child.unref()
      return true
    }
    const child = spawn("notify-send", ["-a", "Antigravity", "--", safeTitle, safeMessage], {
      stdio: "ignore",
      detached: true,
    })
    child.on("error", () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}
