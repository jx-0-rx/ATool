@echo off
setlocal
rem ATool one-click installer for Windows (downloads the latest release installer).
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/jx-0-rx/ATool/releases/latest/download/install-online.ps1 | iex"
if errorlevel 1 exit /b %errorlevel%