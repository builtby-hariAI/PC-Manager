' PC Manager launcher.
'   (no argument)  desktop shortcut: start the server hidden if port 48777 is not listening, wait for it, open Edge in app mode.
'   /aichat        same as no argument, but the app opens straight on the Talk page (#aichat); used by the {{AI_NAME}} shortcut.
'   /helper        PCManager-Helper logon task: run the server hidden in helper mode (no idle exit) and wait for it,
'                  so the task sees its exit code and can restart it on failure. No window is opened.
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

If WScript.Arguments.Count > 0 Then
    If LCase(WScript.Arguments(0)) = "/helper" Then
        If PortUp() Then WScript.Quit 0
        WScript.Quit sh.Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & server & """ -Helper", 0, True)
    End If
End If

Function PortUp()
    ' hidden window; findstr exit code 0 = a LISTENING socket on 127.0.0.1:48777 exists
    PortUp = (sh.Run("%ComSpec% /c netstat -ano -p TCP | findstr /R /C:""127.0.0.1:48777 .*LISTENING"" >nul", 0, True) = 0)
End Function

If Not PortUp() Then
    ' start the background helper task (one copy only); fall back to a hidden helper if the task is missing
    If sh.Run("schtasks.exe /run /tn PCManager-Helper", 0, True) <> 0 Then
        sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & server & """ -Helper", 0, False
    End If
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
