@echo off
rem Double-click to install PC Manager on this PC. Settings: config.json next to this file.
rem Dry run (changes nothing):  Install-PCManager.cmd -WhatIf
title Installing PC Manager
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-PCManager.ps1" %*
echo.
pause
