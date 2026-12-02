@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title MamaShop Launcher - App + Local Proxy

echo.
echo  ================================================================
echo   MamaShop : one-click launch
echo   Start local proxy (if needed) and open the app in browser.
echo  ================================================================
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
  echo  [ERROR] Node.js not found. Cannot start the local proxy.
  echo  The app will still open, but database test / DeepSeek in preview will fail.
  echo.
  goto OPEN_APP
)

rem ---------- 2) start proxy if not running ----------
netstat -ano | findstr /R /C:":8787 .*LISTENING" >nul 2>&1
if !ERRORLEVEL! EQU 0 (
  echo  [OK] Local proxy is already running at 127.0.0.1:8787
  goto OPEN_APP
)

echo  [..] Starting local service (silent, no console window)...
start "" /b wscript "%~dp0启动本地代理.vbs"

set "READY="
for /L %%i in (1,1,25) do (
  if not defined READY (
    curl.exe -s -f -o nul http://127.0.0.1:8787/health >nul 2>&1
    if !ERRORLEVEL! EQU 0 set "READY=1"
    if not defined READY ping -n 2 127.0.0.1 >nul 2>&1
  )
)
if defined READY (
  echo  [OK] Local service ready: http://127.0.0.1:8787
) else (
  echo  [WARN] Local service did not respond in time.
  echo         Fallback: opening portal.html directly ^(database test will be unavailable^).
  echo.
  start "" "%~dp0portal.html"
  ping -n 5 127.0.0.1 >nul 2>&1
  exit /b 0
)
echo.

:OPEN_APP
echo  [..] Opening the app in your default browser...
start "" "http://127.0.0.1:8787/portal.html"
echo  [OK] Done.
echo.
echo  Notes:
echo   - The service runs in the background with no window; it also starts at login.
echo   - Address: http://127.0.0.1:8787/portal.html  (same origin, no CORS/CSP limits)
echo   - To stop it: run 关闭本地服务.bat
echo.
ping -n 6 127.0.0.1 >nul 2>&1
