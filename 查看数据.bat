@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title muying - data viewer (utf8mb4 / no garbled text)

call "%~dp0_db-config.bat"
if not defined MYSQL_EXE (
  echo  [ERROR] mysql.exe not found.
  echo          Make sure MySQL 8.0 is installed, or set the path in _db-config.bat.
  pause
  exit /b 1
)

rem Root cause of garbled text: the mysql client on Chinese Windows
rem defaults to charset AUTO = GBK, while tables are utf8mb4. Always
rem pass --default-character-set=utf8mb4 together with chcp 65001.
chcp 65001 >nul

"!MYSQL_EXE!" -u !MYSQL_USER! -h !MYSQL_HOST! -P !MYSQL_PORT! --default-character-set=utf8mb4 -t -D !MYSQL_DB! < "%~dp0view-data.sql"

set "MYSQL_PWD="
echo.
echo  Done. Press any key to close.
pause >nul
