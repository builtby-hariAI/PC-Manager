; Built by Hari - MIT License
; RAM: start the main process with a 1 MB young-generation heap (--max-semi-space-size=1, about 15 MB less private memory). Electron cannot set this
; at runtime, so the installed shortcuts pass it as a command-line argument. electron-builder writes the shortcuts without arguments, then runs
; customInstall, which rewrites the ones that exist (a shortcut the user deleted stays deleted). The finish-page "Run PC Manager" and the
; post-update relaunch start the Start Menu shortcut, so they get the flag too. The portable build has no shortcut and runs without the flag.
!macro customInstall
  ${ifNot} ${isNoDesktopShortcut}
    ${if} ${FileExists} "$newDesktopLink"
      CreateShortCut "$newDesktopLink" "$appExe" "--js-flags=--max-semi-space-size=1" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${endIf}
  ${endIf}
  ${if} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "--js-flags=--max-semi-space-size=1" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
!macroend
