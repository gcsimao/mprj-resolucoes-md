@echo off
chcp 65001 >nul
title Sincronizar Acervos MPRJ + CNMP
cd /d "%~dp0"

set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"

echo [1/5] Sincronizacao incremental multi-acervo (GPGJ, Conjuntas MPRJ e CNMP)...
"%PY%" scripts\1_sync.py --collection all --incremental
if errorlevel 1 goto :erro

echo [2/5] Convertendo documentos novos ou alterados para Markdown...
"%PY%" scripts\2_build_md.py --collection all
if errorlevel 1 goto :erro

echo [3/5] Atualizando grafo bidirecional e indices...
"%PY%" scripts\3_link_graph.py
if errorlevel 1 goto :erro

echo [4/5] Atualizando indice IA local (fora do Git)...
"%PY%" scripts\4_build_ai_index.py
if errorlevel 1 goto :erro

echo [5/5] Validando integridade do repositorio...
"%PY%" scripts\validate.py
if errorlevel 1 goto :erro

git diff --quiet -- resolucoes/ conjuntas/ cnmp/ graph/ data/state.json data/state_conjuntas.json data/state_cnmp.json data/erros.json referencia-base/ data/state_referencia.json
if %errorlevel%==0 (
    for /f %%i in ('git ls-files --others --exclude-standard -- resolucoes/ conjuntas/ cnmp/ graph/ data/state.json data/state_conjuntas.json data/state_cnmp.json data/erros.json referencia-base/ data/state_referencia.json') do goto :commit
    echo.
    echo Nenhuma norma nova ou alterada encontrada. Repositorio ja esta atualizado!
    pause
    exit /b 0
)

:commit
echo.
echo Alteracoes detectadas! Fazendo commit e push (dispara rebuild automatico da Wiki no GitHub Pages)...
git add -- resolucoes/ conjuntas/ cnmp/ graph/ data/state.json data/state_conjuntas.json data/state_cnmp.json data/erros.json referencia-base/ data/state_referencia.json
for /f "tokens=1-3 delims=/ " %%a in ('date /t') do set "DATA_HOJE=%%c-%%b-%%a"
git commit -m "chore(sync): atualiza acervos MPRJ e CNMP (%DATA_HOJE%)"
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
