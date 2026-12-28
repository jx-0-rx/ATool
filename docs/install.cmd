@echo off
setlocal
rem ATool one-click installer for Windows: downloads the Node.js-only bootstrap and runs it.
where node >nul 2>nul
if errorlevel 1 (
  echo ATool needs Node.js 18 or newer. Install it from https://nodejs.org/ and run install.cmd again.
  if "%~1"=="" pause
  exit /b 1
)
set "BOOTSTRAP=%TEMP%\atool-bootstrap-%RANDOM%-%RANDOM%.mjs"
node -e "const fs=require('fs');fetch('https://github.com/jx-0-rx/ATool/releases/latest/download/atool-bootstrap.mjs').then(async r=>{if(!r.ok)throw new Error('HTTP '+r.status);fs.writeFileSync(process.argv[1],Buffer.from(await r.arrayBuffer()))}).catch(e=>{console.error(e.message);process.exit(1)})" "%BOOTSTRAP%"
if errorlevel 1 (
  echo Could not download the ATool bootstrap from GitHub.
  if "%~1"=="" pause
  exit /b 1
)
node "%BOOTSTRAP%" %*
set "CODE=%ERRORLEVEL%"
del "%BOOTSTRAP%" >nul 2>nul
if not "%CODE%"=="0" echo ATool could not be installed ^(exit code %CODE%^).
if "%~1"=="" pause
exit /b %CODE%