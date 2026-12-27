<#
  ensure-firewall-rule.ps1 — Creates (or recreates) BunDeck's stable firewall rule
  over the `{app}\bundeck-daemon.exe` shim.

  Why it exists: Windows Firewall identifies each rule by exe path+hash.
  Each update installs into `versions\<ver>\` (new path), so the previous
  rule stops applying and Windows prompts again. The stable shim always
  keeps the same path: this rule is created ONCE and survives updates.

  Usage (PowerShell as Administrator):
    .\scripts\ensure-firewall-rule.ps1
    .\scripts\ensure-firewall-rule.ps1 -ExePath "C:\Users\...\AppData\Local\Programs\BunDeck\bundeck-daemon.exe"
    .\scripts\ensure-firewall-rule.ps1 -Remove   # only removes the rule

  Requires elevation: without admin, netsh fails. The installer tries
  best-effort; the recommended path is enabling "Red local" in Settings →
  Remote access and clicking "Permitir en firewall" (which relaunches this script
  elevated) or running it manually once.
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

# Must be admin to touch the firewall.
$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
  ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Error "Ejecuta este script como Administrador (clic derecho → Ejecutar como administrador)."
  exit 2
}

# Clears previous rules with the same name (avoids duplicates on retries).
& netsh advfirewall firewall delete rule name="$RuleName" | Out-Null

if ($Remove) {
  Write-Host "Regla '$RuleName' eliminada."
  exit 0
}

# Private profile only + BunDeck ports (API 3001, frontend 3002, WS 3003).
# Never the public profile: the local network must not be exposed on open Wi-Fi.
& netsh advfirewall firewall add rule name="$RuleName" dir=in action=allow program="$ExePath" protocol=TCP localport=3001-3003 profile=private
if ($LASTEXITCODE -ne 0) {
  Write-Error "netsh falló (código $LASTEXITCODE)."
  exit 1
}

Write-Host "OK: regla '$RuleName' → $ExePath (TCP 3001-3003, perfil privado)."
Write-Host "A partir de ahora los updates no vuelven a preguntar (shim estable)."
