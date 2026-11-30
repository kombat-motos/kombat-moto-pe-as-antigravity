@echo off
title Sincronizacao Kombat Moto Pecas - GitHub e Google Drive
chcp 65001 >nul
cls

echo ========================================================
echo   SINCRONIZAÇÃO KOMBAT MOTO PEÇAS (CASA ^<--^> LOJA)
echo   GitHub (origin/main) ^<--^> Google Drive
echo ========================================================
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\sync_all.ps1"

echo.
echo Pressione qualquer tecla para fechar esta janela...
pause >nul
