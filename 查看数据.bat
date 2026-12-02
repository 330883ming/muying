@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title mama_shop data viewer (utf8mb4 / no garbled text)

rem ---------- 1) locate mysql.exe ----------
set "MYSQL_EXE="
for /f "usebackq delims=" %%i in (`where mysql 2^>nul`) do if not defined MYSQL_EXE set "MYSQL_EXE=%%i"
if not defined MYSQL_EXE if exist "D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.1\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.1\bin\mysql.exe"
if not defined MYSQL_EXE (
  echo  [ERROR] mysql.exe not found.
  echo  Make sure MySQL 8.0 is installed, then run this bat again.
  pause
  exit /b 1
)

rem ---------- 2) switch console to UTF-8 so Chinese never garbles ----------
rem  Root cause of garbled text: the mysql client on Chinese Windows defaults
rem  to charset AUTO = GBK, while tables are utf8mb4. Always pass
rem  --default-character-set=utf8mb4 together with chcp 65001.
chcp 65001 >nul

rem ---------- 3) run the query with explicit utf8mb4 ----------
rem  Password: change it here if your MySQL root password is different.
set "MYSQL_PWD=m240511"
"!MYSQL_EXE!" -u root -h 127.0.0.1 -P 3306 --default-character-set=utf8mb4 -t -D mama_shop < "%~dp0view-data.sql"
set "MYSQL_PWD="

echo.
echo  Done. Press any key to close.
pause >nul
