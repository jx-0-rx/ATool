[CmdletBinding()]
param(
  [string]$ConfigDir = (Join-Path $env:USERPROFILE ".config\opencode"),
  [switch]$NoReload
)

$ErrorActionPreference = "Stop"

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

Write-Host "== ATool - Desinstalar Antigravity de OpenCode ==" -ForegroundColor Cyan

if (Test-Path $ConfigPath) {
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  Copy-Item $ConfigPath "$ConfigPath.atool-uninstall-$stamp.bak" -Force
  Copy-Item $ConfigPath "$ConfigPath.atool-uninstall.bak" -Force
  try {
    $raw = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    $config = (Remove-JsoncExtras $raw) | ConvertFrom-Json
  } catch {
    throw "No se pudo leer $ConfigPath como JSON/JSONC: $($_.Exception.Message)"
  }

  if (($config.PSObject.Properties.Name -contains "plugins") -and ($null -ne $config.plugins)) {
    $kept = New-Object System.Collections.ArrayList
    foreach ($entry in @($config.plugins)) {
      $pkg = Get-EntryPackage $entry
      if ($pkg) {
        $norm = $pkg -replace "\\", "/"
        if (($norm -imatch "opencode-antigravity-local") -or ($norm -imatch "/antigravity-local/?$") -or ($pkg -ieq "opencode-antigravity-acp")) {
          continue
        }
      }
      [void]$kept.Add($entry)
    }
    Add-Member -InputObject $config -NotePropertyName "plugins" -NotePropertyValue @($kept.ToArray()) -Force
  }

  if (($config.PSObject.Properties.Name -contains "providers") -and ($null -ne $config.providers)) {
    $providers = $config.providers
    if ($providers.PSObject.Properties.Name -contains "antigravity") {
      $oldPkg = [string]$providers.antigravity.package
      if (($oldPkg -match "antigravity-local") -or ($oldPkg -match "provider\.mjs") -or ($oldPkg -eq "")) {
        $providers.PSObject.Properties.Remove("antigravity")
      }
    }
    if (@($providers.PSObject.Properties).Count -eq 0) { $config.PSObject.Properties.Remove("providers") }
  }

  $json = $config | ConvertTo-Json -Depth 40
  Write-Utf8NoBom $ConfigPath $json
  Write-Host "[OK] Configuracion actualizada (respaldo .atool-uninstall.bak)."
}

if (Test-Path $Target) {
  Remove-Item $Target -Recurse -Force
  Write-Host "[OK] Carpeta instalada eliminada: $Target"
}
foreach ($pattern in @("antigravity-provider-sessions.json", "antigravity-permission-bridge-*.json")) {
  Get-ChildItem -Path $ConfigDir -Filter $pattern -ErrorAction SilentlyContinue | ForEach-Object {
    Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue
  }
}

$opencode = Get-Command opencode -ErrorAction SilentlyContinue
if ($opencode -and (-not $NoReload)) {
  try {
    & opencode reload 2>$null | Out-Null
    Write-Host "[OK] OpenCode recargado."
  } catch {}
}

Write-Host "ATool (version agy acp + plugin companero) quitado de OpenCode." -ForegroundColor Green
Write-Host "No se toco tu sesion de agy ni la app Antigravity."
