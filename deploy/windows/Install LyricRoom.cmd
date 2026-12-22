@echo off
title LyricRoom installer
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if errorlevel 1 (
  echo.
  echo LyricRoom was NOT installed. The reason is shown above.
)
echo.
pause
