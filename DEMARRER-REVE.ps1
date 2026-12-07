$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $project

if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Node.js est introuvable. Installe Node.js 18 ou plus récent.'
}
if (-not (Get-Command ollama.exe -ErrorAction SilentlyContinue)) {
    throw 'Ollama est introuvable. Lance d’abord INSTALLER-MOTEUR-IA.bat.'
}

try {
    Invoke-RestMethod 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 | Out-Null
} catch {
    Start-Process -FilePath 'ollama.exe' -ArgumentList 'serve' -WindowStyle Hidden
    Start-Sleep -Seconds 3
}

$port = $null
foreach ($candidate in 4175..4185) {
    $listener = $null
    try {
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $candidate)
        $listener.Start()
        $listener.Stop()
        $port = $candidate
        break
    } catch {
        if ($listener) { try { $listener.Stop() } catch {} }
    }
}
if (-not $port) { throw 'Aucun port libre entre 4175 et 4185.' }

$env:PORT = [string]$port
$env:REVE_HOST = '127.0.0.1'
$log = Join-Path $project 'reve-server.log'
$err = Join-Path $project 'reve-server-error.log'
$proc = Start-Process -FilePath 'node.exe' -ArgumentList 'server.js' -WorkingDirectory $project -PassThru -RedirectStandardOutput $log -RedirectStandardError $err -WindowStyle Hidden

$url = "http://127.0.0.1:$port"
$ready = $false
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 1
    try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -eq 200) { $ready = $true; break }
    } catch {}
    if ($proc.HasExited) { break }
}
if (-not $ready) {
    Get-Content $err -ErrorAction SilentlyContinue
    throw 'Le serveur Rêve n’a pas démarré. Consulte reve-server-error.log.'
}
Write-Host "Rêve est ouvert : $url" -ForegroundColor Magenta
Start-Process $url
Write-Host 'Ollama doit rester actif pour les réponses IA. Vérifie l’installation avec INSTALLER-MOTEUR-IA.bat.' -ForegroundColor DarkGray
