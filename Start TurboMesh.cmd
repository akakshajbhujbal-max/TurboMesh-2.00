@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Node.js 22.12 or newer is required. Install it from https://nodejs.org and run this again.
  goto :failed
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing the components TurboMesh needs. This downloads about 500 MB once.
  call npm install || goto :failed
  node "node_modules\electron\install.js" || goto :failed
)
call npm start || goto :failed
exit /b 0
:failed
echo.
echo TurboMesh could not start. The messages above explain why.
pause
exit /b 1
