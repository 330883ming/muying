@echo off
rem Wrapper used by Windows Task Scheduler to run the local service detached.
cd /d "%~dp0"
set "NODE_EXE="
if exist "E:\node\node.exe" set "NODE_EXE=E:\node\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do if exist "%%~D\node.exe" if not defined NODE_EXE set "NODE_EXE=%%~D\node.exe"
if not defined NODE_EXE exit /b 1
"%NODE_EXE%" proxy.js >> "%~dp0proxy.log" 2>&1
