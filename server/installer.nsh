; ── Ciana Technologies branding ────────────────────────────────────────────────
; Bottom-left text of every installer / uninstaller page
!macro customHeader
  BrandingText "Ciana Technologies  |  Copyright 2026 by Ciana Tech Ltd."
!macroend

; Welcome page with the company logo (side bitmap = assets/installerSidebar.bmp)
!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "Ciana Technologies"
  !define MUI_WELCOMEPAGE_TEXT "Welcome to the Panic Alarm Server setup.$\r$\n$\r$\nThis wizard installs Panic Alarm Server, part of the Panic Alarm clinic emergency alert system by Ciana Technologies.$\r$\n$\r$\nClick Install to continue.$\r$\n$\r$\nCopyright 2026 by Ciana Tech Ltd.$\r$\nhttps://cianatech.com.au/"
  !insertmacro MUI_PAGE_WELCOME
!macroend

; Runs when the installer / uninstaller starts: the background server restarts itself within seconds when it is killed,
; so its scheduled task is switched off and ended first - otherwise the files being replaced stay "in use".
!macro customInit
  nsExec::Exec 'schtasks /Change /TN "PanicAlarmServerCore" /DISABLE'
  nsExec::Exec 'schtasks /End /TN "PanicAlarmServerCore"'
!macroend

; One line of the scheduled-task definition (UTF-16, as Task Scheduler expects)
!macro CoreTaskLine _line
  FileWriteUTF16LE $2 "${_line}$\r$\n"
!macroend

!macro customInstall
  ; A new stamp on EVERY install run (even the same installer twice): the app compares it with the one it has
  ; already seen and then offers keep-data / start-fresh. Does not rely on file dates.
  Push $1
  Push $2
  System::Call 'kernel32::GetSystemTimeAsFileTime(*l .r1)'
  FileOpen $2 "$INSTDIR\resources\install-stamp" w
  FileWrite $2 "$1"
  FileClose $2
  Pop $2
  Pop $1

  DetailPrint "Configuring Windows Firewall rules for Panic Alarm Server..."
  nsExec::Exec 'netsh advfirewall firewall add rule name="Panic Alarm Server" dir=in action=allow program="$INSTDIR\PanicAlarmServer.exe" enable=yes profile=any'
  nsExec::Exec 'netsh advfirewall firewall add rule name="Panic Alarm Server Port" dir=in action=allow protocol=TCP localport=5000 enable=yes profile=any'

  ; Shared data folder (database, port, install marker): every Windows user on this PC must be able
  ; to read AND write it so the server behaves identically whichever user is logged in.
  ; (*S-1-5-32-545 = BUILTIN\Users, Modify, inherited by files created later).
  DetailPrint "Creating shared data folder for all Windows users..."
  SetShellVarContext all   ; $APPDATA = C:\ProgramData
  CreateDirectory "$APPDATA\PanicAlarmServer"
  nsExec::Exec 'icacls "$APPDATA\PanicAlarmServer" /grant *S-1-5-32-545:(OI)(CI)M /T /C'

  ; Start the server automatically for EVERY user who logs in (machine-wide Run key).
  SetRegView 64
  ; --autostart tells the app this start was made by Windows (no person present): it must never ask a question
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "PanicAlarmServer" '"$INSTDIR\PanicAlarmServer.exe" --autostart'

  ; Watchdog: every minute, for whichever user is logged in, restart PanicAlarmServer if it is not running
  ; (crash / killed). Not restarted after a deliberate, confirmed Quit.
  nsExec::Exec 'schtasks /Create /TN "PanicAlarmServerWatchdog" /TR "wscript.exe //B //Nologo \"$INSTDIR\resources\watchdog.vbs\"" /SC MINUTE /MO 1 /RU "BUILTIN\Users" /IT /RL LIMITED /F'

  ; ── Background server: starts when the COMPUTER starts, before anybody logs on ──────────────────────────────
  ; Runs as SYSTEM, so after a restart / shutdown / Windows update the alarm system is back by itself, with nobody
  ; at the computer. Started at boot and re-checked every minute (a copy that already runs is never started twice),
  ; no execution time limit (the default of a task made on the command line is 72 hours), restarted when it fails.
  DetailPrint "Setting up the background server (starts with the computer)..."
  ; Fresh start: a deliberate-stop marker or an unanswered question from an earlier run must not hold the new server back
  Delete "$APPDATA\PanicAlarmServer\core-stopped.flag"
  Delete "$APPDATA\PanicAlarmServer\core-decision-pending"
  Delete "$APPDATA\PanicAlarmServer\core-skip-decision"
  ${If} ${Silent}
    ; nobody is there to be asked "keep data or start fresh": keep the data
    FileOpen $2 "$APPDATA\PanicAlarmServer\core-skip-decision" w
    FileClose $2
  ${EndIf}
  FileOpen $2 "$PLUGINSDIR\core-task.xml" w
  FileWriteWord $2 "65279"
  !insertmacro CoreTaskLine "<?xml version='1.0' encoding='UTF-16'?>"
  !insertmacro CoreTaskLine "<Task version='1.2' xmlns='http://schemas.microsoft.com/windows/2004/02/mit/task'>"
  !insertmacro CoreTaskLine "<RegistrationInfo><Description>Panic Alarm Server - background server (starts with the computer)</Description></RegistrationInfo>"
  !insertmacro CoreTaskLine "<Triggers>"
  !insertmacro CoreTaskLine "<BootTrigger><Enabled>true</Enabled></BootTrigger>"
  !insertmacro CoreTaskLine "<TimeTrigger><Repetition><Interval>PT1M</Interval></Repetition><StartBoundary>2020-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>"
  !insertmacro CoreTaskLine "</Triggers>"
  !insertmacro CoreTaskLine "<Principals><Principal id='Author'><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>"
  !insertmacro CoreTaskLine "<Settings>"
  !insertmacro CoreTaskLine "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>"
  !insertmacro CoreTaskLine "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"
  !insertmacro CoreTaskLine "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>"
  !insertmacro CoreTaskLine "<AllowHardTerminate>true</AllowHardTerminate>"
  !insertmacro CoreTaskLine "<StartWhenAvailable>true</StartWhenAvailable>"
  !insertmacro CoreTaskLine "<RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>"
  !insertmacro CoreTaskLine "<AllowStartOnDemand>true</AllowStartOnDemand>"
  !insertmacro CoreTaskLine "<Enabled>true</Enabled>"
  !insertmacro CoreTaskLine "<Hidden>true</Hidden>"
  !insertmacro CoreTaskLine "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"
  !insertmacro CoreTaskLine "<Priority>4</Priority>"
  !insertmacro CoreTaskLine "<RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>"
  !insertmacro CoreTaskLine "</Settings>"
  !insertmacro CoreTaskLine "<Actions Context='Author'><Exec><Command>$INSTDIR\resources\core-run.cmd</Command></Exec></Actions>"
  !insertmacro CoreTaskLine "</Task>"
  FileClose $2
  nsExec::Exec 'schtasks /Create /TN "PanicAlarmServerCore" /XML "$PLUGINSDIR\core-task.xml" /RU SYSTEM /F'
  Pop $0
  ${If} $0 == 0
    ; Tells the tray app that a background server is expected (it then attaches instead of starting a second server)
    FileOpen $2 "$APPDATA\PanicAlarmServer\core-enabled" w
    FileWrite $2 "1"
    FileClose $2
    nsExec::Exec 'schtasks /Run /TN "PanicAlarmServerCore"'
  ${Else}
    ; Not possible on this PC: the tray app runs the server itself, as before
    DetailPrint "Background server could not be set up (code $0) - the tray app will run the server."
    Delete "$APPDATA\PanicAlarmServer\core-enabled"
  ${EndIf}
