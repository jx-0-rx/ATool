[CmdletBinding()]
param(
  [string]$ConfigDir = "",
  [ValidateSet("direct", "acp")]
  [string]$Transport = "",
  [switch]$NoReload
)

$ErrorActionPreference = "Stop"
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "ATool requires Node.js 18 or newer. Install Node.js from https://nodejs.org/ and try again."
}

$installer = Join-Path $PSScriptRoot "install.mjs"
$nodeArgs = @($installer, "install")
if ($ConfigDir) { $nodeArgs += @("--config-dir", $ConfigDir) }
if ($Transport) { $nodeArgs += @("--transport", $Transport) }
if ($NoReload) { $nodeArgs += "--no-reload" }

& $nodeCmd.Source @nodeArgs
exit $LASTEXITCODE
