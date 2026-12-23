# Keeps Sketchpad up: every 15 s, starts the server if nothing is listening on its port.
# Run it at logon from a scheduled task (see SETUP.md). The port comes from -Port, then
# sketchpad.config.json, then 8830. Server output goes to data\server.log and data\server.err.log;
# errors from earlier runs are kept in data\server.err.old.log.
param([string]$Repo = (Split-Path -Parent $PSScriptRoot), [int]$Port = 0)
$node = (Get-Command node -ErrorAction Stop).Source
Set-Location $Repo
if ($Port -eq 0) {
  $Port = 8830
  $configFile = Join-Path $Repo 'sketchpad.config.json'
  if (Test-Path $configFile) {
    $config = Get-Content $configFile -Raw | ConvertFrom-Json
    if ($config.port) { $Port = [int]$config.port }
  }
}
$logs = Join-Path $Repo 'data'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$errLog = Join-Path $logs 'server.err.log'
$oldLog = Join-Path $logs 'server.err.old.log'
while ($true) {
  if (-not (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)) {
    # Start-Process empties the logs, so keep what the last run reported: it says why the server stopped.
    # Only the newest 2,000 lines, so a server that fails on every start can't fill the disk.
    if ((Test-Path $errLog) -and (Get-Item $errLog).Length) {
      $kept = @(if (Test-Path $oldLog) { Get-Content $oldLog -Encoding UTF8 -Tail 1800 })
      $kept += "--- errors before the restart at $(Get-Date -Format s)"
      $kept += Get-Content $errLog -Encoding UTF8 -Tail 200
      Set-Content $oldLog -Encoding UTF8 -Value $kept
    }
    Start-Process -FilePath $node -ArgumentList 'server/index.js' `
      -WorkingDirectory $Repo -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $logs 'server.log') -RedirectStandardError $errLog
    Start-Sleep -Seconds 20
  }
  Start-Sleep -Seconds 15
}
