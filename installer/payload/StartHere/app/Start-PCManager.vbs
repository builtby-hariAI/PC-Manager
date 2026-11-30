' PC Manager launcher.
'   (no argument)  desktop shortcut: start the server hidden if port 48777 is not listening, wait for it, open Edge in app mode.
'   /aichat        same as no argument, but the app opens straight on the Talk page (#aichat); used by the {{AI_NAME}} shortcut.
'   (legacy page only: PC Manager 0.2+ is an Electron app that serves its own page. Nothing here runs at sign-in:
'   the server is started on demand by this launcher and exits when idle. There is no helper task any more.)
Option Explicit
Dim sh, fso, appDir, server, url, edge, i, startHash
Set sh  = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
server = appDir & "\server.ps1"
url = "http://127.0.0.1:48777/"
startHash = ""
If WScript.Arguments.Count > 0 Then
    If LCase(WScript.Arguments(0)) = "/aichat" Then startHash = "#aichat"
End If

Function PortUp()
    ' hidden window; findstr exit code 0 = a LISTENING socket on 127.0.0.1:48777 exists
    PortUp = (sh.Run("%ComSpec% /c netstat -ano -p TCP | findstr /R /C:""127.0.0.1:48777 .*LISTENING"" >nul", 0, True) = 0)
End Function

If Not PortUp() Then
    ' start the server hidden, on demand (it exits by itself when idle)
    sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & server & """", 0, False
    For i = 1 To 100
        WScript.Sleep 200
        If PortUp() Then Exit For
    Next
End If

edge = sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe"
If Not fso.FileExists(edge) Then edge = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe"
If fso.FileExists(edge) Then
    sh.Run """" & edge & """ --app=" & url & startHash & " --window-size=1500,950", 1, False
    ' own taskbar identity + icon for the Edge app window (AUMID PCManager.App); hidden, exits by itself
    If fso.FileExists(appDir & "\PCManager-AppId.ps1") Then
        sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & appDir & "\PCManager-AppId.ps1"" -Mode Window", 0, False
    End If
Else
    sh.Run url, 1, False
End If
