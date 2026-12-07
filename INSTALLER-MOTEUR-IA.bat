@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Rêve - Installation du cerveau IA local

echo.
echo  ============================================
echo       REVE CORE - INSTALLATION DU CERVEAU
echo  ============================================
echo.

where ollama >nul 2>&1
if errorlevel 1 (
  echo Ollama n'est pas installe sur cet ordinateur.
  echo La page officielle va s'ouvrir. Installe Ollama pour Windows,
  echo puis relance ce fichier.
  start "" "https://ollama.com/download/windows"
  echo.
  pause
  exit /b 1
)

echo Verification du service local Ollama...
curl.exe -s --max-time 2 http://127.0.0.1:11434/api/tags >nul 2>&1
if not errorlevel 1 goto OLLAMA_READY

echo Demarrage du service Ollama...
start "Ollama local" /min cmd /c "ollama serve"
set WAITCOUNT=0
:WAIT_OLLAMA
timeout /t 2 /nobreak >nul
curl.exe -s --max-time 2 http://127.0.0.1:11434/api/tags >nul 2>&1
if not errorlevel 1 goto OLLAMA_READY
set /a WAITCOUNT+=1
if %WAITCOUNT% LSS 15 goto WAIT_OLLAMA
echo.
echo Ollama ne repond pas sur le port local 11434.
echo Redemarre Ollama depuis le menu Demarrer puis relance cet installateur.
pause
exit /b 1

:OLLAMA_READY
echo.
echo Telechargement/verifications de Qwen3 1.7B (environ 1,4 Go)...
echo Ce telechargement est necessaire une seule fois.
echo.
ollama pull qwen3:1.7b
if errorlevel 1 (
  echo.
  echo Le modele n'a pas pu etre telecharge. Verifie Internet puis relance.
  pause
  exit /b 1
)

echo.
echo Test rapide du cerveau local...
echo Bonjour. Reponds simplement en francais. | ollama run qwen3:1.7b
if errorlevel 1 (
  echo Le modele est telecharge, mais son test a echoue.
  pause
  exit /b 1
)

echo.
echo ============================================
echo  CERVEAU REVE INSTALLE ET PRET
echo  Lance maintenant DEMARRER-REVE.bat
echo ============================================
pause
endlocal
