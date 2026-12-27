/**
 * auto-open.test.ts — the daemon does not open the browser on its own when
 * the launcher manages it.
 *
 * Regression: every `ensure_daemon_spawned` from apply opened a tab
 * (`cmd /c start http://localhost:FRONTEND`), and after Exit/update the
 * user saw "the front up" even though the stack had already gone down.
 */
import { describe, it, expect } from 'bun:test';
import { shouldAutoOpenBrowser } from '../server';

describe('shouldAutoOpenBrowser', () => {
  it('abre en standalone prod (sin marcas del launcher)', () => {
    expect(shouldAutoOpenBrowser({} as any)).toBe(true);
  });

  it('no abre cuando lo spawnea el launcher (BUNDECK_MANAGED=1)', () => {
    expect(shouldAutoOpenBrowser({ BUNDECK_MANAGED: '1' } as any)).toBe(false);
  });

  it('no abre durante un apply (BUNDECK_NO_AUTO_OPEN=1)', () => {
    expect(shouldAutoOpenBrowser({ BUNDECK_NO_AUTO_OPEN: '1' } as any)).toBe(false);
  });
});
