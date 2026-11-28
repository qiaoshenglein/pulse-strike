@echo off
rem Pulse Strike - one-click tests. Double-click, or: test.bat [quick ^| all ^| list ^| step ids...]
rem The steps are in tools\test-plan.json (updated every round). Summary: tools\reports\test-summary-latest.md
chcp 65001 >nul
cd /d "%~dp0"
title Pulse Strike - tests
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 2
)
if not exist node_modules (
  echo node_modules missing - running npm install first...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 2
  )
)
node tools\runtests.mjs %*
set RESULT=%errorlevel%
if not "%1"=="list" start "" notepad "tools\reports\test-summary-latest.md"
pause
exit /b %RESULT%
