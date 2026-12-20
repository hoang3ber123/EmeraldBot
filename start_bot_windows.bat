@echo off
cd /d "%~dp0"

echo ==========================================
echo    Pokemon Emerald Battle Bot (v2.1)
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed on this PC.
    echo Please download and install Node.js (LTS) from:
    echo   https://nodejs.org/
    echo.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [Setup] First run: installing dependencies ^(npm install^)...
    call npm install
    if errorlevel 1 (
        echo.
        echo [ERROR] npm install failed. Please check your internet connection.
        pause
        exit /b 1
    )
    echo.
)

echo Select Bot Mode:
echo   [1] OPEN Mode  ^(Default - bot sees your party^)
echo   [2] BLIND Mode ^(Fog of War - bot predicts unseen Pokemon^)
echo.
set "choice="
set /p "choice=Enter choice [1 or 2, Enter = 1]: "

if "%choice%"=="2" (
    set "BOT_MODE=BLIND"
) else if "%choice%"=="1" (
    set "BOT_MODE=OPEN"
) else if "%choice%"=="" (
    set "BOT_MODE=OPEN"
) else (
    echo [INFO] Invalid choice "%choice%", defaulting to OPEN Mode.
    set "BOT_MODE=OPEN"
)

set "LUA_SCRIPT=%cd%\lua\emerald_bridge.lua"
set "LUA_SCRIPT=%LUA_SCRIPT:\=/%"
set "DOFILE_CMD=dofile("%LUA_SCRIPT%")"

set "CLIP_MSG="
powershell -NoProfile -Command "Set-Clipboard -Value $env:DOFILE_CMD" >nul 2>nul
if not errorlevel 1 (
    set "CLIP_MSG= ^(auto-copied to clipboard!^)"
)

echo.
echo ------------------------------------------
echo Starting server ^(%BOT_MODE% Mode^) at 127.0.0.1:8765...
echo mGBA load command%CLIP_MSG%:
echo   %DOFILE_CMD%
echo.
echo Next steps in mGBA:
echo   1. Load Pokemon Emerald ^(US - BPEE^) ROM.
echo   2. Open Tools -^> Scripting... -^> click the '^>' box -^> Ctrl+V -^> Enter.
echo   ^(Or use File -^> Load script... and select lua\emerald_bridge.lua^)
echo.
echo To stop the bot: press Ctrl+C or close this window.
echo ------------------------------------------
echo.

call npm run server
if errorlevel 1 (
    echo.
    echo [ERROR] Server exited unexpectedly.
    pause
)
pause
