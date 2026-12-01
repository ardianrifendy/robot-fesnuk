@echo off
chcp 65001 > nul
title FB Poster Studio V4 (Material Pastel)
color 0B
echo ========================================================
echo   FB Poster Studio V4 - Marketplace ^& Group Automation
echo ========================================================
echo.
if not exist "node_modules\" (
    echo [1/2] Menginstal paket pertama kali, mohon tunggu...
    call npm install
)
echo Membuka Dashboard di browser default Anda...
echo Biarkan jendela ini tetap terbuka selama aplikasi dipakai!
echo ========================================================
start "" "http://localhost:3000"
node --watch-path=src --watch-path=server.js server.js
pause
