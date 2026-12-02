@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title Local Proxy - DeepSeek + MySQL (127.0.0.1:8787)

echo.
echo  ============================================================
echo   Local Proxy : DeepSeek-V3 + local MySQL
echo   Address     : http://127.0.0.1:8787
echo   Keep this window OPEN while using the preview panel.
echo   Press Ctrl+C to stop.
echo  ============================================================
echo.

rem ---------- 1) locate node.exe ----------
set "NODE_EXE="
for /f "usebackq delims=" %%i in (`where node 2^>nul`) do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "E:\node\node.exe" set "NODE_EXE=E:\node\node.exe"
if not defined NODE_EXE (
  for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if exist "%%~D\node.exe" set "NODE_EXE=%%~D\node.exe"
  )
)
if not defined NODE_EXE (
  echo  [ERROR] Node.js not found.
  echo  Install Node.js, or make sure WorkBuddy's bundled node.exe exists.
  echo.
  pause
  exit /b 1
)

rem ---------- 2) avoid duplicate start ----------
netstat -ano | findstr /R /C:":8787 .*LISTENING" >nul 2>&1
if !ERRORLEVEL! EQU 0 (
  echo  [INFO] Port 8787 is already listening.
  echo  The proxy may already be running - open http://127.0.0.1:8787/health to check.
  echo  If it returns JSON with "ok":true, you can close this window and use the app.
  echo.
  pause
  exit /b 0
)

echo  Node : !NODE_EXE!
echo  Work : %CD%
echo.
"!NODE_EXE!" "%~dp0proxy.js"
echo.
echo  Proxy stopped.
pause
