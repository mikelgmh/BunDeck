<#
  ensure-firewall-rule.ps1 — Crea (o recrea) la regla estable del firewall
  para BunDeck sobre el shim `{app}\bundeck-daemon.exe`.

  Por qué existe: Windows Firewall identifica cada regla por ruta+hash del exe.
  Cada update instala en `versions\<ver>\` (ruta nueva), así que la regla
  anterior deja de valer y Windows vuelve a preguntar. El shim estable mantiene
  siempre la misma ruta: esta regla se crea UNA vez y sobrevive a los updates.

  Uso (PowerShell como Administrador):
    .\scripts\ensure-firewall-rule.ps1
    .\scripts\ensure-firewall-rule.ps1 -ExePath "C:\Users\...\AppData\Local\Programs\BunDeck\bundeck-daemon.exe"
    .\scripts\ensure-firewall-rule.ps1 -Remove   # solo borra la regla

  Requiere elevación: sin admin, netsh falla. El instalador lo intenta
  best-effort; la vía recomendada es activar "Red local" en Ajustes →
  Acceso remoto y pulsar "Permitir en firewall" (que relanza este script
  elevado) o ejecutarlo a mano una sola vez.
#>
[CmdletBinding()]
param(
  [string]$ExePath = "",
  [switch]$Remove,
  [string]$RuleName = "BunDeck Daemon"
)

$ErrorActionPreference = 'Stop'

function Find-StableDaemon {
  $candidates = @()
  if ($env:BUNDECK_INSTALL_DIR -and (Test-Path $env:BUNDECK_INSTALL_DIR)) {
    $candidates += (Join-Path $env:BUNDECK_INSTALL_DIR 'bundeck-daemon.exe')
  }
  if ($env:LOCALAPPDATA) {
    $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\BunDeck\bundeck-daemon.exe')
  }
  foreach ($c in $candidates) {
    if (Test-Path $c) { return $c }
  }
  return $null
}

if (-not $ExePath) {
  $found = Find-StableDaemon
  if (-not $found) {
    Write-Error "No se encontró bundeck-daemon.exe. Pasa -ExePath explícito."
    exit 1
  }
  $ExePath = $found
}

if (-not (Test-Path $ExePath)) {
  Write-Error "No existe: $ExePath"
  exit 1
}

# Debe ser admin para tocar el firewall.
$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
  ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Error "Ejecuta este script como Administrador (clic derecho → Ejecutar como administrador)."
  exit 2
}

# Limpia reglas previas con el mismo nombre (evita duplicados por reintentos).
& netsh advfirewall firewall delete rule name="$RuleName" | Out-Null

if ($Remove) {
  Write-Host "Regla '$RuleName' eliminada."
  exit 0
}

# Solo perfil privado + puertos de BunDeck (API 3001, frontend 3002, WS 3003).
# Nunca perfil público: la red local no debe exponerse en wifis abiertas.
& netsh advfirewall firewall add rule name="$RuleName" dir=in action=allow program="$ExePath" protocol=TCP localport=3001-3003 profile=private
if ($LASTEXITCODE -ne 0) {
  Write-Error "netsh falló (código $LASTEXITCODE)."
  exit 1
}

Write-Host "OK: regla '$RuleName' → $ExePath (TCP 3001-3003, perfil privado)."
Write-Host "A partir de ahora los updates no vuelven a preguntar (shim estable)."
