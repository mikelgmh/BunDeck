/**
 * process.ts — Daemon process management (spawn, pidfile, kill).
 *
 * The CLI is an HTTP client of the daemon + a tool to manage its process:
 * this module concentrates everything that touches the OS (files, PIDs, spawns) so
 * that cli.ts only defines commands.
 */

import { spawn as bunSpawn, type SpawnOptions } from 'bun';
import { spawn as nodeSpawn } from 'node:child_process';
import { readdirSync, existsSync, unlinkSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { pickLatestDaemonExe, pidFilePath, daemonLogPath } from './cli-utils';
import type { LogFn } from './client';

const noop: LogFn = () => {};

/** Runs a command inheriting stdio and returns its exit code. */
export async function runCommand(
  command: string,
  args: string[] = [],
  options: SpawnOptions = {},
): Promise<number> {
  const proc = bunSpawn({
    cmd: [command, ...args],
    stdio: ['inherit', 'inherit', 'inherit'],
    windowsHide: true,
    ...options,
  });
  await proc.exited;
  return proc.exitCode || 0;
}

/**
 * Locates the daemon exe with the highest version next to the compiled CLI.
 * `searchDir` exists only for testing (default: dirname(process.execPath)).
 */
export async function getLatestDaemonExe(searchDir?: string): Promise<string | null> {
  const path = await import('path');
  const dir = searchDir ?? path.dirname(process.execPath);
  try {
    const files = readdirSync(dir);
    const selected = pickLatestDaemonExe(files);
    if (!selected) return null;
    return path.join(dir, selected);
  } catch {
    return null;
  }
}

export async function readPidFile(pidFile: string): Promise<number | null> {
  try {
    const raw = (await Bun.file(pidFile).text()).trim();
    const pid = Number(raw);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return pid;
  } catch {
    return null;
  }
}

export async function removePidFile(pidFile: string): Promise<void> {
  try {
    if (existsSync(pidFile)) unlinkSync(pidFile);
  } catch {
    // best effort
  }
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Kills by PID, targeted (no blind /IM on Windows). */
export async function killByPid(pid: number): Promise<boolean> {
  try {
    if (process.platform === 'win32') {
      // First a graceful attempt, then forced, on that PID only.
      let code = await runCommand('taskkill', ['/PID', String(pid)]);
      if (code !== 0 || isPidAlive(pid)) {
        await new Promise((r) => setTimeout(r, 1000));
        if (isPidAlive(pid)) {
          code = await runCommand('taskkill', ['/F', '/PID', String(pid)]);
        }
      }
      await new Promise((r) => setTimeout(r, 500));
      return !isPidAlive(pid);
    }
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return false;
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!isPidAlive(pid)) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      return false;
    }
    await new Promise((r) => setTimeout(r, 500));
    return !isPidAlive(pid);
  } catch {
    return false;
  }
}

export interface DetachedResult {
  pid: number | undefined;
  logPath: string;
  pidFile: string;
}

/**
 * Starts the daemon decoupled (cross-platform detached, no orphan `cmd /c start /B`
 * husk): stdio to data/logs/daemon.log + pidfile at data/daemon.pid.
 */
export async function spawnDetached(
  daemonExe: string,
  env: NodeJS.ProcessEnv,
  dataDir: string,
  opts?: { log?: LogFn },
): Promise<DetachedResult> {
  const log = opts?.log ?? noop;
  mkdirSync(join(dataDir, 'logs'), { recursive: true });
  const logPath = daemonLogPath(dataDir);
  const pidFile = pidFilePath(dataDir);
  const logFd = openSync(logPath, 'a');

  const child = nodeSpawn(daemonExe, [], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env,
    cwd: process.cwd(),
    windowsHide: true,
  });
  child.unref();
  // The child inherits its own fd; close ours.
  try {
    closeSync(logFd);
  } catch {
    /* noop */
  }

  if (child.pid) {
    await Bun.write(pidFile, String(child.pid));
    log(`PID ${child.pid} escrito en ${pidFile}, logs en ${logPath}`);
  }
  return { pid: child.pid, logPath, pidFile };
}

/**
 * Starts the daemon in the foreground: process bound to the terminal, inherited
 * stdio, clean Ctrl+C. Resolves with the daemon's exit code.
 */
export async function runForeground(
  daemonExe: string,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const proc = bunSpawn({
    cmd: [daemonExe],
    env,
    stdio: ['inherit', 'inherit', 'inherit'],
    cwd: process.cwd(),
    windowsHide: true,
  });
  const onSigint = () => {
    try {
      proc.kill();
    } catch {
      /* noop */
    }
  };
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigint);
  await proc.exited;
  process.off('SIGINT', onSigint);
  process.off('SIGTERM', onSigint);
  return proc.exitCode ?? 0;
}
