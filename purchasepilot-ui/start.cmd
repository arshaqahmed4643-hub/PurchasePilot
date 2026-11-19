@echo off
setlocal
cd /d "%~dp0"

set "NODE_EXE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if exist "%NODE_EXE%" goto run

where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js from https://nodejs.org/ and run start.cmd again.
  exit /b 1
)
set "NODE_EXE=node.exe"

:run
"%NODE_EXE%" server.mjs

