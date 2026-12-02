@echo off
title Sincronizacao Kombat Moto Pecas - GitHub e Google Drive
chcp 65001 >nul
cls

echo ========================================================
echo   SINCRONIZACAO KOMBAT MOTO PECAS (CASA ^<--^> LOJA)
echo   GitHub (origin/main) ^<--^> Google Drive
echo ========================================================
echo.

set "SYNC_SCRIPT="

if exist "%~dp0scripts\sync_all.ps1" set "SYNC_SCRIPT=%~dp0scripts\sync_all.ps1"
if not defined SYNC_SCRIPT if exist "%USERPROFILE%\OneDrive\Documentos\antigravity1\scripts\sync_all.ps1" set "SYNC_SCRIPT=%USERPROFILE%\OneDrive\Documentos\antigravity1\scripts\sync_all.ps1"
if not defined SYNC_SCRIPT if exist "%USERPROFILE%\OneDrive\Documents\antigravity1\scripts\sync_all.ps1" set "SYNC_SCRIPT=%USERPROFILE%\OneDrive\Documents\antigravity1\scripts\sync_all.ps1"
if not defined SYNC_SCRIPT if exist "%USERPROFILE%\Documents\antigravity1\scripts\sync_all.ps1" set "SYNC_SCRIPT=%USERPROFILE%\Documents\antigravity1\scripts\sync_all.ps1"
if not defined SYNC_SCRIPT if exist "%USERPROFILE%\Documentos\antigravity1\scripts\sync_all.ps1" set "SYNC_SCRIPT=%USERPROFILE%\Documentos\antigravity1\scripts\sync_all.ps1"
if not defined SYNC_SCRIPT if exist "C:\antigravity1\scripts\sync_all.ps1" set "SYNC_SCRIPT=C:\antigravity1\scripts\sync_all.ps1"

if not defined SYNC_SCRIPT (
    for %%D in (G H I J K D E F) do (
        if not defined SYNC_SCRIPT if exist "%%D:\Meu Drive\antigravity1\scripts\sync_all.ps1" set "SYNC_SCRIPT=%%D:\Meu Drive\antigravity1\scripts\sync_all.ps1"
        if not defined SYNC_SCRIPT if exist "%%D:\My Drive\antigravity1\scripts\sync_all.ps1" set "SYNC_SCRIPT=%%D:\My Drive\antigravity1\scripts\sync_all.ps1"
    )
)

if not defined SYNC_SCRIPT (
    echo [AVISO] Pasta antigravity1 ainda nao encontrada neste PC. Baixando do GitHub automaticamente...
    if exist "%USERPROFILE%\OneDrive\Documentos" (
        git clone "https://github.com/kombat-motos/kombat-moto-pe-as-antigravity.git" "%USERPROFILE%\OneDrive\Documentos\antigravity1"
        set "SYNC_SCRIPT=%USERPROFILE%\OneDrive\Documentos\antigravity1\scripts\sync_all.ps1"
    ) else (
        git clone "https://github.com/kombat-motos/kombat-moto-pe-as-antigravity.git" "%USERPROFILE%\Documents\antigravity1"
        set "SYNC_SCRIPT=%USERPROFILE%\Documents\antigravity1\scripts\sync_all.ps1"
    )
)

if not exist "%SYNC_SCRIPT%" (
    echo [ERRO] Nao foi possivel localizar ou baixar o script sync_all.ps1!
    echo Verifique sua conexao com a internet ou se o Git esta instalado.
    echo.
    pause
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Unblock-File -Path '%~f0' -ErrorAction SilentlyContinue; & '%SYNC_SCRIPT%' -AutoCommit"

echo.
echo Pressione qualquer tecla para fechar esta janela...
pause >nul
