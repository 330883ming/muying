@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title muying - init all demo data (33 scripts, idempotent)

call "%~dp0_db-config.bat"
if not defined MYSQL_EXE (
  echo  [ERROR] mysql.exe not found.
  echo          Install MySQL 8.0, or set the path in _db-config.bat.
  echo.
  pause
  exit /b 1
)

rem Console must be UTF-8: the MySQL client defaults to GBK on Chinese
rem Windows while every table is utf8mb4. Without this flag Chinese is
rem written as mojibake and never recovers.
chcp 65001 >nul

echo.
echo  ==============================================================
echo   Init all demo data
echo   Database : %MYSQL_HOST%:%MYSQL_PORT% / %MYSQL_DB%
echo   Scripts  : 33
echo  --------------------------------------------------------------
echo   Order matters:
echo     1) create database and base tables
echo     2) seed per module (merchant, community, comments, AI, flow)
echo     3) rebuild 223 goods, then cart demo goods, then compositions
echo     4) apply upgrade patches
echo   Every script is idempotent - running this twice is safe.
echo  ==============================================================
echo.

rem ---------- ordered script list ----------
rem  init-orders MUST run before init-merchant: demo orders own ids
rem  100-109, so the 170 merchant orders (auto increment) start at
rem  110 and never collide with the range init-orders deletes.
rem  init-composition MUST run after rebuild-goods: it fills
rem  compositions for goods that already exist.
set "SQLS=init-db.sql init-aftersale.sql init-orders.sql init-merchant.sql init-community.sql init-note-fields.sql init-comment.sql init-review-state.sql init-aftersale-flow.sql init-social.sql init-employee.sql init-ai-config.sql init-role-ai.sql init-ai-rule.sql init-ai-stat.sql init-flow-config.sql init-flow.sql init-city-tier.sql init-exp-std.sql init-kb-service.sql init-symptom.sql init-cs-session.sql init-cs-message.sql rebuild-goods.sql init-cart-demo.sql init-composition.sql upgrade-users-login.sql upgrade-membership.sql upgrade-activity.sql upgrade-goods-meta.sql upgrade-goods-images.sql upgrade-flow-multistage.sql upgrade-flow-invoice.sql"

set /a n=0
set /a failn=0
for %%f in (%SQLS%) do (
  set /a n+=1
  if not exist "%%f" (
    echo   MISSING  %%f
    set /a failn+=1
  ) else (
    echo   [!n!] %%f
    "!MYSQL_EXE!" -u !MYSQL_USER! -h !MYSQL_HOST! -P !MYSQL_PORT! --default-character-set=utf8mb4 -D !MYSQL_DB! < "%%f"
    if errorlevel 1 (
      echo        ^> FAILED: %%f
      set /a failn+=1
    )
  )
)

set "MYSQL_PWD="
echo.
if !failn! EQU 0 (
  echo  [OK] all !n! scripts finished.
  echo       Open the admin console and log in with an employee account.
) else (
  echo  [WARN] !failn! of !n! scripts failed - see the messages above.
)
echo.
pause
