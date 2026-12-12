' Panic Alarm Server watchdog (Windows). Run every minute by a scheduled task for any logged-in user.
' Starts the server again if THIS user's copy is not running (crash, Task Manager kill, ...),
' or after 3 minutes (180 seconds) if the admin deliberately stopped it.
' If another user's session already runs the server, the extra copy simply stands by and takes over
' automatically when that session ends.
Option Explicit
Const EXE_NAME  = "PanicAlarmServer.exe"
Const FLAG_NAME = "server-stopped.flag"

Dim sh, fso, flag, exePath, wmi, procs, p, owner, domain, me, flagFile, ageSec
Set sh  = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

flag = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\PanicAlarm\" & FLAG_NAME
If fso.FileExists(flag) Then
  On Error Resume Next
  Set flagFile = fso.GetFile(flag)
  ageSec = DateDiff("s", flagFile.DateLastModified, Now)
  On Error GoTo 0
  If ageSec < 180 Then
    WScript.Quit 0
  Else
    On Error Resume Next
    fso.DeleteFile flag, True
    On Error GoTo 0
  End If
End If

me = LCase(sh.ExpandEnvironmentStrings("%USERNAME%"))
On Error Resume Next
Set wmi   = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("Select * From Win32_Process Where Name = '" & EXE_NAME & "'")
If Err.Number = 0 Then
  For Each p In procs
    owner = "" : domain = ""
    p.GetOwner owner, domain
    If LCase(owner) = me Then WScript.Quit 0
  Next
End If
On Error GoTo 0

' resources\watchdog.vbs  ->  <install dir>\PanicAlarmServer.exe
exePath = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)) & "\" & EXE_NAME
' --watchdog: started by the system, no person present - the app must not open any window or ask anything
If fso.FileExists(exePath) Then sh.Run """" & exePath & """ --watchdog", 1, False
