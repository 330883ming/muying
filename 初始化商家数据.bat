@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title init merchants (t_merchant + goods owner + demo orders)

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

rem ---------- 3) run sql (idempotent: 商家表 / 商品归属 / 演示订单都可重复执行) ----------
rem  Password: change it here if your MySQL root password differs.
set "MYSQL_PWD=m240511"
"!MYSQL_EXE!" -u root -h 127.0.0.1 -P 3306 --default-character-set=utf8mb4 -D mama_shop < "%~dp0init-merchant.sql"
set "MYSQL_PWD="

echo.
echo  Done. 商家表 t_merchant + 商品归属 t_goods.merchant_id 已就绪。
echo  演示订单 MMS2026xxxx / 售后单 AS2026xxxx 重复执行不会翻倍。
echo  运营端「商家管理 - 商品统计」的字段由 t_goods / t_orders / t_order_aftersale 实时聚合。
pause >nul
