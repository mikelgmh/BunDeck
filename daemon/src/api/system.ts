/**
 * System routes: test, /config, assets, logs, settings, windows,
 * system/metrics, version (+check 501), devices/streamdeck and network/ips.
 */
import { getSystemMetricsScript } from '../scripts/system-metrics.ps1';
import {
  streamDeckDriver, getHidSupportStatus, resetElgatoCache,
  listDeckConnections, connectDeckAtPath, getDeckDriverForDevice,
} from '../hw-driver/streamdeck-driver';
import { virtualDeckManager } from '../hw-driver/virtual-deck-manager';
import {
  getConflictProcessesCached,
  closeConflictProcesses,
  conflictReason,
} from '../hw-driver/streamdeck-conflict';
import { getUpdateChannel, getVersion } from '../version';
import { jsonResponse } from './http-helpers';
import { isRelaySecretSetting } from '../remote/public-relay';
import { normalizeSeedLocale } from '../default-profile';
import { rankLanIp } from '../remote/ui-policy';
import type { ApiHandler } from './types';

/** Honest degradation: nulls + reason, never random data. */
function honestDegraded(reason: string) {
  return {
    cpu: { usage: null, temperature: null },
    ram: { total: null, used: null, usage: null },
    gpu: { usage: null, temperature: null },
    fans: [],
    voltages: [],
    degraded: true,
    reason,
    hint: 'CPU temp / fans / voltajes requieren LibreHardwareMonitor u OpenHardwareMonitor con driver (PawnIO/WinRing0) y admin, igual que el plugin LHM de Macro-Deck. GPU NVIDIA funciona con nvidia-smi sin admin.',
    timestamp: new Date().toISOString(),
  };
}

