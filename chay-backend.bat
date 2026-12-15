@echo off
rem Emerald Bao Vinh VR360 - start the API backend (double-click). Close this window = stop the backend.
cd /d "%~dp0"
if not exist node_modules (
  echo Cai dat thu vien lan dau...
  call npm install --no-fund --no-audit || goto :err
)
node server.js
:err
echo.
echo Backend da dung. Nhan phim bat ky de dong cua so.
pause >nul
