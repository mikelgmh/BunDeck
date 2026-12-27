import type { PluginPermission, PluginManifestV2 } from './types';

const PERMISSION_DESCRIPTIONS: Record<PluginPermission, string> = {
  shell: 'Ejecutar comandos del sistema',
  filesystem: 'Acceso a archivos (sandbox data/plugins/<id>/)',
  http: 'Peticiones HTTP salientes',
  network: 'Acceso red',
  system: 'Métricas sistema',
  monitoring: 'Monitorización',
  clipboard: 'Portapapeles',
  notifications: 'Notificaciones',
};

export function hasPermission(manifest: PluginManifestV2, perm: PluginPermission): boolean {
  return manifest.permissions.includes(perm);
}

export function requirePermission(manifest: PluginManifestV2, perm: PluginPermission): void {
  if (!hasPermission(manifest, perm)) {
    throw new Error(`Plugin ${manifest.id} requiere permiso '${perm}' (${PERMISSION_DESCRIPTIONS[perm]}) no declarado en manifest`);
  }
}

export function isLocalhostUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  } catch { return false; }
}

/** Cloud metadata IPs (SSRF): never accessible without the `system` permission. */
const METADATA_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal']);

export function checkUrlPermission(manifest: PluginManifestV2, url: string): void {
  // http/network allow any https/http URL; without permission it blocks
  if (!hasPermission(manifest, 'http') && !hasPermission(manifest, 'network')) {
    throw new Error(`Plugin ${manifest.id} no tiene permiso http/network para fetch ${url}`);
  }
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol)) {
    throw new Error(`Protocolo no permitido: ${u.protocol}`);
  }
  if (METADATA_HOSTS.has(u.hostname)) {
    throw new Error(`Acceso a endpoint de metadatos cloud bloqueado (${u.hostname})`);
  }
  // Block localhost without the system permission (avoid SSRF to the daemon)
  if (['localhost', '127.0.0.1', '::1'].includes(u.hostname) && !hasPermission(manifest, 'system')) {
    throw new Error(`Acceso a localhost requiere permiso system`);
  }
}

export function checkShellPermission(manifest: PluginManifestV2, command: string): void {
  requirePermission(manifest, 'shell');
  // DENYLIST, not a sandbox: it only blocks known patterns.
  // Real isolation of external plugins is provided by the Worker (separate memory/process
  // space, timeout with terminate, parent-mediated I/O), but a
  // malicious plugin inside the Worker can still import node:child_process.
  // Do not present this as OS-level containment.
  const blocked = ['rm -rf /', 'rm -rf /*', ':(){:|:&};:', 'mkfs', 'dd if=', 'format', 'shutdown', 'reboot', 'halt', 'poweroff', 'del /f /s /q c:\\windows', 'takeown', 'cipher /w', 'powershell -enc', 'powershell.exe -enc', 'frombase64string', '| sh'];
  const lower = command.toLowerCase();
  for (const b of blocked) if (lower.includes(b)) throw new Error(`Comando bloqueado por política: ${b}`);
}

export function getPermissionDescriptions(perms: string[]): string[] {
  return perms.map(p => (PERMISSION_DESCRIPTIONS as Record<string, string>)[p] || p);
}

/** Permissions that imply broad access to the machine (for UI warnings). */
export function isPrivilegedPermission(perm: string): boolean {
  return perm === 'shell' || perm === 'system' || perm === 'filesystem';
}

export function manifestIsPrivileged(manifest: PluginManifestV2): boolean {
  return (manifest.permissions ?? []).some(isPrivilegedPermission);
}
