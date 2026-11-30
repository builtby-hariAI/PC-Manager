@echo off
rem Double-click to remove PC Manager (tasks, shortcuts, Program Files code). The owner's data is KEPT.
rem To also delete the data:  Uninstall-PCManager.cmd -RemoveData
title Removing PC Manager
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-PCManager.ps1" %*
echo.
pause
