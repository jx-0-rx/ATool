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
  $isRemote = $false
  if ($ArchiveUrl -match '^http://') {
    if ($env:ATOOL_ALLOW_HTTP -ne "1") {
      throw "Refusing insecure HTTP archive URL. Use HTTPS, or set ATOOL_ALLOW_HTTP=1 to allow HTTP explicitly."
    }
    $isRemote = $true
    Invoke-WebRequest -Uri $ArchiveUrl -OutFile $zipPath -UseBasicParsing
  } elseif ($ArchiveUrl -match '^https://') {
    $isRemote = $true
    Invoke-WebRequest -Uri $ArchiveUrl -OutFile $zipPath -UseBasicParsing
  } elseif (Test-Path -LiteralPath $ArchiveUrl) {
    Copy-Item -LiteralPath $ArchiveUrl -Destination $zipPath -Force
    Write-Host "Warning: installing from a local file without checksum verification." -ForegroundColor Yellow
  } else {
    throw "Unsupported or missing archive URL: $ArchiveUrl"
  }

  if ($isRemote) {
    $skipChecksum = $env:ATOOL_SKIP_CHECKSUM -eq "1"
    $checksumUrl = $env:ATOOL_CHECKSUM_URL
    if (-not $checksumUrl) {
      try {
        $head = Invoke-WebRequest -Uri $ArchiveUrl -Method Head -UseBasicParsing -MaximumRedirection 5
        $finalUrl = $head.BaseResponse.ResponseUri.AbsoluteUri
        if ($finalUrl -match '/download/([^/]+)/') {
          $tag = $Matches[1]
          $checksumUrl = ($finalUrl -replace '/[^/]+$', '') + "/ATool-$tag.sha256"
        }
      } catch {}
    }
    if ($checksumUrl) {
      try {
        $checksumText = (Invoke-WebRequest -Uri $checksumUrl -UseBasicParsing).Content
        $entry = ($checksumText -split "\r?\n" | Where-Object { $_ -match '(?i)\bATool\.zip\s*$' } | Select-Object -First 1)
        $expected = if ($entry) { (($entry -split '\s+')[0]).Trim().ToLowerInvariant() } else { "" }
        if (-not $expected) { throw "Checksum file has no entry for ATool.zip: $checksumUrl" }
        $actual = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $expected) { throw "SHA-256 mismatch for ATool.zip (expected $expected, got $actual). Refusing to install." }
        Write-Host "Verified SHA-256 checksum for ATool.zip."
      } catch {
        if (-not $skipChecksum) { throw "Could not verify the archive checksum ($checksumUrl): $($_.Exception.Message). Set ATOOL_SKIP_CHECKSUM=1 to install unverified." }
        Write-Host "Warning: checksum verification skipped (ATOOL_SKIP_CHECKSUM=1)." -ForegroundColor Yellow
      }
    } elseif ($skipChecksum) {
      Write-Host "Warning: checksum verification skipped (ATOOL_SKIP_CHECKSUM=1)." -ForegroundColor Yellow
    } else {
      throw "Could not determine the checksum URL for $ArchiveUrl. Set ATOOL_CHECKSUM_URL to the ATool-<tag>.sha256 asset, or ATOOL_SKIP_CHECKSUM=1 to install unverified."
    }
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
