[CmdletBinding()]
param(
  [string]$ConfigDir = (Join-Path $env:USERPROFILE ".config\opencode")
)

$ErrorActionPreference = "Continue"
$ConfigDir = [System.IO.Path]::GetFullPath($ConfigDir)

Write-Host "== ATool - Diagnostico (proveedor antigravity + plugin companero) ==" -ForegroundColor Cyan

$opencode = Get-Command opencode -ErrorAction SilentlyContinue
if ($opencode) {
  $ocVersion = (& opencode --version 2>$null | Out-String).Trim()
  Write-Host "[OK] OpenCode: $ocVersion"
} else {
  Write-Host "[!] opencode no esta en PATH." -ForegroundColor Yellow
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
      Write-Host "[OK] providers.antigravity configurado ($modelCount modelos)."
      if ($pkg -match "antigravity-local") { Write-Host "[OK] Proveedor apunta a la copia instalada." } else { Write-Host "[!] El proveedor apunta a: $pkg" -ForegroundColor Yellow }
    } else {
      Write-Host "[!] Falta providers.antigravity en la configuracion." -ForegroundColor Yellow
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
      $modeLabel = if ($transport -eq "acp") { "ACP (agy acp, respaldo)" } else { "Directo (harness OpenCode)" }
      Write-Host "[OK] Plugin companero configurado. Modo activo: $modeLabel"
    } else { Write-Host "[!] Plugin companero no esta en plugins." -ForegroundColor Yellow }
  } catch {
    Write-Host "[!] No se pudo leer $configPath : $($_.Exception.Message)" -ForegroundColor Yellow
  }
} else {
  Write-Host "[!] No se encontro opencode.json/jsonc en $ConfigDir" -ForegroundColor Yellow
}

$target = Join-Path $ConfigDir "antigravity-local"
if (Test-Path (Join-Path $target "provider\provider.mjs")) {
  Write-Host "[OK] App instalada en $target"
} else {
  Write-Host "[!] Falta la app instalada en $target" -ForegroundColor Yellow
}

if ($opencode) {
  try {
    $plugins = & opencode plugin list 2>$null | Out-String
    if ($plugins -match "antigravity-local") {
      Write-Host "[OK] Plugin cargado en OpenCode."
    } else {
      Write-Host "[!] Plugin aun no aparece en 'opencode plugin list'. Recarga/reinicia OpenCode." -ForegroundColor Yellow
    }
  } catch {}

  try {
    $models = & opencode models 2>$null | Select-String -Pattern "^antigravity/"
    if ($models) {
      Write-Host "[OK] Modelos antigravity visibles: $($models.Count)"
      $models | Select-Object -First 10 | ForEach-Object { Write-Host "     $($_.Line)" }
    } else {
      Write-Host "[!] No hay modelos antigravity/ visibles todavia. Recarga OpenCode." -ForegroundColor Yellow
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
      Write-Host "[OK] Sesion de Antigravity: $first"
    } else {
      Write-Host "[!] agy no tiene sesion iniciada. Ejecuta: agy login" -ForegroundColor Yellow
    }
    try {
      $usageRaw = & agy usage --json 2>$null | Out-String
      $usage = $usageRaw | ConvertFrom-Json
      if ($usage.command.data.groups) {
        Write-Host "Cuota actual:"
        foreach ($g in $usage.command.data.groups) {
          foreach ($b in $g.buckets) {
            $pct = if ($null -ne $b.remaining_fraction) { [math]::Round([double]$b.remaining_fraction * 100, 1) } else { "?" }
            Write-Host "     $($g.name) - $($b.name): $pct% restante $(if ($b.reset_time) { "(reset $($b.reset_time))" })"
          }
        }
      }
    } catch {}
  } catch {}
} else {
  Write-Host "[!] No se encontro 'agy' en PATH." -ForegroundColor Yellow
}

Write-Host "Listo." -ForegroundColor Green
