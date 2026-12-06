@echo off
chcp 65001 >nul
title Sincronizar Resolucoes MPRJ
cd /d "%~dp0"

set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"

echo [1/4] Sincronizacao incremental com o portal do MPRJ...
"%PY%" scripts\1_sync.py --incremental
if errorlevel 1 goto :erro

echo [2/4] Convertendo documentos novos ou alterados para Markdown...
"%PY%" scripts\2_build_md.py
if errorlevel 1 goto :erro

echo [3/4] Atualizando grafo bidirecional e indice...
"%PY%" scripts\3_link_graph.py
if errorlevel 1 goto :erro

echo [4/4] Validando integridade do repositorio...
"%PY%" scripts\validate.py
if errorlevel 1 goto :erro

git diff --quiet resolucoes/ graph/ data/state.json data/erros.json
if %errorlevel%==0 (
    for /f %%i in ('git ls-files --others --exclude-standard resolucoes/ graph/ data/state.json data/erros.json') do goto :commit
    echo.
    echo Nenhuma resolucao nova ou alterada encontrada. Repositorio ja esta atualizado!
    pause
    exit /b 0
)

:commit
echo.
echo Alteracoes detectadas! Fazendo commit e push (dispara rebuild automatico da Wiki no GitHub Pages)...
git add resolucoes/ graph/ data/state.json data/erros.json
for /f "tokens=1-3 delims=/ " %%a in ('date /t') do set "DATA_HOJE=%%c-%%b-%%a"
git commit -m "chore(sync): atualiza resolucoes GPGJ do MPRJ (%DATA_HOJE%)"
git push origin main
if errorlevel 1 goto :erro

echo.
echo Sincronizacao concluida e enviada ao GitHub!
pause
exit /b 0

:erro
echo.
echo Ocorreu um erro durante a sincronizacao. Verifique as mensagens acima.
pause
exit /b 1
