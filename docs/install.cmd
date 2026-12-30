@echo off
setlocal
rem ATool one-click installer for Windows: downloads the Node.js-only bootstrap and runs it.
where node >nul 2>nul
if errorlevel 1 (
  echo ATool needs Node.js 18 or newer. Install it from https://nodejs.org/ and run install.cmd again.
  if "%~1"=="" pause
  exit /b 1
)
set "BOOTSTRAP_DIR=%TEMP%\atool-bootstrap-%RANDOM%-%RANDOM%"
set "BOOTSTRAP=%BOOTSTRAP_DIR%\atool-bootstrap.mjs"
node -e "const fs=require('fs'),path=require('path'),crypto=require('crypto');const file=process.argv[1];fs.mkdirSync(path.dirname(file),{recursive:true});const url='https://github.com/jx-0-rx/ATool/releases/latest/download/atool-bootstrap.mjs';(async()=>{const r=await fetch(url);if(!r.ok)throw new Error('HTTP '+r.status);const buf=Buffer.from(await r.arrayBuffer());const actual=crypto.createHash('sha256').update(buf).digest('hex');const expected=(process.env.ATOOL_BOOTSTRAP_SHA256||'').trim().toLowerCase();if(expected){if(actual!==expected)throw new Error('SHA-256 mismatch for atool-bootstrap.mjs');console.error('Verified SHA-256 for atool-bootstrap.mjs.');}else{try{const api=await fetch('https://api.github.com/repos/jx-0-rx/ATool/releases/latest',{headers:{Accept:'application/vnd.github+json','User-Agent':'ATool-install-cmd'}});if(api.ok){const j=await api.json();const a=(j.assets||[]).find(x=>x.name==='atool-bootstrap.mjs');const d=a&&typeof a.digest==='string'&&a.digest.startsWith('sha256:')?a.digest.slice(7).toLowerCase():'';if(d&&d!==actual)throw new Error('SHA-256 mismatch for atool-bootstrap.mjs (release digest)');console.error(d?'Verified SHA-256 for atool-bootstrap.mjs.':'Warning: release digest unavailable; bootstrap fetched over HTTPS without integrity check.');}else console.error('Warning: could not verify bootstrap integrity (GitHub API HTTP '+api.status+').');}catch(e){if(String(e.message).includes('mismatch'))throw e;console.error('Warning: could not verify bootstrap integrity: '+e.message);}}fs.writeFileSync(file,buf)})().catch(e=>{console.error(e.message);process.exit(1)})" "%BOOTSTRAP%"
if errorlevel 1 (
  echo Could not download or verify the ATool bootstrap from GitHub.
  if "%~1"=="" pause
  exit /b 1
)
node "%BOOTSTRAP%" %*
set "CODE=%ERRORLEVEL%"
del "%BOOTSTRAP%" >nul 2>nul
rmdir "%BOOTSTRAP_DIR%" >nul 2>nul
if not "%CODE%"=="0" echo ATool could not be installed ^(exit code %CODE%^).
if "%~1"=="" pause
exit /b %CODE%
