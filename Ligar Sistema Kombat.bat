@echo off
title Servidor Kombat Moto Pecas
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================================
echo   ATUALIZANDO KOMBAT MOTO PECAS (LOJA ^<--^> CASA)...
echo ========================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\sync_all.ps1" -Mode pull

echo.
echo Ligando o ERP da Kombat Moto... Aguarde uns segundos.
echo.

:: Abre o navegador Chrome no endereco do sistema diretamente na porta oficial do servidor
start chrome http://localhost:3001

:: Inicia o servidor e o deixa aberto para voce ver se tem algum erro
call npm run dev

pause
