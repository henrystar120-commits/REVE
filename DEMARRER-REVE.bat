@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Rêve Core
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js 18 ou plus recent est necessaire.
  pause
  exit /b 1
)
where ollama.exe >nul 2>&1
if errorlevel 1 (
  echo Ollama n'est pas installe. Lance d'abord INSTALLER-MOTEUR-IA.bat.
  pause
  exit /b 1
)
curl.exe -s --max-time 2 http://127.0.0.1:11434/api/tags >nul 2>&1
if errorlevel 1 (
  start "Ollama local" /min cmd /c "ollama serve"
  timeout /t 3 /nobreak >nul
)
for /f %%P in ('powershell -NoProfile -Command "$ports=4175..4185; foreach($p in $ports){$l=$null;try{$l=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$p);$l.Start();$l.Stop();$p;break}catch{if($l){try{$l.Stop()}catch{}}}}"') do if not defined REVE_PORT set REVE_PORT=%%P
if not defined REVE_PORT (
  echo Aucun port libre entre 4175 et 4185.
  pause
  exit /b 1
)
set PORT=%REVE_PORT%
set REVE_HOST=127.0.0.1
echo Rêve demarre sur http://127.0.0.1:%PORT%
start "Rêve - serveur" /min cmd /c "set PORT=%PORT%&& set REVE_HOST=127.0.0.1&& node server.js"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:%PORT%"
echo.
echo Rêve est ouvert. Laisse Ollama actif pour que le cerveau puisse repondre.
echo Tu peux fermer cette fenetre.
pause
endlocal
