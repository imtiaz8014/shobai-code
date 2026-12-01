# Builds dist\shobai\shobai-code-setup.exe from the Windows x64 binary in packages\cli\dist\code-windows-x64.
# Needs Inno Setup 6: winget install --id JRSoftware.InnoSetup -e --silent
param([string]$Version)

$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$source = Join-Path $root "packages\cli\dist\code-windows-x64\bin"
if (-not (Test-Path (Join-Path $source "shobai.exe"))) { throw "Build the Windows binary first: $source\shobai.exe is missing" }
if (-not $Version) { $Version = (Get-Content (Join-Path $root "packages\cli\dist\code-windows-x64\package.json") -Raw | ConvertFrom-Json).version }
$out = Join-Path $root "dist\shobai"
New-Item -ItemType Directory -Force $out | Out-Null

$iscc = @(
  (Get-Command iscc -ErrorAction SilentlyContinue | ForEach-Object Source),
  "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
  "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $iscc) { throw "Inno Setup 6 (ISCC.exe) not found. Install it: winget install --id JRSoftware.InnoSetup -e --silent" }

& $iscc /Qp "/DAppVersion=$Version" "/DSourceDir=$source" "/DRepoRoot=$root" "/DOutputDir=$out" (Join-Path $PSScriptRoot "shobai-code.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC failed with exit code $LASTEXITCODE" }
Get-Item (Join-Path $out "shobai-code-setup.exe")
