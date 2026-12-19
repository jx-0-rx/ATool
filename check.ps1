[CmdletBinding()]
param(
  [string]$ConfigDir = (Join-Path $env:USERPROFILE ".config\opencode")
)

$ErrorActionPreference = "Continue"
$ConfigDir = [System.IO.Path]::GetFullPath($ConfigDir)

Write-Host "== ATool - Diagnostics (antigravity provider + companion plugin) ==" -ForegroundColor Cyan

$opencode = Get-Command opencode -ErrorAction SilentlyContinue
if ($opencode) {
  $ocVersion = (& opencode --version 2>$null | Out-String).Trim()
  Write-Host "[OK] OpenCode: $ocVersion"
} else {
  Write-Host "[!] opencode is not in PATH." -ForegroundColor Yellow
}

$configPath = Join-Path $ConfigDir "opencode.json"
if ((-not (Test-Path $configPath)) -and (Test-Path (Join-Path $ConfigDir "opencode.jsonc"))) {
  $configPath = Join-Path $ConfigDir "opencode.jsonc"
}

$hasProvider = $false
$modelCount = 0
$hasCompanion = $false
$transport = "direct"
if (Test-Path $configPath) {
  try {
    $config = Get-Content -Path $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (($config.PSObject.Properties.Name -contains "providers") -and ($null -ne $config.providers) -and ($config.providers.PSObject.Properties.Name -contains "antigravity")) {
      $hasProvider = $true
      $pkg = [string]$config.providers.antigravity.package
      $modelCount = @($config.providers.antigravity.models.PSObject.Properties).Count
      Write-Host "[OK] providers.antigravity configured ($modelCount models)."
      if ($pkg -match "antigravity-local") { Write-Host "[OK] Provider points to the installed copy." } else { Write-Host "[!] The provider points to: $pkg" -ForegroundColor Yellow }
    } else {
      Write-Host "[!] providers.antigravity is missing from the configuration." -ForegroundColor Yellow
    }
    if (($config.PSObject.Properties.Name -contains "plugins") -and ($null -ne $config.plugins)) {
      foreach ($entry in @($config.plugins)) {
        $pkg = $null
        if ($entry -is [string]) { $pkg = $entry } elseif ($entry -and ($entry.PSObject.Properties.Name -contains "package")) { $pkg = [string]$entry.package }
        if ($pkg -match "antigravity-local") {
          $hasCompanion = $true
          if (($entry -isnot [string]) -and ($entry.options) -and ($entry.options.PSObject.Properties.Name -contains "transport")) {
            $candidate = ([string]$entry.options.transport).Trim().ToLowerInvariant()
            if (($candidate -eq "acp") -or ($candidate -eq "direct")) { $transport = $candidate }
          }
        }
      }
    }
    if ($hasCompanion) {
      $modeLabel = if ($transport -eq "acp") { "ACP (agy acp, fallback)" } else { "Direct (OpenCode harness)" }
      Write-Host "[OK] Companion plugin configured. Active mode: $modeLabel"
    } else { Write-Host "[!] Companion plugin is not in plugins." -ForegroundColor Yellow }
  } catch {
    Write-Host "[!] Could not read $configPath : $($_.Exception.Message)" -ForegroundColor Yellow
  }
} else {
  Write-Host "[!] opencode.json/jsonc was not found in $ConfigDir" -ForegroundColor Yellow
}

$target = Join-Path $ConfigDir "antigravity-local"
if (Test-Path (Join-Path $target "provider\provider.mjs")) {
  Write-Host "[OK] App installed at $target"
} else {
  Write-Host "[!] Installed app is missing at $target" -ForegroundColor Yellow
}

if ($opencode) {
  try {
    $plugins = & opencode plugin list 2>$null | Out-String
    if ($plugins -match "antigravity-local") {
      Write-Host "[OK] Plugin loaded in OpenCode."
    } else {
      Write-Host "[!] Plugin does not appear yet in 'opencode plugin list'. Reload/restart OpenCode." -ForegroundColor Yellow
    }
  } catch {}

  try {
    $models = & opencode models 2>$null | Select-String -Pattern "^antigravity/"
    if ($models) {
      Write-Host "[OK] Visible antigravity models: $($models.Count)"
      $models | Select-Object -First 10 | ForEach-Object { Write-Host "     $($_.Line)" }
    } else {
      Write-Host "[!] No antigravity/ models are visible yet. Reload OpenCode." -ForegroundColor Yellow
    }
  } catch {}
}

$agy = Get-Command agy -ErrorAction SilentlyContinue
if ($agy) {
  try {
    Write-Host "[OK] agy: $((& agy --version 2>$null | Out-String).Trim())"
    $status = & agy login --status 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0) {
      $first = ($status -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -First 1)
      Write-Host "[OK] Antigravity session: $first"
    } else {
      Write-Host "[!] agy is not signed in. Run: agy login" -ForegroundColor Yellow
    }
    try {
      $usageRaw = & agy usage --json 2>$null | Out-String
      $usage = $usageRaw | ConvertFrom-Json
      if ($usage.command.data.groups) {
        Write-Host "Current quota:"
        foreach ($g in $usage.command.data.groups) {
          foreach ($b in $g.buckets) {
            $pct = if ($null -ne $b.remaining_fraction) { [math]::Round([double]$b.remaining_fraction * 100, 1) } else { "?" }
            Write-Host "     $($g.name) - $($b.name): $pct% remaining $(if ($b.reset_time) { "(reset $($b.reset_time))" })"
          }
        }
      }
    } catch {}
  } catch {}
} else {
  Write-Host "[!] 'agy' was not found in PATH." -ForegroundColor Yellow
}

Write-Host "Done." -ForegroundColor Green
