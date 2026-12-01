# ShobAI Code: install without the setup program, for the current user only.
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Exe path\to\shobai.exe] [-Uninstall]
# Copies shobai.exe to %LOCALAPPDATA%\Programs\ShobAI Code\bin and adds that folder to the user PATH.
# Without -Exe it uses shobai.exe next to this script.
param([string]$Exe, [switch]$Uninstall)

$ErrorActionPreference = "Stop"
$bin = Join-Path $env:LOCALAPPDATA "Programs\ShobAI Code\bin"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$parts = @($userPath -split ";" | Where-Object { $_ })

if ($Uninstall) {
  $target = Join-Path $bin "shobai.exe"
  if (Test-Path $target) {
    & $target service stop 2>$null | Out-Null
    Remove-Item -Recurse -Force (Split-Path $bin -Parent)
  }
  [Environment]::SetEnvironmentVariable("Path", (($parts | Where-Object { $_ -ne $bin }) -join ";"), "User")
  Write-Host "ShobAI Code removed. Your sign-in and sessions stay in %USERPROFILE%\.local\share\shobai-code."
  exit 0
}

if (-not $Exe) { $Exe = Join-Path $PSScriptRoot "shobai.exe" }
if (-not (Test-Path $Exe)) { throw "shobai.exe not found at $Exe. Pass -Exe <path>." }
New-Item -ItemType Directory -Force $bin | Out-Null
$existing = Join-Path $bin "shobai.exe"
if (Test-Path $existing) { & $existing service stop 2>$null | Out-Null }
Copy-Item -Force $Exe $existing
if ($parts -notcontains $bin) {
  [Environment]::SetEnvironmentVariable("Path", (($parts + $bin) -join ";"), "User")
}
Write-Host "Installed ShobAI Code to $bin"
Write-Host "Open a new terminal, then run: shobai login"
