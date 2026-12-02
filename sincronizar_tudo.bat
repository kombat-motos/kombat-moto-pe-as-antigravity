@echo off
title Sincronizacao Kombat Moto Pecas - GitHub e Google Drive
chcp 65001 >nul
cls

echo ========================================================
echo   SINCRONIZAÇÃO KOMBAT MOTO PEÇAS (CASA ^<--^> LOJA)
echo   GitHub (origin/main) ^<--^> Google Drive
echo ========================================================
echo.

set "SYNC_SCRIPT=%~dp0scripts\sync_all.ps1"
if not exist "%SYNC_SCRIPT%" set "SYNC_SCRIPT=%USERPROFILE%\OneDrive\Documentos\antigravity1\scripts\sync_all.ps1"
if not exist "%SYNC_SCRIPT%" set "SYNC_SCRIPT=%USERPROFILE%\Documents\antigravity1\scripts\sync_all.ps1"
if not exist "%SYNC_SCRIPT%" set "SYNC_SCRIPT=G:\Meu Drive\antigravity1\scripts\sync_all.ps1"

if not exist "%SYNC_SCRIPT%" (
    echo [ERRO] Script sync_all.ps1 nao encontrado no computador!
    echo Verifique se a pasta antigravity1 existe em Documentos ou no Google Drive.
    echo.
    pause
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SYNC_SCRIPT%"

echo.
echo Pressione qualquer tecla para fechar esta janela...
pause >nul