async function runCmd(cmd: string[]): Promise<{ exitCode: number; stdout: string }> {
  try {
    const proc = Bun.spawn({ windowsHide: true,  cmd, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    return { exitCode: proc.exitCode, stdout };
  } catch {
    return { exitCode: 1, stdout: '' };
  }
}

/** Unix CPU % with double sampling via node:os (200 ms). */
async function unixCpuUsage(sampleMs = 200): Promise<number | null> {
  try {
    const { cpus } = await import('node:os');
    const snap = () =>
      cpus().map((c) => {
        const t = c.times;
        return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
      });
    const a = snap();
    await new Promise((r) => setTimeout(r, sampleMs));
    const b = snap();
    let idle = 0;
    let total = 0;
    for (let i = 0; i < a.length; i++) {
      idle += b[i].idle - a[i].idle;
      total += b[i].total - a[i].total;
    }
    if (total <= 0) return null;
    return Math.round(((1 - idle / total) * 100) * 10) / 10;
  } catch {
    return null;
  }
}

async function unixCpuTemp(): Promise<{ value: number | null; source: string | null }> {
  // 1) /sys/class/thermal (Raspberry/Intel x86 laptops)
  try {
    const { readFile, readdir } = await import('node:fs/promises');
    const zones = await readdir('/sys/class/thermal').catch(() => [] as string[]);
    const vals: number[] = [];
    for (const z of zones.filter((z) => z.startsWith('thermal_zone'))) {
      try {
        const raw = await readFile(`/sys/class/thermal/${z}/temp`, 'utf8');
        const v = Number(raw.trim());
        if (Number.isFinite(v)) vals.push(v > 1000 ? v / 1000 : v);
      } catch {}
    }
    if (vals.length > 0) return { value: Math.round(Math.max(...vals) * 10) / 10, source: 'sys-thermal-zone' };
  } catch {}
  // 2) hwmon
  try {
    const { readFile, readdir } = await import('node:fs/promises');
    const hws = await readdir('/sys/class/hwmon').catch(() => [] as string[]);
    const vals: number[] = [];
    for (const h of hws) {
      for (let i = 1; i <= 5; i++) {
        try {
          const raw = await readFile(`/sys/class/hwmon/${h}/temp${i}_input`, 'utf8');
          const v = Number(raw.trim()) / 1000;
          if (Number.isFinite(v) && v > -50 && v < 150) vals.push(v);
        } catch {}
      }
    }
    if (vals.length > 0) return { value: Math.round(Math.max(...vals) * 10) / 10, source: 'sys-hwmon' };
  } catch {}
  // 3) `sensors -j` (lm-sensors)
  try {
    const out = await runCmd(['sensors', '-j']);
    if (out.exitCode === 0 && out.stdout.trim().startsWith('{')) {
      const data = JSON.parse(out.stdout);
      const vals: number[] = [];
      const walk = (o: any) => {
        if (!o || typeof o !== 'object') return;
        for (const [k, v] of Object.entries(o)) {
          if (/temp\d*_input/i.test(k) && typeof v === 'number' && v > -50 && v < 150) vals.push(v);
          else walk(v);
        }
      };
      walk(data);
      if (vals.length > 0) return { value: Math.round(Math.max(...vals) * 10) / 10, source: 'lm-sensors' };
    }
  } catch {}
  return { value: null, source: null };
}

async function unixGpu(): Promise<{ usage: number | null; temperature: number | null; source: string | null }> {
  // NVIDIA (Linux): usage + temp without admin
  try {
    const out = await runCmd(['nvidia-smi', '--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits']);
    if (out.exitCode === 0 && out.stdout.trim()) {
      const [u, t] = out.stdout.trim().split('\n')[0].split(',').map((s) => Number(s.trim()));
      return {
        usage: Number.isFinite(u) ? u : null,
        temperature: Number.isFinite(t) ? t : null,
        source: 'nvidia-smi',
      };
    }
  } catch {}
  // AMD (Linux): rocm-smi
  try {
    const out = await runCmd(['rocm-smi', '--showtemp', '--showuse']);
    const tm = out.stdout.match(/Temperature[^0-9]*([\d.]+)\s*c/i);
    const um = out.stdout.match(/GPU use[^0-9]*([\d.]+)\s*%/i);
    const t = tm ? Number(tm[1]) : NaN;
    const u = um ? Number(um[1]) : NaN;
    if (out.exitCode === 0 && (Number.isFinite(t) || Number.isFinite(u))) {
      return {
        usage: Number.isFinite(u) ? u : null,
        temperature: Number.isFinite(t) ? t : null,
        source: 'rocm-smi',
      };
    }
  } catch {}
  return { usage: null, temperature: null, source: null };
}

/** Unix collector (Linux/macOS): CPU/RAM always, temps where the OS allows it without a driver. */
async function collectNativeUnixMetrics(): Promise<any> {
  const os = await import('node:os');
  const totalGB = Math.round((os.totalmem() / 1024 / 1024 / 1024) * 10) / 10;
  const freeGB = Math.round((os.freemem() / 1024 / 1024 / 1024) * 10) / 10;
  const usedGB = Math.round((totalGB - freeGB) * 10) / 10;
  const cpuUsage = await unixCpuUsage();
  const { value: cpuTemp, source: cpuTempSource } = await unixCpuTemp();
  const gpu = await unixGpu();
  return {
    cpu: { usage: cpuUsage, temperature: cpuTemp },
    ram: {
      total: totalGB,
      used: usedGB,
      usage: totalGB > 0 ? Math.round((usedGB / totalGB) * 1000) / 10 : null,
    },
    gpu: { usage: gpu.usage, temperature: gpu.temperature },
    fans: [],
    voltages: [],
    sources: { cpuTemp: cpuTempSource, gpuUsage: gpu.source, gpuTemp: gpu.source, hardware: null },
    timestamp: new Date().toISOString(),
  };
}

/**
 * Phase 2 (LHM parity): if the user has LibreHardwareMonitor with
 * Remote Web Server (http://localhost:8085/data.json), merge its
 * sensors (per-core CPU temp, GPU, fans, voltages) onto the native ones.
 * It never blocks for more than ~1.5 s and never fails the base response.
 */
async function enrichWithLhmRemote(base: any): Promise<any> {
  const mergeFromLhmJson = (lhm: any) => {
    try {
      const temps: number[] = [];
      const fans: Array<{ name: string; value: number; unit: string }> = [];
      const voltages: Array<{ name: string; value: number; unit: string }> = [];
      let gpuTemp: number | null = null;
      let gpuLoad: number | null = null;
      const walk = (node: any) => {
        if (!node || typeof node !== 'object') return;
        if (node.Type === 'Temperature' && typeof node.Value === 'string') {
          const v = Number(String(node.Value).replace(/[^0-9.\-]/g, ''));
          if (Number.isFinite(v) && v > -50 && v < 150) {
            temps.push(v);
            if (/gpu/i.test(String(node.Name ?? '') + String(node.Text ?? '')) && gpuTemp == null) gpuTemp = v;
          }
        }
        if (node.Type === 'Load' && /gpu/i.test(String(node.Text ?? '') + String(node.Name ?? ''))) {
          const v = Number(String(node.Value ?? '').replace(/[^0-9.\-]/g, ''));
          if (Number.isFinite(v) && v >= 0 && v <= 100 && gpuLoad == null) gpuLoad = v;
        }
        if (node.Type === 'Fan' && typeof node.Value === 'string') {
          const v = Number(String(node.Value).replace(/[^0-9.\-]/g, ''));
          if (Number.isFinite(v) && fans.length < 8) fans.push({ name: String(node.Text ?? node.Name ?? 'Fan'), value: Math.round(v), unit: 'RPM' });
        }
        if (node.Type === 'Voltage' && typeof node.Value === 'string') {
          const v = Number(String(node.Value).replace(/[^0-9.\-]/g, ''));
          if (Number.isFinite(v) && voltages.length < 8) voltages.push({ name: String(node.Text ?? node.Name ?? 'V'), value: Math.round(v * 1000) / 1000, unit: 'V' });
        }
        if (Array.isArray(node.Children)) node.Children.forEach(walk);
      };
      walk(lhm);
      const out = { ...base };
      if (base?.cpu?.temperature == null && temps.length > 0) {
        out.cpu = { ...base.cpu, temperature: Math.round(Math.max(...temps) * 10) / 10 };
        out.sources = { ...base.sources, cpuTemp: 'lhm-remote' };
      }
      if (base?.gpu?.temperature == null && gpuTemp != null) {
        out.gpu = { ...out.gpu, temperature: gpuTemp };
        out.sources = { ...out.sources, gpuTemp: 'lhm-remote' };
      }
      if (base?.gpu?.usage == null && gpuLoad != null) {
        out.gpu = { ...out.gpu, usage: gpuLoad };
        out.sources = { ...out.sources, gpuUsage: 'lhm-remote' };
      }
      if ((base?.fans?.length ?? 0) === 0 && fans.length > 0) out.fans = fans;
      if ((base?.voltages?.length ?? 0) === 0 && voltages.length > 0) out.voltages = voltages;
      return out;
    } catch {
      return base;
    }
  };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    try {
      const res = await fetch('http://localhost:8085/data.json', { signal: ctrl.signal });
      if (res.ok) {
        const lhm = await res.json();
        return mergeFromLhmJson(lhm);
      }
    } finally {
      clearTimeout(t);
    }
  } catch {}
  return base;
}

/** Cache for the /system/metrics endpoint: the PowerShell script takes ~1s
 * (Get-Counter with SampleInterval 1) and every dynamic widget polls it every
 * 2-5s. Without cache, N buttons = N overlapping powershell.exe "going wild".
 * With a 3s cache + in-flight deduplication, at most 1
 * powershell is alive every 3s, and windowsHide also avoids flashing a window. */
let metricsCache: { ts: number; data: any; status: number } | null = null;
let metricsInFlight: Promise<{ data: any; status: number }> | null = null;
const METRICS_TTL_MS = 3000;

export const handleSystem: ApiHandler = async (_req, { url, method, path, db, services }) => {
  // Test endpoint for connectivity
  if (path === '/api/v1/test') {
    if (method === 'GET') {
      return jsonResponse({
        status: 'ok',
        message: 'Daemon is running',
        timestamp: Date.now(),
      });
    }
  }

  // Config endpoint for frontend — usa puertos centralizados (config.ts)
  if (path === '/config') {
    if (method === 'GET') {
      const { WS_PORT, API_PORT, FRONTEND_PORT } = await import('../config');
      const config: any = {
        wsPort: WS_PORT,
        apiPort: API_PORT,
        frontendPort: FRONTEND_PORT,
      };
      return jsonResponse(config);
    }
  }

  // Assets endpoints (key images: multipart POST + DELETE by url)
  if (path === '/api/v1/assets') {
    if (method === 'POST') {
      const { handleKeyImageUpload } = await import('../http/key-images');
      return handleKeyImageUpload(_req, db);
    }
    if (method === 'DELETE') {
      const { handleKeyImageDelete } = await import('../http/key-images');
      return handleKeyImageDelete(_req);
    }
  }

  // Logs endpoints
  if (path === '/api/v1/logs') {
    if (method === 'GET') {
      const limit = parseInt(url.searchParams.get('limit') || '100');
      const level = url.searchParams.get('level') || undefined;

      const logs = db.getLogs(limit, level);
      return jsonResponse(logs);
    }
  }

  // Settings endpoints
  if (path === '/api/v1/settings') {
    if (method === 'GET') {
      const key = url.searchParams.get('key');
      if (key) {
        const value = db.getSetting(key);
        // Relay secrets never go out through the API (neither read nor echo).
        if (isRelaySecretSetting(key)) return jsonResponse({ key, value: null });
        return jsonResponse({ key, value });
      }
      try {
        const all = db.getAllSettings() as Record<string, unknown>;
        for (const k of Object.keys(all)) {
          if (isRelaySecretSetting(k)) all[k] = null;
        }
        return jsonResponse(all);
      } catch {
        return jsonResponse({});
      }
    }

    if (method === 'POST') {
      const body = await _req.json();
      let { key, value } = body;

      if (!key || value === undefined) {
        return jsonResponse({ error: 'key and value required' }, 400);
      }

      // `system.autostart` / `system.start_minimized`: normalize to
      // 'true'/'false' so the web app (JSON.stringify) and the Rust launcher
      // (tolerant parsing) always understand each other. See
      // daemon/src/system-autostart.ts.
      if (key === 'system.autostart' || key === 'system.start_minimized') {
        const { parseAutostart, formatAutostart } = await import('../system-autostart');
        value = formatAutostart(parseAutostart(typeof value === 'string' ? value : JSON.stringify(value)));
      }

      // UI language (`ui.language`, with `ui.locale` inherited): the front-end
      // persists it here when the language changes in Settings and the seed reads it
      // to seed in ES/EN. It normalizes 'es-ES'→'es'; other values are
      // stored as-is (the seed ignores them with fallback to the OS).
      if (key === 'ui.language' || key === 'ui.locale') {
        const normalized = normalizeSeedLocale(value);
        if (normalized) value = normalized;
      }

      db.setSetting(key, value);
      // Live broadcast to sync clients (e.g. `ui.appearance`
      // between host and remote devices). Best-effort: never breaks the POST.
      // Relay secrets are confirmed without echoing the value.
      const safeValue = isRelaySecretSetting(key) ? null : value;
      try {
        services.wsManager?.broadcast('settings.changed', { key, value: safeValue }, 'settings');
      } catch {
        /* noop */
      }
      return jsonResponse({ key, value: safeValue });
    }
  }

  // Windows monitoring endpoints
  if (path === '/api/v1/windows/active') {
    if (method === 'GET') {
      // Get the current active window using PowerShell
      const powershellScript = `
        try {
          $code = @"
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
            [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
"@
            $win32 = Add-Type -MemberDefinition $code -Name Win32 -Namespace "" -PassThru

            $hwnd = $win32::GetForegroundWindow()
            if ($hwnd -ne 0) {
              $processId = 0
              $win32::GetWindowThreadProcessId($hwnd, [ref]$processId)

              $process = $null
              $processName = "Unknown"
              $executablePath = "Unknown"

              try {
                $process = Get-Process -Id $processId -ErrorAction Stop
                $processName = $process.Name
                $executablePath = $process.Path
              } catch {
                $processName = "Unknown"
                $executablePath = "Unknown"
              }

              $titleBuilder = New-Object System.Text.StringBuilder 256
              $win32::GetWindowText($hwnd, $titleBuilder, $titleBuilder.Capacity) | Out-Null

              $windowTitle = $titleBuilder.ToString().Trim()
              if (-not $windowTitle) {
                $windowTitle = "Untitled"
              }

              @{
                hwnd = $hwnd.ToString()
                title = $windowTitle
                processId = $processId
                processName = $processName
                executablePath = $executablePath
              } | ConvertTo-Json -Compress
            } else {
              @{ error = "No active window found" } | ConvertTo-Json -Compress
            }
          } catch {
            @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
          }
        `.trim();

      const proc = Bun.spawn({ windowsHide: true, 
        cmd: ['powershell.exe', '-Command', powershellScript],
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const output = await new Response(proc.stdout).text();
      const error = await new Response(proc.stderr).text();

      await proc.exited;

      if (proc.exitCode === 0 && output.trim()) {
        try {
          // Extract JSON from output (PowerShell might output extra lines)
          const lines = output
            .trim()
            .split('\n')
            .filter((line) => line.trim());
          const jsonLine = lines.find((line) => line.trim().startsWith('{') || line.trim().startsWith('@{'));

          if (jsonLine) {
            const windowInfo = JSON.parse(jsonLine.trim());
            return jsonResponse(windowInfo);
          } else {
            console.error('No JSON found in PowerShell output for active window');
            return jsonResponse({ error: 'No JSON found in PowerShell output' }, 500);
          }
        } catch (parseError) {
          console.error('Failed to parse window info JSON:', parseError);
          return jsonResponse({ error: 'Failed to parse window info' }, 500);
        }
      } else {
        console.error('PowerShell execution failed for active window');
        return jsonResponse({ error: 'Failed to get active window' }, 500);
      }
    }
  }
  if (path === '/api/v1/windows/list') {
    if (method === 'GET') {
      // Get the list of all visible windows using PowerShell
      const powershellScript = `
        try {
          Add-Type @"
              using System;
              using System.Runtime.InteropServices;
              using System.Collections.Generic;

              public class WindowInfo {
                  public IntPtr HWnd { get; set; }
                  public string Title { get; set; }
                  public uint ProcessId { get; set; }
                  public string ProcessName { get; set; }
                  public string ExecutablePath { get; set; }
              }

              public class Win32 {
                  [DllImport("user32.dll")]
                  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

                  [DllImport("user32.dll")]
                  public static extern int GetWindowText(IntPtr hWnd, string lpString, int nMaxCount);

                  [DllImport("user32.dll")]
                  public static extern bool IsWindowVisible(IntPtr hWnd);

                  [DllImport("user32.dll")]
                  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

                  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
              }
"@

            $windows = New-Object System.Collections.Generic.List[PSObject]

            $callback = {
              param($hwnd, $lParam)

              try {
                if ([Win32]::IsWindowVisible($hwnd)) {
                  $title = New-Object -TypeName "System.Text.StringBuilder" -ArgumentList 256
                  [Win32]::GetWindowText($hwnd, $title, $title.Capacity) | Out-Null

                  if ($title.Length -gt 0) {
                    $processId = 0
                    [Win32]::GetWindowThreadProcessId($hwnd, [ref]$processId)

                    $process = $null
                    try {
                      $process = Get-Process -Id $processId -ErrorAction Stop
                    } catch {
                      # Process might have ended, skip this window
                      return $true
                    }

                    $windows.Add(@{
                      hwnd = $hwnd.ToString()
                      title = $title.ToString()
                      processId = $processId
                      processName = $process.Name
                      executablePath = $process.Path
                    })
                  }
                }
              } catch {
                # Skip problematic windows
              }

              return $true
            }

            [Win32]::EnumWindows($callback, 0) | Out-Null

            # Return JSON array
            $windows | ConvertTo-Json -Compress
          } catch {
            @{ error = $_.Exception.Message } | ConvertTo-Json
          }
        `.trim();

      const proc = Bun.spawn({ windowsHide: true, 
        cmd: ['powershell.exe', '-Command', powershellScript],
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const output = await new Response(proc.stdout).text();
      const error = await new Response(proc.stderr).text();

      await proc.exited;

      if (proc.exitCode === 0 && output.trim()) {
        try {
          const windows = JSON.parse(output.trim());
          return jsonResponse(windows);
        } catch (parseError) {
          return jsonResponse({ error: 'Failed to parse windows list' }, 500);
        }
      } else {
        // Return mock data as fallback
        const mockWindows = [
          {
            hwnd: '12345678',
            title: 'Visual Studio Code',
            processId: 1234,
            processName: 'Code',
            executablePath: 'C:\\Users\\Mikel\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
          },
          {
            hwnd: '87654321',
            title: 'Google Chrome',
            processId: 5678,
            processName: 'chrome',
            executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          },
          {
            hwnd: '11223344',
            title: 'Bloc de notas',
            processId: 9999,
            processName: 'notepad',
            executablePath: 'C:\\Windows\\System32\\notepad.exe',
          },
        ];

        return jsonResponse(mockWindows);
      }
    }
  }

  if (path === '/api/v1/windows/watcher') {
    if (method === 'POST') {
      const body = await _req.json();
      const { action, rules, defaultProfileId } = body;

      // The profile-switch listener must be registered only once (it used to be
      // registered on every 'start' and the profile changed N times).
      const ensureSwitchListener = () => {
        const w: any = services.windowWatcher;
        if (!w.__ldSwitchBound) {
          w.__ldSwitchBound = true;
          services.windowWatcher.on('profile-switch', (profileId: string, _window: any) => {
            // Update current profile in database and window watcher
            // Global change (auto-profile): reassigns per device instead of
            // only broadcasting. Without WS it degrades to the old path.
            if (services.wsManager && typeof services.wsManager.navigateProfileTo === 'function') {
              services.wsManager.navigateProfileTo({
                profileId, originDeviceId: null, targets: { kind: 'all' as const },
                context: { via: 'window-watcher' },
              });
            } else {
              db.setCurrentProfile(profileId);
              services.windowWatcher.setCurrentProfile(profileId);
              services.wsManager?.broadcast?.('profile.navigate', { profileId }, 'profiles');
            }
          });
        }
      };

      if (action === 'start' && rules) {
        services.windowWatcher.updateRules(rules);
        if (defaultProfileId !== undefined) services.windowWatcher.setDefaultProfile(defaultProfileId ?? null);

        // Connect window watcher events to WebSocket for profile switching
        ensureSwitchListener();

        services.windowWatcher.startWatching(rules);
        return jsonResponse({ status: 'started' });
      } else if (action === 'stop') {
        services.windowWatcher.stopWatching();
        return jsonResponse({ status: 'stopped' });
      } else if (action === 'update' && rules) {
        services.windowWatcher.updateRules(rules);
        if (defaultProfileId !== undefined) services.windowWatcher.setDefaultProfile(defaultProfileId ?? null);
        return jsonResponse({ status: 'updated' });
      }
    }

    if (method === 'GET') {
      return jsonResponse({
        isActive: services.windowWatcher.isActive(),
      });
    }
  }

  if (path === '/api/v1/system/metrics') {
    if (method === 'GET') {
      // Deduplication: if there is a fresh cache, serve it without spawning anything.
      if (metricsCache && Date.now() - metricsCache.ts < METRICS_TTL_MS) {
        return jsonResponse(metricsCache.data, metricsCache.status);
      }
      if (metricsInFlight) {
        try {
          const r = await metricsInFlight;
          return jsonResponse(r.data, r.status);
        } catch {
          // falls back to the collector below
        }
      }
      const collect = (async (): Promise<{ data: any; status: number }> => {
      try {
        // Linux/macOS: native collector (the .ps1 is Windows-only).
        if (process.platform !== 'win32') {
          const native = await collectNativeUnixMetrics();
          // Enrich with the LHM Remote Web Server if the user has it
          // (http://localhost:8085/data.json) — same as Macro-Deck's LHM plugin.
          const enriched = await enrichWithLhmRemote(native);
          return { data: enriched, status: 200 };
        }
        const powershellScript = getSystemMetricsScript();

        const proc = Bun.spawn({ windowsHide: true,
          cmd: ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', powershellScript],
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        // Set a timeout for the PowerShell execution
        const timeout = setTimeout(() => {
          proc.kill();
        }, 10000); // 10 second timeout

        const output = await new Response(proc.stdout).text();
        const error = await new Response(proc.stderr).text();

        await proc.exited;
        clearTimeout(timeout);

        if (proc.exitCode === 0 && output.trim()) {
          try {
            const metrics = JSON.parse(output.trim());

            // The script already returns honest nulls when there is no sensor;
            // never invent random data (mock data used to be returned).
            if (metrics.error && metrics.cpu?.usage == null && metrics.ram?.usage == null) {
              return {
                data: { ...honestDegraded('No se pudieron leer métricas del sistema: ' + String(metrics.error).slice(0, 200)) },
                status: 503,
              };
            }

            const enriched = await enrichWithLhmRemote(metrics);
            return { data: enriched, status: 200 };
          } catch (parseError) {
            return { data: { error: 'Failed to parse system metrics' }, status: 500 };
          }
        } else {
          // PowerShell failure: honest degradation, no invented data.
          return { data: { ...honestDegraded('PowerShell no devolvió métricas' + (error ? ': ' + String(error).slice(0, 200) : '')) }, status: 503 };
        }
      } catch (error) {
        return { data: { ...honestDegraded(String((error as Error)?.message ?? error).slice(0, 200)) }, status: 503 };
      }
      })();
      metricsInFlight = collect;
      try {
        const result = await collect;
        // Cache successes (200) only: 503s with nulls must not be frozen for 3s.
        if (result.status === 200) metricsCache = { ts: Date.now(), data: result.data, status: result.status };
        return jsonResponse(result.data, result.status);
      } finally {
        if (metricsInFlight === collect) metricsInFlight = null;
      }
    }
  }

  // Version endpoint (read-only). Single source: root package.json
  // (embedded in the binary at build time) with BUNDECK_VERSION override.
  // channel: getUpdateChannel() ('beta' by default; BUNDECK_UPDATE_CHANNEL).
  if (path === '/api/v1/version') {
    if (method === 'GET') {
      return jsonResponse({
        version: getVersion(),
        channel: getUpdateChannel(),
        buildDate: new Date().toISOString(),
      });
    }
  }

  // Preparation for managed update (launcher): best-effort, always ok.
  // Today: WAL checkpoint so the backup is consistent; the orderly shutdown
  // is handled by POST /api/v1/admin/shutdown.
  if (path === '/api/v1/admin/prepare-update') {
    if (method === 'POST') {
      try {
        (db as unknown as { checkpoint?: () => void })?.checkpoint?.();
      } catch {
        // best-effort: do not block the update because of this
      }
      return jsonResponse({ ok: true });
    }
  }

  // Deprecated: update flow moved to the launcher (ver UPDATE_SYSTEM.md).
  // Kept as 501 so old clients fail loudly instead of hanging.
  if (path === '/api/v1/version/check') {
    if (method === 'GET') {
      return jsonResponse(
        { error: 'Gone', message: 'Version check is managed by the launcher updater, not the daemon API.' },
        501
      );
    }
  }

  // StreamDeck devices endpoints
  if (path === '/api/v1/devices/streamdeck') {
    if (method === 'GET') {
      try {
        const devices = await streamDeckDriver.listDevices();
        return jsonResponse(devices);
      } catch (error) {
        console.error('Failed to list StreamDeck devices:', error);
        return jsonResponse({ error: 'Failed to list StreamDeck devices' }, 500);
      }
    }
  }

  // Host LAN IPs (the panel QR needs the LAN IP, not localhost; the
  // browser WebRTC no longer exposes it: Chrome returns .local for privacy).
  // Sorted by likely reachability (same rank as `QrDialog.getDaemonLanIp`
  // in web and `filterAndRankLanIps` in the daemon: 192.168/10/172.16-31
  // first): `networkInterfaces()` yields OS order and the first entry is
  // often a VPN/virtual adapter without local hairpin, which left the QR
  // pointing at an unreachable IP. Sorted only, never filtered: a tailnet
  // (100.x) can still be the right host.
  if (path === '/api/v1/network/ips') {
    if (method === 'GET') {
      try {
        const { networkInterfaces } = await import('os');
        const nets = networkInterfaces();
        const ips: string[] = [];
        for (const addrs of Object.values(nets)) {
          for (const a of addrs || []) {
            if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
          }
        }
        ips.sort((a, b) => rankLanIp(a) - rankLanIp(b));
        return jsonResponse({ ips });
      } catch (error) {
        console.error('Failed to list network interfaces:', error);
        return jsonResponse({ error: 'Failed to list network interfaces' }, 500);
      }
    }
  }

  if (path === '/api/v1/devices/streamdeck/connect') {
    if (method === 'POST') {
      try {
        const body = await _req.json();
        const { devicePath } = body;

        // Always really load the binding: the "no HID" cache cannot
        // block a manual retry (autostart with USB not ready).
        resetElgatoCache();
        // Multi-deck (item 234): with an explicit path it connects on ITS
        // connection (a new secondary if the primary already serves another deck;
        // the primary is never closed to open another path). Without a path,
        // historic primary path (first enumerated).
        let targetDriver: any = streamDeckDriver;
        let success = false;
        if (typeof devicePath === 'string' && devicePath) {
          const drv = await connectDeckAtPath(devicePath);
          targetDriver = drv ?? streamDeckDriver;
          success = !!drv;
        } else {
          success = await streamDeckDriver.connect(devicePath);
        }

        if (success) {
          console.log('🎛️ StreamDeck connected successfully, restoring hardware session...');
          try {
            services.wsManager?.broadcast?.(
              'device.online',
              { deviceId: targetDriver.getDeviceId(), online: true, via: 'connect' },
              'devices',
            );
          } catch { /* best-effort */ }

          // The current profile assignment rules: the deck shows ITS assigned
          // page (validated + fallback to the profile's first page). Only if
          // there is nothing to apply is the global view used as fallback.
          let applied: string | null = null;
          try {
            applied = await targetDriver.applyProfileAssignment();
          } catch {
            applied = null;
          }
          if (applied) {
            console.log('🎛️ Hardware assignment applied:', applied);
          } else {
            const view = targetDriver.getSessionView();
            console.log('🎛️ Hardware session view:', view);

            if (!view.pageId) {
              const currentProfile = db.getCurrentProfile();
              console.log('🎛️ Current profile (fallback):', currentProfile);

              if (currentProfile) {
                const currentPage = db.getCurrentPage(currentProfile.id);
                console.log('🎛️ Current page (fallback):', currentPage);

                if (currentPage) {
                  console.log('🎛️ Updating StreamDeck with fallback page:', currentPage.id);
                  await targetDriver.updateFromPage(currentPage.id);
                } else {
                  console.log('🎛️ No current page found');
                }
              } else {
                console.log('🎛️ No current profile found');
              }
            }
          }
        }

        return jsonResponse({
          success,
          connectedDevice: success ? targetDriver.getConnectedDevice() : streamDeckDriver.getConnectedDevice(),
          deviceId: targetDriver.getDeviceId(),
        });
      } catch (error) {
        console.error('Failed to connect to StreamDeck:', error);
        return jsonResponse({ error: 'Failed to connect to StreamDeck' }, 500);
      }
    }
  }

  if (path === '/api/v1/devices/streamdeck/disconnect') {
    if (method === 'POST') {
      try {
        // Optional body {deviceId}: disconnects THAT connection (multi-deck);
        // without a body (historic) it disconnects the primary.
        let body: any = {};
        try { body = await _req.json(); } catch { body = {}; }
        const wanted = typeof body?.deviceId === 'string' && body.deviceId ? body.deviceId : null;
        const drv: any = wanted ? (getDeckDriverForDevice(wanted) ?? streamDeckDriver) : streamDeckDriver;
        await drv.disconnect();
        return jsonResponse({ success: true, deviceId: drv.getDeviceId() });
      } catch (error) {
        console.error('Failed to disconnect StreamDeck:', error);
        return jsonResponse({ error: 'Failed to disconnect StreamDeck' }, 500);
      }
    }
  }

  if (path === '/api/v1/devices/streamdeck/status') {
    if (method === 'GET') {
      const grid = streamDeckDriver.getGridGeometry();
      const { resolveLiveDeckModelId } = await import('../devices');
      // Real library identity (modelInfo.id 7.9) if present; if
      // not, the resolved model falls back to the grid guess. `modelGuess` is
      // kept for compatibility but already resolved (lib > guess): a
      // + 4×2 with modelInfo reports 'plus', not 'neo'.
      const libModelId = (() => {
        try {
          return streamDeckDriver.getModelId?.() ?? null;
        } catch {
          return null;
        }
      })();
      const liveModel = resolveLiveDeckModelId(libModelId, grid);
      // If we already have the HID open, the official app cannot hold it:
      // skip the process scan (powershell spawn, ~0.5-2 s) and the
      // HID listing. Conflict is only looked for when we are NOT connected.
      const connected = streamDeckDriver.isConnected();
      let conflictProcesses: Array<{ name: string; pid: number | null }> = [];
      let hidBusyHint = false;
      if (!connected) {
        try {
          conflictProcesses = await getConflictProcessesCached();
        } catch {
          conflictProcesses = [];
        }
        // HID busy: ONLY with a live official process and an empty HID list
        // (the app holds it exclusively and does not enumerate it). An empty list
        // WITHOUT a process is normal on machines without a Stream Deck (fresh
        // install, web/app as deck): it is no clue to anything and must not
        // trigger the "USB aún no listo" notice. Before, `devs.length === 0`
        // marked hid-busy for every user without USB.
        try {
          const devs = await streamDeckDriver.listDevices();
          hidBusyHint = conflictProcesses.length > 0 && devs.length === 0;
        } catch {
          hidBusyHint = false;
        }
      }
      const detected = conflictProcesses.length > 0;
      return jsonResponse({
        isConnected: streamDeckDriver.isConnected(),
        connectedDevice: streamDeckDriver.getConnectedDevice(),
        keyCount: streamDeckDriver.getKeyCount(),
        grid,
        // Resolved BunDeck model (mapped lib modelInfo > guess).
        modelGuess: liveModel,
        // Raw library id (DeviceModelId 7.9) or null without HW/without
        // modelInfo. numEncoders/numLcdSegments: 0 if the model has none.
        modelId: libModelId,
        numEncoders: (() => {
          try {
            return streamDeckDriver.getNumEncoders?.() ?? 0;
          } catch {
            return 0;
          }
        })(),
        numLcdSegments: (() => {
          try {
            return streamDeckDriver.getNumLcdSegments?.() ?? 0;
          } catch {
            return 0;
          }
        })(),
        // Multi-deck (item 234): all connections registered with their own
        // state. The fields above remain the PRIMARY
        // (compat). Conflict per device: the official process is
        // global, but an already-open connection owns its HID ('none') and the
        // virtual has no HID to dispute ('none' always).
        connections: (() => {
          try {
            return listDeckConnections().map((drv: any) => ({
              deviceId: drv.getDeviceId(),
              kind: drv.deckKind ?? 'physical',
              isConnected: !!drv.isConnected?.(),
              connectedDevice: drv.getConnectedDevice?.() ?? null,
              keyCount: drv.getKeyCount?.() ?? 0,
              grid: drv.getGridGeometry?.() ?? null,
              modelId: drv.getModelId?.() ?? null,
              numEncoders: drv.getNumEncoders?.() ?? 0,
              numLcdSegments: drv.getNumLcdSegments?.() ?? 0,
              conflictReason: (drv.deckKind === 'virtual' || drv.isConnected?.())
                ? 'none'
                : conflictReason(detected, hidBusyHint),
            }));
          } catch {
            return [];
          }
        })(),
        // Dev simulator: only reports (enabled/connected); without the flag
        // there is never a connected virtual nor does it appear in logs as such.
        virtualDeck: {
          enabled: (() => { try { return virtualDeckManager.isEnabled(); } catch { return false; } })(),
          connected: (() => { try { return virtualDeckManager.isConnected(); } catch { return false; } })(),
          deviceId: (() => { try { return virtualDeckManager.getDeviceId(); } catch { return null; } })(),
          modelId: (() => { try { return virtualDeckManager.getModelId(); } catch { return null; } })(),
        },
        // Native binding state: distinguishes "no hardware" (binding OK,
        // empty list) from "no support" (missing hid/ or USB error).
        hid: getHidSupportStatus(),
        conflict: {
          detected,
          processes: conflictProcesses,
          hidBusyHint,
          reason: conflictReason(detected, hidBusyHint),
        },
      });
    }
  }

  // Closes the official Elgato app (internal allowlist only, never arbitrary
  // PIDs from the client). The UI uses it from the blocking dialog.
  if (path === '/api/v1/devices/streamdeck/close-official') {
    if (method === 'POST') {
      try {
        const { closed, remaining } = await closeConflictProcesses();
        return jsonResponse({ closed, remaining, detected: remaining.length > 0 });
      } catch (error) {
        console.error('Failed to close official StreamDeck app:', error);
        return jsonResponse({ error: 'Failed to close official StreamDeck app' }, 500);
      }
    }
  }

  if (path === '/api/v1/devices/streamdeck/test') {
    if (method === 'POST') {
      try {
        await streamDeckDriver.testStreamDeck();
        return jsonResponse({ success: true });
      } catch (error) {
        console.error('Failed to test StreamDeck:', error);
        return jsonResponse({ error: 'Failed to test StreamDeck' }, 500);
      }
    }
  }

  // Screen per device: brightness + dim + idle (persisted in settings
  // as `devices.<id>.*`, never global). Without `device`, the connected
  // deck is used (or the local session if there is no HW).
  if (path === '/api/v1/devices/streamdeck/display') {
    if (method === 'GET') {
      const device = url.searchParams.get('device') || streamDeckDriver.getDisplayDeviceId();
      try {
        const settings = streamDeckDriver.getDisplaySettings(device, db);
        return jsonResponse({ device, ...settings });
      } catch (error) {
        console.error('Failed to read StreamDeck display settings:', error);
        return jsonResponse({ error: 'Failed to read display settings' }, 500);
      }
    }
    if (method === 'POST') {
      const body = ((await _req.json()) as any) ?? {};
      const device =
        typeof body.device === 'string' && body.device ? body.device : streamDeckDriver.getDisplayDeviceId();
      const { brightness, dimAfterSec, idleMinutes, idleAction } = body;
      try {
        // Multi-deck: live settings (brightness/idle) go to the connection
        // of THAT device (persistence is already per `devices.<id>.*`).
        const drv: any = getDeckDriverForDevice(device) ?? streamDeckDriver;
        const settings = await drv.setDisplaySettings(
          { brightness, dimAfterSec, idleMinutes, idleAction },
          device,
          db,
        );
        try {
          services.wsManager?.broadcast('device.display', { device, ...settings }, 'devices');
        } catch {
          /* noop */
        }
        return jsonResponse({ device, ...settings });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Failed to save display settings';
        // Validation (keys/out of range) → 400; the rest → 500.
        const status = /debe ser|must be|integer|entre/i.test(msg) ? 400 : 500;
        if (status === 500) console.error('Failed to save StreamDeck display settings:', error);
        return jsonResponse({ error: msg }, status);
      }
    }
  }

  if (path === '/api/v1/devices/streamdeck/update-buttons') {
    if (method === 'POST') {
      try {
        const { buttonStates, pageId } = ((await _req.json()) as any) ?? {};

        console.log('🎛️ Received button states for update:', buttonStates);

        // Do not block: the full repaint runs in the background.
        // The HW's own session rules: the editor cannot change the view of the
        // physical deck by pushing its pageId (that was how navigating
        // in the browser moved the Stream Deck). If they ask for another
        // page different from the session's, the current session is refreshed.
        const { DatabaseService: DB } = await import('../db');
        let sessionPage: string | null = null;
        try {
          sessionPage = streamDeckDriver.getSessionView().pageId;
        } catch { sessionPage = null; }
        if (sessionPage && pageId && pageId !== sessionPage) {
          console.log(`🎛️ Ignorando pageId del editor (${pageId}): el HW muestra su sesión (${sessionPage})`);
        }
        const target = sessionPage ?? pageId ?? new DB().getSetting('current.page_id');
        if (streamDeckDriver.isConnected() && target && target !== 'null' && target !== '') {
          streamDeckDriver.scheduleUpdateFromPage(target);
        } else if (streamDeckDriver.isConnected()) {
          // With no known page, delegate to the legacy path in the background.
          streamDeckDriver.updateButtons(buttonStates, pageId).catch((e) =>
            console.error('Failed to update StreamDeck buttons:', e)
          );
        }
        return jsonResponse({ success: true, scheduled: true });
      } catch (error) {
        console.error('Failed to update StreamDeck buttons:', error);
        return jsonResponse({ error: 'Failed to update StreamDeck buttons' }, 500);
      }
    }
  }

  return null;
};
