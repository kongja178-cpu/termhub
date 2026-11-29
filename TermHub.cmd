@echo off
rem Double-click to start TermHub (no terminal window stays open).
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if not exist "dist\main.js" call npm run build
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
