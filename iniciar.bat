@echo off
chcp 65001 >nul
title Wiki Quartz - Resolucoes MPRJ
cd /d "%~dp0"

echo [1/2] Gerando conteudo da wiki em site\content\ ...
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" scripts\4_build_wiki.py
) else (
    python scripts\4_build_wiki.py
)
if errorlevel 1 (
    echo Erro ao gerar conteudo da wiki.
    pause
    exit /b 1
)

echo.
echo [2/2] Iniciando servidor local Quartz em http://localhost:8080 ...
echo (Pressione Ctrl+C para encerrar)
echo.
cd /d "%~dp0site"
if not exist "node_modules" (
    echo Instalando dependencias do Quartz pela primeira vez...
    call npm ci
)
start "" "http://localhost:8080"
node ./quartz/bootstrap-cli.mjs build --serve
pause
