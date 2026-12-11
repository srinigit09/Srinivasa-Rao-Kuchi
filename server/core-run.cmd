@echo off
rem Panic Alarm Server - background server loop.
rem Run by the scheduled task "PanicAlarmServerCore" (account SYSTEM) at computer start-up, before anybody logs on,
rem and re-checked every minute. Starts the server again within seconds whenever it ends, for any reason,
rem except when an administrator stopped it on purpose (exit code 3).
setlocal
set "APPDIR=%~dp0.."
set "ELECTRON_RUN_AS_NODE=1"
cd /d "%APPDIR%"
:run
"%APPDIR%\PanicAlarmServer.exe" "%APPDIR%\resources\app.asar\server-headless.js"
if %ERRORLEVEL% EQU 3 exit /b 0
rem ping = a 5 second pause that also works without a console (timeout.exe does not)
ping -n 6 127.0.0.1 >nul
goto run
