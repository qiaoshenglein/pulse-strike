@echo off
rem Pulse Strike - manual testing: starts the multiplayer server (port 8080) and the dev page (port 5173),
rem then opens the game and the admin page. Close the two black windows to stop.
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 2
)
start "Pulse Strike - server (8080)" cmd /k npm run server
start "Pulse Strike - page (5173)" cmd /k npm run dev
echo Waiting for the server and page to start...
timeout /t 8 /nobreak >nul
start "" "http://localhost:5173/"
start "" "http://localhost:8080/admin"
echo.
echo Game:  http://localhost:5173/
echo Admin: http://localhost:8080/admin   (password is printed in the server window)
echo Second player: open http://localhost:5173/ in a private / InPrivate window.
echo.
pause
