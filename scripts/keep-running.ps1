# Keeps Sketchpad up: every 15 s, starts the server if nothing is listening on its port.
# Run it at logon from a scheduled task (see SETUP.md). Compatible with restart-when-idle.ps1,
# which replaces the server process itself.
param([string]$Repo = (Split-Path -Parent $PSScriptRoot), [int]$Port = 8830)
$node = (Get-Command node -ErrorAction Stop).Source
Set-Location $Repo
while ($true) {
  if (-not (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $node -ArgumentList 'server/index.js' `
      -WorkingDirectory $Repo -WindowStyle Hidden `
      -RedirectStandardOutput "$Repo\data\server.log" -RedirectStandardError "$Repo\data\server.err.log"
    Start-Sleep -Seconds 20
  }
  Start-Sleep -Seconds 15
}
