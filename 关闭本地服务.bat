@echo off
setlocal EnableExtensions
title MamaShop - Stop Local Service

set "FOUND="
for /f "tokens=5" %%a in ('netstat -ano -p tcp ^| findstr /R /C:":8787 .*LISTENING"') do (
  set "FOUND=1"
  taskkill /F /PID %%a >nul 2>&1
  echo  [OK] Stopped local service, pid %%a
)

if not defined FOUND (
  echo  [i] Local service is not running on port 8787.
) else (
  echo.
  echo  Note: it will start again automatically at next login.
  echo        To disable that, delete this file:
  echo        %%APPDATA%%\Microsoft\Windows\Start Menu\Programs\Startup\MamaShopLocalService.vbs
)

echo.
ping -n 4 127.0.0.1 >nul 2>&1
