[CmdletBinding()]
param(
  [string]$ConfigDir = (Join-Path $env:USERPROFILE ".config\opencode"),
  [switch]$NoReload
)

$ErrorActionPreference = "Stop"
$AppSource = Join-Path $PSScriptRoot "app"

function Write-Utf8NoBom([string]$Path, [string]$Text) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Text, $utf8NoBom)
}

function Remove-JsoncExtras([string]$Text) {
  $sb = New-Object System.Text.StringBuilder
  $inString = $false; $escape = $false; $lineComment = $false; $blockComment = $false
  $len = $Text.Length
  for ($i = 0; $i -lt $len; $i++) {
    $ch = $Text[$i]
    $next = [char]0
    if (($i + 1) -lt $len) { $next = $Text[$i + 1] }
    if ($lineComment) { if (($ch -eq "`n") -or ($ch -eq "`r")) { $lineComment = $false; [void]$sb.Append($ch) }; continue }
    if ($blockComment) { if (($ch -eq "*") -and ($next -eq "/")) { $blockComment = $false; $i++ }; continue }
    if ($inString) {
      [void]$sb.Append($ch)
      if ($escape) { $escape = $false } elseif ($ch -eq "\") { $escape = $true } elseif ($ch -eq '"') { $inString = $false }
      continue
    }
    if ($ch -eq '"') { $inString = $true; [void]$sb.Append($ch); continue }
    if (($ch -eq "/") -and ($next -eq "/")) { $lineComment = $true; $i++; continue }
    if (($ch -eq "/") -and ($next -eq "*")) { $blockComment = $true; $i++; continue }
    [void]$sb.Append($ch)
  }
  $clean = $sb.ToString()
  $out = New-Object System.Text.StringBuilder
  $inString = $false; $escape = $false
  $clen = $clean.Length
  for ($i = 0; $i -lt $clen; $i++) {
    $ch = $clean[$i]
    if ($inString) {
      [void]$out.Append($ch)
      if ($escape) { $escape = $false } elseif ($ch -eq "\") { $escape = $true } elseif ($ch -eq '"') { $inString = $false }
      continue
    }
    if ($ch -eq '"') { $inString = $true; [void]$out.Append($ch); continue }
    if ($ch -eq ",") {
      $j = $i + 1
      while (($j -lt $clen) -and [char]::IsWhiteSpace($clean[$j])) { $j++ }
      if (($j -lt $clen) -and (($clean[$j] -eq "}") -or ($clean[$j] -eq "]"))) { continue }
    }
    [void]$out.Append($ch)
  }
  return $out.ToString()
}

function Get-EntryPackage($entry) {
  if ($entry -is [string]) { return $entry }
  if ($entry -and ($entry.PSObject.Properties.Name -contains "package")) { return [string]$entry.package }
  return $null
}

$ConfigDir = [System.IO.Path]::GetFullPath($ConfigDir)
$ConfigPath = Join-Path $ConfigDir "opencode.json"
if ((-not (Test-Path $ConfigPath)) -and (Test-Path (Join-Path $ConfigDir "opencode.jsonc"))) {
  $ConfigPath = Join-Path $ConfigDir "opencode.jsonc"
}
$Target = Join-Path $ConfigDir "antigravity-local"

Write-Host "== ATool - Antigravity for OpenCode (provider + companion plugin) ==" -ForegroundColor Cyan

if (-not (Test-Path (Join-Path $AppSource "package.json")) -or -not (Test-Path (Join-Path $AppSource "provider\provider.mjs"))) {
  throw "App content not found in $AppSource. Extract the complete ATool.zip."
}
# 1. Read and back up existing configuration
$config = $null
$backupPath = $null
if (Test-Path $ConfigPath) {
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $backupPath = "$ConfigPath.atool-$stamp.bak"
  Copy-Item $ConfigPath $backupPath -Force
  Copy-Item $ConfigPath "$ConfigPath.atool.bak" -Force
  try {
    $raw = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    if ($raw.Trim().Length -gt 0) {
      $config = (Remove-JsoncExtras $raw) | ConvertFrom-Json
    }
  } catch {
    throw "Could not read $ConfigPath as JSON/JSONC: $($_.Exception.Message)"
  }
}
if ($null -eq $config) { $config = New-Object psobject }

# 2. Install the app into the OpenCode folder
New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
if (Test-Path $Target) { Remove-Item $Target -Recurse -Force }
Copy-Item $AppSource $Target -Recurse -Force

$targetPosix = $Target -replace "\\", "/"
$providerPath = Join-Path $Target "provider\provider.mjs"
$providerUrl = "file:///" + (($providerPath -replace "\\", "/") -replace "^/+", "")
if (-not (Test-Path $providerPath)) { throw "The provider was not copied to $providerPath" }
Write-Host "[OK] App installed at $Target"

# 3. Merge opencode.json: antigravity provider + companion plugin.
# Models are discovered dynamically from `agy acp` through the plugin;
# no hardcoded lists are written to opencode.json.
$providerEntry = [ordered]@{
  name = "Antigravity"
  package = $providerUrl
  settings = [ordered]@{
    autoApprovePermissions = $true
    idleTimeoutMs = 900000
  }
  models = [ordered]@{}
}

if (($config.PSObject.Properties.Name -contains "providers") -and ($null -ne $config.providers)) {
  $providers = $config.providers
} else {
  $providers = New-Object psobject
  Add-Member -InputObject $config -NotePropertyName "providers" -NotePropertyValue $providers -Force
}
Add-Member -InputObject $providers -NotePropertyName "antigravity" -NotePropertyValue $providerEntry -Force

$keptPlugins = New-Object System.Collections.ArrayList
$existingTransport = "direct"
if (($config.PSObject.Properties.Name -contains "plugins") -and ($null -ne $config.plugins)) {
  foreach ($entry in @($config.plugins)) {
    $pkg = Get-EntryPackage $entry
    if ($pkg) {
      $norm = $pkg -replace "\\", "/"
      if (($norm -imatch "^opencode-antigravity-auth(@|/|$)") -or ($norm -imatch "opencode-antigravity-local") -or ($norm -imatch "/antigravity-local/?$") -or ($pkg -ieq "opencode-antigravity-acp")) {
        if (($entry -isnot [string]) -and ($entry.options) -and ($entry.options.PSObject.Properties.Name -contains "transport")) {
          $candidate = ([string]$entry.options.transport).Trim().ToLowerInvariant()
          if (($candidate -eq "acp") -or ($candidate -eq "direct")) { $existingTransport = $candidate }
        }
        continue
      }
    }
    [void]$keptPlugins.Add($entry)
  }
}
$companion = [ordered]@{
  package = $targetPosix
  options = [ordered]@{
    companionOnly = $true
    models = "all"
    idleTimeoutMs = 900000
    transport = $existingTransport
  }
}
[void]$keptPlugins.Add($companion)
Add-Member -InputObject $config -NotePropertyName "plugins" -NotePropertyValue @($keptPlugins.ToArray()) -Force

$json = $config | ConvertTo-Json -Depth 40
Write-Utf8NoBom $ConfigPath $json
Write-Host "[OK] Configuration merged into $ConfigPath (backup: $(if ($backupPath) { Split-Path $backupPath -Leaf } else { 'new' }))."

# 4. Check OpenCode and reload
$opencode = Get-Command opencode -ErrorAction SilentlyContinue
if ($opencode) {
  try {
    $ocVersion = (& opencode --version 2>$null | Out-String).Trim()
    if ($ocVersion) { Write-Host "[OK] OpenCode detected: $ocVersion" }
    if ($ocVersion -match "^v?1\.") { Write-Host "[!] OpenCode V2 is recommended (tested on 2.6.4)." -ForegroundColor Yellow }
  } catch {}
  if (-not $NoReload) {
    try {
      & opencode reload 2>$null | Out-Null
      Write-Host "[OK] OpenCode reloaded."
    } catch {
      Write-Host "[!] Could not run 'opencode reload'; restart OpenCode." -ForegroundColor Yellow
    }
  }
} else {
  Write-Host "[!] 'opencode' was not found in PATH." -ForegroundColor Yellow
}

$agy = Get-Command agy -ErrorAction SilentlyContinue
if ($agy) {
  try { Write-Host "[OK] agy detected: $((& agy --version 2>$null | Out-String).Trim())" } catch {}
} else {
  Write-Host "[!] 'agy' was not found in PATH; install Antigravity CLI and sign in." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Done. ATool restored the 'antigravity' provider and its companion plugin." -ForegroundColor Green
Write-Host "  - Models:  opencode models  ->  antigravity/..."
Write-Host "  - Usage:   /models  or  opencode run -m `"antigravity/gemini-helium`" `"your prompt`""
Write-Host "  - Mode:    /agy-mode  (Direct = OpenCode harness; ACP = fallback agy acp)"
Write-Host "  - Quota:   /agy-usage  (RPC antigravity-local/usage)"
Write-Host "  - Login:   /connect -> Antigravity -> Sign in with Google (uses the agy session)"
Write-Host "  - Diagnostics: /agy-status  (or check.ps1 from the ATool repository)"
