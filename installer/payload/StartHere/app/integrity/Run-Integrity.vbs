' Run-Integrity.vbs - starts Run-Integrity.ps1 hidden (no window flash). Used by the PCManager-Integrity task.
Option Explicit
Dim sh, fso, here
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
WScript.Quit sh.Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\Run-Integrity.ps1""", 0, True)
