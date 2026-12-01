/**
 * Rutas `/api/v1/files/*` — diálogo nativo de selección de archivo.
 *
 * El diálogo (WinForms `OpenFileDialog`) debe abrirse en el proceso Bun del
 * PC anfitrión: solo tiene sentido en sesión local. Por el túnel/relay
 * (móvil fuera de casa) no hay ventana que mostrar: 501 honesto para que la
 * UI degrade a "ruta manual". En unix también 501 (sin diálogo nativo).
 */
import { jsonResponse } from './http-helpers';
import { getLanContext } from '../http/lan-guard';
import type { ApiHandler } from './types';

const DIALOG_TIMEOUT_MS = 60_000;

async function openNativeDialog(): Promise<{ ok: true; path: string; filename: string } | { ok: false; cancelled: true } | { ok: false; error: string }> {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'file dialog solo disponible en Windows (este PC)' };
  }
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms;',
    '$d = New-Object System.Windows.Forms.OpenFileDialog;',
    "$d.Filter = 'All files (*.*)|*.*';",
    "$d.Title = 'Seleccionar archivo o aplicación';",
    '$r = $d.ShowDialog();',
    "if ($r -eq [System.Windows.Forms.DialogResult]::OK) {",
    '  @{ path = $d.FileName; filename = [System.IO.Path]::GetFileName($d.FileName) } | ConvertTo-Json -Compress',
    '} else {',
    "  @{ cancelled = $true } | ConvertTo-Json -Compress",
    '}',
  ].join('\n');
  try {
    const proc = Bun.spawn({
      windowsHide: true,
      cmd: ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => { try { proc.kill(); } catch { /* noop */ } }, DIALOG_TIMEOUT_MS);
    try {
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      await proc.exited;
      if (proc.exitCode !== 0) {
        return { ok: false, error: `dialog failed: ${stderr.slice(0, 200) || `exit ${proc.exitCode}`}` };
      }
      const line = stdout.trim().split('\n').map((l) => l.trim()).find((l) => l.startsWith('{'));
      if (!line) return { ok: false, cancelled: true };
      const parsed = JSON.parse(line) as { path?: string; filename?: string; cancelled?: boolean };
      if (parsed.cancelled || !parsed.path) return { ok: false, cancelled: true };
      const parts = String(parsed.path).split(/[/\\]/);
      return {
        ok: true,
        path: String(parsed.path),
        filename: String(parsed.filename ?? parts[parts.length - 1] ?? ''),
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export const handleFiles: ApiHandler = async (req, { method, path }) => {
  if (path === '/api/v1/files/select') {
    if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405);
    // Solo sesión local: por el túnel no hay ventana que abrir.
    const via = getLanContext(req)?.via;
    if (via === 'tunnel') {
      return jsonResponse(
        { success: false, error: 'file dialog solo disponible en sesión local (este PC)' },
        501,
      );
    }
    if (process.platform !== 'win32') {
      return jsonResponse(
        { success: false, error: 'file dialog solo disponible en sesión local (Windows)' },
        501,
      );
    }
    const res = await openNativeDialog();
    if (res.ok) return jsonResponse({ success: true, path: res.path, filename: res.filename });
    if ((res as { cancelled?: boolean }).cancelled) return jsonResponse({ success: false, cancelled: true });
    return jsonResponse({ success: false, error: (res as { error: string }).error ?? 'dialog failed' }, 500);
  }
  return null;
};
