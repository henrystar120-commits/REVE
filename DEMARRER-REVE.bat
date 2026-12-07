@echo off
setlocal
cd /d "%~dp0"
echo.
echo ================================================
echo              DEMARRAGE DE REVE
echo ================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo ERREUR : Node.js est introuvable.
  echo Installe Node.js LTS puis relance ce fichier.
  pause
  exit /b 1
)
for /f "tokens=1 delims=v" %%V in ('node -v') do set NODE_VERSION=%%V
node -e "if(Number(process.versions.node.split('.')[0])<18)process.exit(1)"
if errorlevel 1 (
  echo ERREUR : Rêve exige Node.js 18 ou superieur.
  node -v
  pause
  exit /b 1
)
node --check server.js
if errorlevel 1 (
  echo ERREUR : server.js contient une erreur de syntaxe.
  pause
  exit /b 1
)
echo Node.js :
node -v
echo.
echo Demarrage de Rêve Core sur http://127.0.0.1:4175
echo Si Ollama est arrete, l'interface demarrera quand meme mais les reponses IA resteront indisponibles.
echo.
node server.js
if errorlevel 1 (
  echo.
  echo Rêve s'est arrete avec une erreur. Lis le message ci-dessus.
  pause
)
endlocal
