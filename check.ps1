[CmdletBinding()]
param(
  [string]$ConfigDir = ""
)

$ErrorActionPreference = "Stop"
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "ATool requires Node.js 18 or newer. Install Node.js from https://nodejs.org/ and try again."
}

$installer = Join-Path $PSScriptRoot "install.mjs"
$nodeArgs = @($installer, "check")
if ($ConfigDir) { $nodeArgs += @("--config-dir", $ConfigDir) }

& $nodeCmd.Source @nodeArgs
exit $LASTEXITCODE
