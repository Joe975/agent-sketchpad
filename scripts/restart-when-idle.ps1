# Restarts Sketchpad once no agent processes are running under it.
param([int]$ServerPid, [string]$Repo = (Split-Path -Parent $PSScriptRoot))
function Children($id) { Get-CimInstance Win32_Process -Filter "ParentProcessId=$id" }
$quiet = 0
while ($quiet -lt 3) {
  Start-Sleep -Seconds 5
  if (-not (Get-Process -Id $ServerPid -ErrorAction SilentlyContinue)) { break }
  $busy = Children $ServerPid | Where-Object { $_.Name -match 'node|claude|codex|agy' }
  if ($busy) { $quiet = 0 } else { $quiet++ }
}
Start-Sleep -Seconds 5   # let the server save the last reply
Stop-Process -Id $ServerPid -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
Start-Process -FilePath node -ArgumentList 'server/index.js' -WorkingDirectory $Repo -WindowStyle Hidden
