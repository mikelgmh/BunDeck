/**
 * Centralized path management for BunDeck
 * Handles development vs production environment paths.
 * Canonical data dir: %APPDATA%/BunDeck/data (see resolveDataDir in ./config).
 */

import { join } from 'path';

// Detect if running from installed location (Program Files)
const isInstalled = process.execPath.includes('Program Files') || 
                    process.execPath.includes('Program Files (x86)');

/**
 * Get the data directory path
 * Delegates to config.resolveDataDir() for an absolute path compatible with Bun --compile and Electrobun
 */
export function getDataDir(): string {
  // Lazy import to avoid a cycle
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { resolveDataDir } = require('./config');
    return resolveDataDir();
  } catch {
    const custom = process.env.BUNDECK_DATA_DIR;
    if (custom) {
      return custom;
    }
    if (isInstalled) {
      const appDataDir = process.env.APPDATA || process.env.LOCALAPPDATA || process.cwd();
      return join(appDataDir, 'BunDeck', 'data');
    }
    return join(process.cwd(), '..', 'data');
  }
}

/**
 * Get the plugins directory path
 */
export function getPluginsDir(): string {
  return join(getDataDir(), 'plugins');
}

/**
 * Get the assets directory path
 */
export function getAssetsDir(): string {
  return join(getDataDir(), 'assets');
}

/**
 * Get the logs directory path
 */
export function getLogsDir(): string {
  return join(getDataDir(), 'logs');
}

/**
 * Get the database path
 */
export function getDbPath(): string {
  return join(getDataDir(), 'db.sqlite');
}

/**
 * Ensure all data directories exist with proper permissions.
 * Accepts an explicit base dir so as not to depend on the global env at
 * call time (tests: BUNDECK_DATA_DIR is process-global).
 * Without an argument it keeps the previous behavior.
 */
export async function ensureDataDirectories(baseDir?: string): Promise<void> {
  const fs = await import('fs');
  const root = baseDir ?? getDataDir();
  const dirs = [
    root,
    join(root, 'plugins'),
    join(root, 'assets'),
    join(root, 'logs')
  ];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}
