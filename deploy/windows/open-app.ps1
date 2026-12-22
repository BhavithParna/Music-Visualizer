# Entry point for the LyricRoom shortcut: start the daemon if it is not already
# running, open the display in an app window, and stop the daemon again once
# the window has been closed.
#
#   -Kiosk   take over the whole screen instead of opening a window (Alt+F4 to leave)
#
# Works from the installed copy (%LOCALAPPDATA%\LyricRoom) and, for a quick
# start without installing, from deploy\windows in a built checkout.
param([switch]$Kiosk)
$ErrorActionPreference = 'Stop'

function Fail([string]$msg) {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($msg, 'LyricRoom', 'OK', 'Error')
  exit 1
}

$Root = $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $Root 'apps\daemon\dist\index.js'))) {
  $Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
}
$Entry = Join-Path $Root 'apps\daemon\dist\index.js'
if (-not (Test-Path -LiteralPath $Entry)) {
  Fail "LyricRoom has not been built. Run 'Install LyricRoom.cmd' from deploy\windows."
}

$Port = 8321
if ($env:LYRICROOM_PORT) { $Port = [int]$env:LYRICROOM_PORT }
$StateUrl = "http://localhost:$Port/api/state"
$State = Join-Path $env:LOCALAPPDATA 'LyricRoom'
$Logs = Join-Path $State 'logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Get-DaemonState {
  try {
    return (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $StateUrl).Content | ConvertFrom-Json
  } catch {
    return $null
  }
}

$Node = $null
$cmd = Get-Command node.exe -ErrorAction SilentlyContinue
if ($cmd) { $Node = $cmd.Source }
if (-not $Node) {
  $fallback = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path -LiteralPath $fallback) { $Node = $fallback }
}

$Daemon = $null
if (-not (Get-DaemonState)) {
  if (-not $Node) { Fail 'Node.js was not found. Install it from https://nodejs.org and try again.' }
  # The entry point is passed as a full path so the installer can recognise
  # and stop this process when it updates the installed copy.
  $Daemon = Start-Process -FilePath $Node `
    -ArgumentList '--enable-source-maps', "`"$Entry`"" `
    -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $Logs 'daemon.log') `
    -RedirectStandardError (Join-Path $Logs 'daemon.err.log')
  $up = $false
  for ($i = 0; $i -lt 60 -and -not $up; $i++) {
    Start-Sleep -Milliseconds 500
    if (Get-DaemonState) { $up = $true }
    elseif ($Daemon.HasExited) { break }
  }
  if (-not $up) { Fail "The LyricRoom daemon did not start. See $Logs\daemon.err.log" }
}

$Browser = $null
$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe",
  "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe"
)
foreach ($c in $candidates) {
  if ($c -and (Test-Path -LiteralPath $c)) { $Browser = $c; break }
}
if (-not $Browser) {
  if ($Daemon) { Stop-Process -Id $Daemon.Id -Force -ErrorAction SilentlyContinue }
  Fail 'No Chrome, Edge or Brave installation was found.'
}

# Its own profile, so the window is its own process: closing it really closes
# it, and none of this touches the user's everyday browser session.
$Profile_ = Join-Path $State 'browser-profile'
$mode = @('--window-size=1600,1000', '--window-position=80,60')
if ($Kiosk) { $mode = @('--kiosk') }
$browserArgs = @("--app=http://localhost:$Port/") + $mode + @(
  "--user-data-dir=`"$Profile_`"",
  '--autoplay-policy=no-user-gesture-required',
  '--noerrdialogs', '--disable-infobars', '--disable-session-crashed-bubble',
  '--no-first-run', '--check-for-update-interval=31536000', '--password-store=basic'
)
Start-Process -FilePath $Browser -ArgumentList $browserArgs

# A daemon this launcher did not start (a service, a terminal) is not its to stop.
if (-not $Daemon) { exit 0 }

# Leave the daemon up for as long as a display is connected. The browser's
# process is not watched, because some builds hand the window to another
# process and exit at once; "no display connected for a while" is the one
# signal that means the window is really gone.
Start-Sleep -Seconds 20
$idle = 0
while (-not $Daemon.HasExited) {
  $s = Get-DaemonState
  if ($s -and $s.clients -eq 0) { $idle += 1 } else { $idle = 0 }
  if ($idle -ge 4) {
    Stop-Process -Id $Daemon.Id -Force -ErrorAction SilentlyContinue
    break
  }
  Start-Sleep -Seconds 2
}
