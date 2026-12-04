# Publishes ShobAI Code to npm from dist\shobai\npm (made by `bun shobai/pack.ts`).
# Run it in your own PowerShell window: npm needs a real terminal for the 2FA approval link.
#   powershell -ExecutionPolicy Bypass -File C:\Users\Admin\shobai-code-cli\shobai\publish-npm.ps1 -Version 0.2.0
param([Parameter(Mandatory = $true)][string]$Version)
Set-Location (Join-Path $PSScriptRoot "..\dist\shobai\npm")
# Platform packages first: the wrapper lists them as optional dependencies.
$pkgs = 'windows-x64', 'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'
foreach ($p in $pkgs) {
  Write-Host "`n=== @shobai/code-$p $Version" -ForegroundColor Cyan
  npm publish "shobai-code-$p-$Version.tgz" --access public --auth-type=web
  if ($LASTEXITCODE -ne 0) { Write-Host "Stopped: $p failed" -ForegroundColor Red; exit 1 }
}
Write-Host "`n=== @shobai/code $Version (wrapper)" -ForegroundColor Cyan
npm publish "shobai-code-$Version.tgz" --access public --auth-type=web
if ($LASTEXITCODE -ne 0) { Write-Host "Stopped: wrapper failed" -ForegroundColor Red; exit 1 }
Write-Host "`nALL DONE - tell Claude" -ForegroundColor Green
