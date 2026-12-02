@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title init social data (t_favorite + t_follow)

rem ---------- 1) locate mysql.exe ----------
set "MYSQL_EXE="
for /f "usebackq delims=" %%i in (`where mysql 2^>nul`) do if not defined MYSQL_EXE set "MYSQL_EXE=%%i"
if not defined MYSQL_EXE if exist "D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE (
  echo  [ERROR] mysql.exe not found. Please install MySQL 8.0 and run again.
  pause
  exit /b 1
)

rem ---------- 2) UTF-8 console ----------
chcp 65001 >nul

rem ---------- 3) run sql (idempotent: INSERT IGNORE, no duplicates on rerun) ----------
set "MYSQL_PWD=m240511"
"!MYSQL_EXE!" -u root -h 127.0.0.1 -P 3306 --default-character-set=utf8mb4 -D mama_shop < "%~dp0init-social.sql"
set "MYSQL_PWD="

echo.
echo  Done. 统一收藏表 t_favorite + 关注表 t_follow 已就绪。
echo  演示数据重复执行不会翻倍。
echo  App 我的 - 收藏 分七类；我的关注 / 我的粉丝 与收藏同级。
pause >nul
