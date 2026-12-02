@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title muying - rebuild goods data (223 baseline rows, destructive)

call "%~dp0_db-config.bat"
if not defined MYSQL_EXE (
  echo  [ERROR] mysql.exe not found. Install MySQL 8.0, or set the path in _db-config.bat.
  pause
  exit /b 1
)

echo.
echo  WARNING: this DELETES every row in t_goods and re-inserts the
echo           223 baseline rows (with brand / tags). Goods added by
echo           hand, including the cart demo goods (id 226-231), are
echo           LOST. Run the full data init instead if you also want
echo           the cart demo goods back.
echo.
set "ANS="
set /p "ANS= Continue? (Y/N): "
if /i not "!ANS!"=="Y" (
  echo  Cancelled.
  pause
  exit /b 0
)

chcp 65001 >nul

"!MYSQL_EXE!" -u !MYSQL_USER! -h !MYSQL_HOST! -P !MYSQL_PORT! --default-character-set=utf8mb4 -D !MYSQL_DB! < "%~dp0rebuild-goods.sql"
if errorlevel 1 (
  echo.
  echo  [FAILED] see the error above.
) else (
  echo.
  echo  [OK] t_goods rebuilt with the 223 baseline rows.
)

set "MYSQL_PWD="
echo.
echo  Done. Press any key to close.
pause >nul
