@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title init baby symptom knowledge base (t_baby_symptom)

rem ---------- 1) locate mysql.exe ----------
set "MYSQL_EXE="
for /f "usebackq delims=" %%i in (`where mysql 2^>nul`) do if not defined MYSQL_EXE set "MYSQL_EXE=%%i"
if not defined MYSQL_EXE if exist "D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "D:\Program Files\MySQL\MySQL Server 8.1\bin\mysql.exe" set "MYSQL_EXE=D:\Program Files\MySQL\MySQL Server 8.1\bin\mysql.exe"
if not defined MYSQL_EXE (
  echo  [ERROR] mysql.exe not found. Please install MySQL 8.0 and run again.
  pause
  exit /b 1
)

rem ---------- 2) UTF-8 console ----------
chcp 65001 >nul

rem ---------- 3) run sql (idempotent: re-run is safe, name 唯一键覆盖更新) ----------
rem  Password: change it here if your MySQL root password differs.
set "MYSQL_PWD=m240511"
"!MYSQL_EXE!" -u root -h 127.0.0.1 -P 3306 --default-character-set=utf8mb4 -D mama_shop < "%~dp0init-symptom.sql"
set "MYSQL_PWD="

echo.
echo  Done. 运营端「知识库管理 - 婴儿症状知识库」所需数据已就绪（重复执行不会产生重复数据）。
pause >nul
