$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$ArchiveUrl = if ($env:ATOOL_ARCHIVE_URL) { $env:ATOOL_ARCHIVE_URL } else { "https://github.com/jx-0-rx/ATool/releases/latest/download/ATool.zip" }
$NoReload = $env:ATOOL_NO_RELOAD -eq "1"

Write-Host "== ATool online installer ==" -ForegroundColor Cyan
Write-Host "Archive: $ArchiveUrl"

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "ATool requires Node.js 18 or newer. Install Node.js from https://nodejs.org/ and re-run this command."
}
$nodeVersion = & $nodeCmd.Source -p "process.versions.node" 2>$null
$nodeMajor = 0
[void][int]::TryParse((($nodeVersion -as [string]) -split '\.')[0], [ref]$nodeMajor)
if ($nodeMajor -lt 18) {
  throw "ATool requires Node.js 18 or newer (found $(if ($nodeVersion) { "v$nodeVersion" } else { 'unknown' })). Install Node.js from https://nodejs.org/ and re-run this command."
}

$work = Join-Path ([System.IO.Path]::GetTempPath()) ("ATool-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work -Force | Out-Null
try {
  $zipPath = Join-Path $work "ATool.zip"
  if ($ArchiveUrl -match '^https?://') {
    Invoke-WebRequest -Uri $ArchiveUrl -OutFile $zipPath -UseBasicParsing
  } elseif (Test-Path -LiteralPath $ArchiveUrl) {
    Copy-Item -LiteralPath $ArchiveUrl -Destination $zipPath -Force
  } else {
    throw "Unsupported or missing archive URL: $ArchiveUrl"
  }

  $extractDir = Join-Path $work "extracted"
  Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force
  $installer = Join-Path $extractDir "install.mjs"
  if (-not (Test-Path -LiteralPath $installer)) {
    throw "install.mjs was not found inside the archive. Expected the complete ATool.zip release asset."
  }

  $nodeArgs = @($installer, "install")
  if ($env:ATOOL_CONFIG_DIR) { $nodeArgs += @("--config-dir", $env:ATOOL_CONFIG_DIR) }
  if ($env:ATOOL_TRANSPORT) { $nodeArgs += @("--transport", $env:ATOOL_TRANSPORT) }
  if ($env:ATOOL_NATIVE_ONLY -eq "1") { $nodeArgs += "--native-only" }
  if ($env:ATOOL_NO_CONNECT -eq "1") { $nodeArgs += "--no-connect" }
  if ($env:ATOOL_CODEX_APP -eq "1") { $nodeArgs += "--with-codex-app" }
  if ($NoReload) { $nodeArgs += "--no-reload" }
  if ($env:ATOOL_NO_CLI_LINK -eq "1") { $nodeArgs += "--no-cli-link" }
  & $nodeCmd.Source @nodeArgs
  if ($LASTEXITCODE -ne 0) {
    throw "ATool install.mjs reported an error."
  }
} finally {
  try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue } catch {}
}
