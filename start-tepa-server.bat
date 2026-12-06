@echo off
title TePa-Print Local LAN Server
echo Starting TePa-Print Multi-Device LAN Server on Port 8080...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 8080
pause
