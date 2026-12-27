/**
 * Sessions per device/client: pure routing logic.
 *
 * Each WS client (browser/hardware/relay) has its own stable `deviceId`,
 * with an independent `profileId/pageId` view persisted in `device_sessions`.
 * These functions do not touch sockets: `ws.ts` (daemon) uses them and they are tested
 * without a network in `src/test/device-sessions.test.ts`.
 */

/** Destination of a navigation (page.select/profile.select/actions). */
export type NavTargets =
  | { kind: 'self' } // only the device that executes it (default)
  | { kind: 'devices'; ids: string[] } // one or more specific deviceIds
  | { kind: 'all' }; // broadcast to all

/**
 * Resolves a navigation destination from the message payload.
 * Accepts `target`, `deviceId`/`device_id`, `targets[]` or `broadcast:true`.
 * With no explicit destination → only the sender (`self`).
 * `target:'all'` (or `broadcast:true`, `'*'`) → broadcast.
 */
export function resolveNavTargets(payload: any, senderDeviceId: string): NavTargets {
  const p = payload ?? {};
  const raw =
    p.target ?? p.deviceId ?? p.device_id ?? null;
  const broadcast =
    p.broadcast === true ||
    raw === 'all' ||
    raw === '*' ||
    (Array.isArray(p.targets) && (p.targets.includes('all') || p.targets.includes('*')));

  if (broadcast) return { kind: 'all' };

  if (typeof raw === 'string' && raw.length > 0) {
    if (raw === senderDeviceId || raw === 'self') return { kind: 'self' };
    return { kind: 'devices', ids: [raw] };
  }

  if (Array.isArray(p.targets)) {
    const ids = [...new Set(
      p.targets.filter((x: any) => typeof x === 'string' && x.length > 0 && x !== 'all' && x !== '*' && x !== 'self'),
    )] as string[];
    // explicit 'self' mixed in → the sender is included
    const withSelf = p.targets.includes('self') || p.targets.includes(senderDeviceId);
    const others = ids.filter((id) => id !== senderDeviceId);
    if (others.length === 0) return { kind: 'self' };
    if (withSelf) return { kind: 'devices', ids: [senderDeviceId, ...others] };
    return { kind: 'devices', ids: others };
  }

  return { kind: 'self' };
}

/**
 * Should this device apply a received navigation?
 * Directed messages carry `targetDeviceId`/`target`/`deviceId`;
 * legacy ones (global broadcast) carry no destination → they apply to all.
 */
export function isNavigationForDevice(payload: any, ownDeviceId: string, ownClientId?: string): boolean {
  const p = payload ?? {};
  const t = p.targetDeviceId ?? p.target ?? p.deviceId ?? p.device_id ?? null;
  const targets = Array.isArray(p.targets) ? p.targets : null;
  if (targets) {
    if (targets.length === 0) return true;
    return targets.includes('all') || targets.includes('*') ||
      targets.includes(ownDeviceId) ||
      (ownClientId ? targets.includes(ownClientId) : false);
  }
  if (t === null || t === undefined || t === '') return true; // compat: legacy broadcast
  if (t === 'all' || t === '*') return true;
  if (t === ownDeviceId) return true;
  if (ownClientId && (t === ownClientId || t === `client:${ownClientId}`)) return true;
  return false;
}

/** Normalizes the client kind to a known vocabulary. */
export function normalizeDeviceKind(kind: unknown): string {
  const k = typeof kind === 'string' ? kind.toLowerCase().trim() : '';
  if (k === 'browser' || k === 'web' || k === 'dashboard') return 'browser';
  if (k === 'hardware' || k === 'streamdeck' || k === 'elgato') return 'hardware';
  if (k === 'relay' || k === 'tunnel' || k === 'remote') return 'relay';
  if (k === 'cli' || k === 'api') return 'cli';
  // GPUI Virtual Deck (item 239): native window of its own, assignable deck
  // but NOT physical hardware (it never repaints the real Stream Deck).
  if (k === 'virtual-deck' || k === 'virtualdeck' || k === 'virtual') return 'virtual-deck';
  return k || 'unknown';
}
