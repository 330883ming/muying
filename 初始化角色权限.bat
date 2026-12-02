@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title init roles and ai config (t_role / t_role_perm / t_ai_model / t_ai_assist_role)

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

rem ---------- 3) run sql (idempotent: 建表 / 种子 / 员工角色回填都可重复执行) ----------
rem  Password: change it here if your MySQL root password differs.
set "MYSQL_PWD=m240511"
"!MYSQL_EXE!" -u root -h 127.0.0.1 -P 3306 --default-character-set=utf8mb4 -D mama_shop < "%~dp0init-role-ai.sql"
set "MYSQL_PWD="

echo.
echo  Done. 角色权限与 AI 配置已落库：
echo    t_role            角色（4 个内置 + 员工表里的自建角色）
echo    t_role_perm       角色 x 页面权限（ops 为操作权限数组）
echo    t_ai_model        大模型槽位（地址 / 版本 / 密钥 / 采样参数）
echo    t_ai_assist_role  运营小助手按角色的人设
echo    t_employee.role_id 员工所属角色外键
echo.
echo  首次打开运营端会自动把默认权限写进 t_role_perm，无需手工导入。
pause >nul
