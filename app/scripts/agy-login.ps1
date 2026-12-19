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
  [Console]::Error.WriteLine("Could not run '${Agy}': $($_.Exception.Message)")
  exit 1
}

[Console]::Error.WriteLine("Opening Google sign-in for Antigravity...")

try {
  & $Agy login | Out-Null
} catch {
  [Console]::Error.WriteLine("Could not launch 'agy login': $($_.Exception.Message)")
  exit 1
}

if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine("Google sign-in with Antigravity was not completed.")
  exit $LASTEXITCODE
}

Write-Output $marker
exit 0
