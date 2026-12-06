@echo off
chcp 65001 >nul
title Wiki Quartz - Resolucoes MPRJ
cd /d "%~dp0"

set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"

echo [1/3] Gerando indice leve do Assistente IA (ai-index.json)...
"%PY%" scripts\4_build_ai_index.py
if errorlevel 1 (
    echo Erro ao gerar indice do Assistente IA.
    pause
    exit /b 1
)

echo.
echo [2/3] Gerando conteudo da wiki em site\content\ ...
"%PY%" scripts\4_build_wiki.py
if errorlevel 1 (
    echo Erro ao gerar conteudo da wiki.
    pause
    exit /b 1
)

echo.
echo [3/3] Iniciando servidor local Quartz em http://localhost:8080 ...
echo (Pressione Ctrl+C para encerrar)
echo.
set "NODE_OPTIONS=--max-old-space-size=4096"
cd /d "%~dp0site"
if not exist "node_modules" (
    echo Instalando dependencias do Quartz pela primeira vez...
    call npm ci
)
start "" "http://localhost:8080"
node ./quartz/bootstrap-cli.mjs build --serve
pause