!macroend

; Runs early in the uninstaller: remove the watchdog and autostart FIRST so nothing can restart the
; server, then stop every running copy (all logged-in Windows users) before the files are deleted.
!macro customUnInit
  nsExec::Exec 'schtasks /End /TN "PanicAlarmServerCore"'
  nsExec::Exec 'schtasks /Delete /TN "PanicAlarmServerCore" /F'
  nsExec::Exec 'schtasks /Delete /TN "PanicAlarmServerWatchdog" /F'
  SetRegView 64
  DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "PanicAlarmServer"
  nsExec::Exec 'taskkill /F /IM "PanicAlarmServer.exe"'
!macroend

!macro customUnInstall
  nsExec::Exec 'schtasks /Delete /TN "PanicAlarmServerCore" /F'
  ; The markers of the background server belong to this installation (the data itself is handled below)
  SetShellVarContext all
  Delete "$APPDATA\PanicAlarmServer\core-enabled"
  Delete "$APPDATA\PanicAlarmServer\core-runtime.json"
  Delete "$APPDATA\PanicAlarmServer\core-stopped.flag"
  Delete "$APPDATA\PanicAlarmServer\core-decision-pending"
  Delete "$APPDATA\PanicAlarmServer\core-skip-decision"
  nsExec::Exec 'schtasks /Delete /TN "PanicAlarmServerWatchdog" /F'
  nsExec::Exec 'taskkill /F /IM "PanicAlarmServer.exe"'
  DetailPrint "Removing Windows Firewall rules for Panic Alarm Server..."
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Panic Alarm Server"'
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Panic Alarm Server Port"'
  SetRegView 64
  DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "PanicAlarmServer"

  ; Real uninstall (an upgrade passes --updated and never gets here): ALWAYS ask whether to also delete
  ; the data. YES = clean start for a later install; NO = keep it for a future installation.
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete ALL Panic Alarm Server data on this computer?$\n$\nYES = remove everything (clean start; restore from a backup later if needed).$\nNO = keep the data for a future installation." IDNO keepData
    DetailPrint "Removing all Panic Alarm Server data..."
    ReadEnvStr $0 ProgramData
    ${If} $0 != ""
      RMDir /r "$0\PanicAlarmServer"
    ${EndIf}
    ; Every Windows user's own settings (plain cmd - no PowerShell / execution-policy bypass, which antivirus dislikes)
    nsExec::Exec 'cmd.exe /d /c for /d %u in ("%SystemDrive%\Users\*") do (rd /s /q "%u\AppData\Roaming\panic-alarm-server" 2>nul & del /f /q "%u\AppData\Local\PanicAlarm\server-stopped.flag" 2>nul)'
  keepData:
  ${endIf}
!macroend
