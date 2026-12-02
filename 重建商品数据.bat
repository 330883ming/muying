@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title rebuild goods data (DELETE all rows, re-insert 223 rows with brand)

rem ---------- 1) locate mysql.exe ----------
set "MYSQL_EXE="
for /f "usebackq delims=" %%i in (`where mysql 2^>nul`) do if not defined MYSQL_EXE set "MYSQL_EXE=%%i"
if not defined MYSQL_EXE if exist "D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.1\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.1\bin\mysql.exe"
if not defined MYSQL_EXE (
  echo  [ERROR] mysql.exe not found. Please install MySQL 8.0 and run again.
  pause
  exit /b 1
)

rem ---------- 2) confirm (destructive) ----------
echo.
echo  WARNING: this will DELETE all rows in t_goods
echo           and re-insert the 223 baseline rows (with brand).
echo           Any manual edits to the goods table will be LOST.
echo.
set "ANS="
set /p "ANS= Continue? (Y/N): "
if /i not "!ANS!"=="Y" (
  echo  Cancelled.
  pause
  exit /b 0
)

rem ---------- 3) UTF-8 console ----------
chcp 65001 >nul

rem ---------- 4) run rebuild sql (wrapped in a transaction) ----------
rem  Password: change it here if your MySQL root password differs.
set "MYSQL_PWD=m240511"
"!MYSQL_EXE!" -u root -h 127.0.0.1 -P 3306 --default-character-set=utf8mb4 -D mama_shop < "%~dp0rebuild-goods.sql"
set "MYSQL_PWD="

echo.
echo  Done. Press any key to close.
pause >nul
