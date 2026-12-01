@echo off
chcp 65001 >nul
title Site Hugvo (teste local)
cd /d "%~dp0"

echo.
echo  ==========================================
echo   Site Hugvo - teste local
echo  ==========================================
echo.

if not exist "store.js" (
  echo  [ERRO] Esta pasta esta com a versao ANTIGA do site.
  echo  No terminal do VS Code, nesta pasta, rode:
  echo.
  echo     git stash
  echo     git fetch origin claude/epic-knuth-khqio4
  echo     git checkout claude/epic-knuth-khqio4
  echo     git pull origin claude/epic-knuth-khqio4
  echo.
  pause
  exit /b 1
)

set "PY="
where python >nul 2>nul && set "PY=python"
if not defined PY where py >nul 2>nul && set "PY=py"
if not defined PY (
  echo  [ERRO] Python nao encontrado. Instale em https://www.python.org/downloads/
  echo  e marque "Add python.exe to PATH" na instalacao.
  pause
  exit /b 1
)

echo  Abrindo http://localhost:8080 no navegador...
echo  Para desligar o site, feche esta janela.
echo.
start "" "http://localhost:8080/index.html"
%PY% -m http.server 8080
