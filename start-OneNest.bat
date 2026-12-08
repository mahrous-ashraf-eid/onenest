@echo off
rem ASCII only on purpose: Arabic text is printed by start-app.js (cmd can break on non-ASCII lines in .bat files).
chcp 65001 >nul 2>nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js is not installed.  / Node.js mesh matsatab.
  echo Install the LTS version 22 from https://nodejs.org  then run this file again.
  echo Nazzel nos-xet 22 LTS men nodejs.org, satebha, we shaghal el-file da tani.
  start "" "https://nodejs.org/en/download"
  echo.
  pause
  exit /b 1
)
node "%~dp0start-app.js"
if errorlevel 1 pause
endlocal
