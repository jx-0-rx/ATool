param(
  [string]$Agy = "agy"
)

$ErrorActionPreference = "Continue"
$marker = "antigravity-google-oauth"

try {
  & $Agy login --status *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Output $marker
    exit 0
  }
} catch {
  [Console]::Error.WriteLine("No se pudo ejecutar '${Agy}': $($_.Exception.Message)")
  exit 1
}

[Console]::Error.WriteLine("Abriendo el inicio de sesión con Google de Antigravity...")

try {
  & $Agy login | Out-Null
} catch {
  [Console]::Error.WriteLine("No se pudo lanzar 'agy login': $($_.Exception.Message)")
  exit 1
}

if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine("No se completó el inicio de sesión con Google en Antigravity.")
  exit $LASTEXITCODE
}

Write-Output $marker
exit 0
