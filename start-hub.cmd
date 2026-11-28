@echo off
rem Starts Agent Hub in the background (if not already running) and opens the web UI.
cd /d "%~dp0"
node bin\hub.js channels >nul
start "" http://127.0.0.1:7420
