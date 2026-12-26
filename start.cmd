@echo off
cd /d "%~dp0"
node bin/start-windows.js
if errorlevel 1 pause
