@echo off
rem ==============================================================
rem  Shared MySQL connection settings.
rem  Change the password ONLY in this file.
rem
rem  Used by: init-all-data.bat / rebuild-goods.bat / view-data.bat
rem  (the Chinese-named .bat files in this folder call this one)
rem
rem  Any value already present in the environment wins, so you can
rem  point a single run at another database without editing this:
rem      set MYSQL_DB=mama_shop_scratch then run init-all-data.bat
rem
rem  IMPORTANT: keep this file 100%% ASCII. cmd.exe reads .bat in the
rem  console code page (GBK on Chinese Windows); non-ASCII bytes get
rem  mis-decoded and can swallow the rest of the line.
rem ==============================================================

rem ---------- locate mysql.exe ----------
if not defined MYSQL_EXE (
  for /f "usebackq delims=" %%i in (`where mysql 2^>nul`) do if not defined MYSQL_EXE set "MYSQL_EXE=%%i"
)
if not defined MYSQL_EXE if exist "D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=D:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not defined MYSQL_EXE if exist "%ProgramFiles%\MySQL\MySQL Server 8.1\bin\mysql.exe" set "MYSQL_EXE=%ProgramFiles%\MySQL\MySQL Server 8.1\bin\mysql.exe"

rem ---------- connection ----------
if not defined MYSQL_HOST set "MYSQL_HOST=127.0.0.1"
if not defined MYSQL_PORT set "MYSQL_PORT=3306"
if not defined MYSQL_USER set "MYSQL_USER=root"
if not defined MYSQL_PWD  set "MYSQL_PWD=m240511"
if not defined MYSQL_DB   set "MYSQL_DB=mama_shop"

exit /b 0
