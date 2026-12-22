# Installs LyricRoom for the current user. No administrator rights needed.
# Run it by double-clicking "Install LyricRoom.cmd" next to this file.
# Re-runnable: run it again after pulling new code to update the installed copy.
#
#   1. finds Node.js 22+, installing the LTS release through winget if missing
#   2. builds this checkout (npm install, npm run build)
#   3. copies the built runtime to %LOCALAPPDATA%\LyricRoom, so the app keeps
#      working if this folder is later moved or deleted
#   4. adds LyricRoom to the Start menu and the desktop, and opens it
$ErrorActionPreference = 'Stop'

$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Runtime = Join-Path $env:LOCALAPPDATA 'LyricRoom'

function Step([string]$msg) { Write-Host ''; Write-Host "==> $msg" -ForegroundColor Cyan }

function Find-Node {
  $candidates = @()
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }
  $candidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe')
  foreach ($c in $candidates) {
    if (-not ($c -and (Test-Path -LiteralPath $c))) { continue }
    $major = 0
    try { $major = [int]((& $c --version) -replace '^v(\d+).*$', '$1') } catch { }
    if ($major -ge 22) { return $c }
  }
  return $null
}

function Invoke-Npm {
  # npm writes progress to stderr; left unredirected so PowerShell does not
  # mistake that for a failure. The exit code is the only verdict.
  & npm.cmd @args
  if ($LASTEXITCODE -ne 0) { throw "npm $($args -join ' ') failed (exit code $LASTEXITCODE)" }
}

Step 'Looking for Node.js 22 or newer'
$Node = Find-Node
if (-not $Node) {
  if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
    throw 'Node.js 22 or newer is required and was not found. Install the LTS release from https://nodejs.org and run this installer again.'
  }
  Write-Host 'Not found. Installing Node.js LTS with winget (Windows may ask for permission)...'
  & winget.exe install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  $Node = Find-Node
  if (-not $Node) {
    throw 'Node.js was installed but cannot be found yet. Close this window and run the installer again.'
  }
}
# A fresh winget install is not on this window's PATH yet.
$env:Path = (Split-Path $Node) + ';' + $env:Path
Write-Host "Using $Node ($(& $Node --version))"

Step 'Building LyricRoom (the first run downloads dependencies and takes a few minutes)'
Push-Location $Repo
try {
  Invoke-Npm install --no-audit --no-fund
  Invoke-Npm run build
} finally {
  Pop-Location
}
foreach ($built in 'apps\daemon\dist\index.js', 'apps\renderer\dist\index.html', 'packages\shared\dist') {
  if (-not (Test-Path -LiteralPath (Join-Path $Repo $built))) { throw "The build finished without producing $built" }
}

Step "Installing to $Runtime"
# An older copy still running would keep serving the old code and hold the port.
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Runtime) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
# Same layout as the repo, so the daemon's own relative lookups resolve unchanged.
$parts = @(
  'package.json', 'package-lock.json',
  'apps\daemon\package.json', 'apps\daemon\dist',
  'apps\renderer\package.json', 'apps\renderer\dist',
  'packages\shared\package.json', 'packages\shared\dist'
)
foreach ($part in $parts) {
  $src = Join-Path $Repo $part
  $dst = Join-Path $Runtime $part
  if (-not (Test-Path -LiteralPath $src)) { continue }
  if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
  New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
  Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'open-app.ps1') -Destination $Runtime -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'lyricroom.ico') -Destination $Runtime -Force

# Installed fresh rather than copied: node_modules in a workspace is full of
# links back into the checkout, which a copy would either break or follow.
Push-Location $Runtime
try {
  & npm.cmd ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Invoke-Npm install --omit=dev --no-audit --no-fund }
} finally {
  Pop-Location
}

Step 'Creating shortcuts'
$PowerShellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$Launcher = Join-Path $Runtime 'open-app.ps1'
$shell = New-Object -ComObject WScript.Shell
$shortcuts = @(
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'LyricRoom.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'LyricRoom.lnk')
)
foreach ($path in $shortcuts) {
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = $PowerShellExe
  $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Launcher`""
  $lnk.WorkingDirectory = $Runtime
  $lnk.IconLocation = (Join-Path $Runtime 'lyricroom.ico')
  $lnk.Description = 'LyricRoom lyric visualizer'
  $lnk.WindowStyle = 7
  $lnk.Save()
}

Write-Host ''
Write-Host 'LyricRoom is installed.' -ForegroundColor Green
Write-Host 'It is on your desktop and in the Start menu. Opening it now -- play something.'
Start-Process -FilePath $shortcuts[0]
