' Panic Alarm Client watchdog (Windows). Run every minute by a scheduled task for any logged-in user.
' Starts the client again if THIS user's copy is not running (crash, Task Manager kill, ...),
' unless the user deliberately quit it (marker file written by the app's confirmed Quit).
Option Explicit
Const EXE_NAME  = "PanicAlarmClient.exe"
Const FLAG_NAME = "client-stopped.flag"

Dim sh, fso, flag, exePath, wmi, procs, p, owner, domain, curUser
Set sh  = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

flag = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\PanicAlarm\" & FLAG_NAME
If fso.FileExists(flag) Then WScript.Quit 0

curUser = LCase(sh.ExpandEnvironmentStrings("%USERNAME%"))
On Error Resume Next
Set wmi   = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("Select * From Win32_Process Where Name = '" & EXE_NAME & "'")
If Err.Number = 0 Then
  For Each p In procs
    owner = "" : domain = ""
    p.GetOwner owner, domain
    If LCase(owner) = curUser Then WScript.Quit 0
  Next
End If
On Error GoTo 0

' resources\watchdog.vbs  ->  <install dir>\PanicAlarmClient.exe
exePath = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)) & "\" & EXE_NAME
' --watchdog: started by the system, no person present - the app must not ask anything
If fso.FileExists(exePath) Then sh.Run """" & exePath & """ --watchdog", 1, False
