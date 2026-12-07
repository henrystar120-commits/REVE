@echo off
setlocal
cd /d "%~dp0"
echo ===== DIAGNOSTIC REVE =====
echo.
where node >nul 2>nul && (echo [OK] Node.js trouve & node -v) || echo [ERREUR] Node.js introuvable
node --check server.js >nul 2>nul && echo [OK] Syntaxe server.js || echo [ERREUR] Syntaxe server.js
powershell -NoProfile -Command "try {$r=Invoke-RestMethod -Uri 'http://127.0.0.1:4175/api/status' -TimeoutSec 3; '[OK] Serveur Rêve accessible'; if($r.ollamaRunning){'[OK] Ollama actif'}else{'[INFO] Ollama non demarre'}; if($r.modelInstalled){'[OK] Modele '+$r.model+' installe'}else{'[INFO] Modele '+$r.model+' absent ou non detecte'}} catch {'[INFO] Serveur Rêve non accessible sur le port 4175'}"
echo.
pause
endlocal
