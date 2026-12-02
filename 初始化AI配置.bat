@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title init AI scene config (t_ai_config)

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

rem ---------- 3) run sql (idempotent: CREATE TABLE IF NOT EXISTS + INSERT IGNORE) ----------
rem  Password: change it here if your MySQL root password differs.
set "MYSQL_PWD=m240511"
"!MYSQL_EXE!" -u root -h 127.0.0.1 -P 3306 --default-character-set=utf8mb4 -D mama_shop < "%~dp0init-ai-config.sql"
set "MYSQL_PWD="

echo.
echo  Done. 运营端「系统设置 - AI 配置」所需数据表 t_ai_config 已就绪（重复执行不会覆盖已有配置）。
pause >nul
