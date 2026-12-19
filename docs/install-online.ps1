$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$ArchiveUrl = if ($env:ATOOL_ARCHIVE_URL) { $env:ATOOL_ARCHIVE_URL } else { "https://github.com/jx-0-rx/ATool/releases/latest/download/ATool.zip" }
$ConfigDir = if ($env:ATOOL_CONFIG_DIR) { $env:ATOOL_CONFIG_DIR } else { Join-Path $env:USERPROFILE ".config\opencode" }
$NoReload = $env:ATOOL_NO_RELOAD -eq "1"

Write-Host "== ATool online installer ==" -ForegroundColor Cyan
Write-Host "Archive: $ArchiveUrl"
Write-Host "Config:  $ConfigDir"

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
  $installScript = Join-Path $extractDir "install.ps1"
  if (-not (Test-Path -LiteralPath $installScript)) {
    throw "install.ps1 was not found inside the archive. Expected the complete ATool.zip release asset."
  }

  $installParams = @{ ConfigDir = $ConfigDir }
  if ($NoReload) { $installParams.NoReload = $true }
  & $installScript @installParams
  if (-not $?) {
    throw "ATool install.ps1 reported an error."
  }
} finally {
  try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue } catch {}
}
