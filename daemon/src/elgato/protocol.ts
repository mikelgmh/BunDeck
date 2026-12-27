/**
 * protocol.ts — Types and helpers for the Elgato Stream Deck protocol (phase 2).
 *
 * Reference: @elgato/streamdeck SDK for Node (e.g. DeckCal
 * `com.ewels.deckcal`, `node bin/plugin.js -port <p> -pluginUUID
 * <uuid> -registerEvent <event> -info <json>` process), which connects over WebSocket
 * to `ws://localhost:<port>`.
 *
 * Directions:
 *  - plugin → host: `registerEvent` (or `registerPlugin` in SDK v1), plus the
 *    `setTitle`, `setImage`, `setState`, `showAlert`, `showOk`,
 *    `setSettings`, `getSettings`, `setGlobalSettings`, `getGlobalSettings`,
 *    `openUrl`, `logMessage`, `sendToPropertyInspector`, `switchToProfile`.
 *  - host → plugin: `keyDown`, `keyUp`, `willAppear`, `willDisappear`,
 *    `didReceiveSettings`, `didReceiveGlobalSettings`,
 *    `applicationDidLaunch`, `applicationDidTerminate`, `deviceDidConnect`,
 *    `deviceDidDisconnect`, `propertyInspectorDidAppear`,
 *    `propertyInspectorDidDisappear`, `sendToPlugin`, `titleParametersDidChange`.
 */

/** First message the plugin sends when connecting (modern SDK). */
export const REGISTER_EVENT = 'registerEvent';
/** Registration variant of the classic SDK (v1). */
export const REGISTER_PLUGIN_EVENT = 'registerPlugin';

/** Events the HOST can send to the plugin. */
export type HostToPluginEvent =
  | 'keyDown'
  | 'keyUp'
  | 'willAppear'
  | 'willDisappear'
  | 'titleParametersDidChange'
  | 'deviceDidConnect'
  | 'deviceDidDisconnect'
  | 'applicationDidLaunch'
  | 'applicationDidTerminate'
  | 'systemDidWakeUp'
  | 'didReceiveSettings'
  | 'didReceiveGlobalSettings'
  | 'propertyInspectorDidAppear'
  | 'propertyInspectorDidDisappear'
  | 'sendToPlugin';

/** Commands/events the PLUGIN can send to the host. */
export type PluginToHostEvent =
  | typeof REGISTER_EVENT
  | typeof REGISTER_PLUGIN_EVENT
  | 'setTitle'
  | 'setImage'
  | 'setState'
  | 'showAlert'
  | 'showOk'
  | 'setSettings'
  | 'getSettings'
  | 'setGlobalSettings'
  | 'getGlobalSettings'
  | 'openUrl'
  | 'logMessage'
  | 'sendToPropertyInspector'
  | 'switchToProfile';

/** Generic protocol message (both directions). */
export interface ElgatoMessage {
  event: string;
  action?: string;
  context?: string;
  device?: string;
  payload?: any;
  /** Plugin UUID in the registration message. */
  uuid?: string;
}

/** host → plugin message. */
export interface HostToPluginMessage extends ElgatoMessage {
  event: HostToPluginEvent;
}

/** plugin → host message. */
export interface PluginToHostMessage extends ElgatoMessage {
  event: PluginToHostEvent;
}

/** Launch arguments for the Elgato plugin process. */
export interface ElgatoRegisterArgs {
  /** WS port where the host listens. */
  port: number;
  /** Plugin UUID (`-pluginUUID`). */
  pluginUUID: string;
  /** Registration event name (`-registerEvent`, normally `registerEvent`). */
  registerEvent: string;
  /** Already-parsed `-info` object. */
  info: any;
}

/**
 * Parses the Elgato plugin's `process.argv.slice(2)`:
 * `-port <p> -pluginUUID <uuid> -registerEvent <event> -info <json>`.
 * Throws if `-port` or `-pluginUUID` is missing.
 */
export function parseRegisterArgs(argv: string[]): ElgatoRegisterArgs {
  const flag = (name: string): string | null => {
    const i = argv.indexOf(name);
    if (i < 0 || i + 1 >= argv.length) return null;
    return argv[i + 1];
  };
  const portRaw = flag('-port');
  const pluginUUID = flag('-pluginUUID');
  const registerEvent = flag('-registerEvent') ?? REGISTER_EVENT;
  const infoRaw = flag('-info');
  if (!portRaw) throw new Error('Falta argumento -port');
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Puerto inválido en -port: '${portRaw}'`);
  }
  if (!pluginUUID) throw new Error('Falta argumento -pluginUUID');
  let info: any = {};
  if (infoRaw) {
    try {
      info = JSON.parse(infoRaw);
    } catch {
      throw new Error('Argumento -info no es JSON válido');
    }
  }
  return { port, pluginUUID, registerEvent, info };
}

export interface ElgatoDeviceInfo {
  id: string;
  name: string;
  /** 0 = classic StreamDeck. */
  type: number;
  size: { columns: number; rows: number };
}

export interface BuildInfoOptions {
  pluginUUID: string;
  pluginVersion?: string;
  appVersion?: string;
  deviceId?: string;
  deviceName?: string;
  columns?: number;
  rows?: number;
}

/**
 * Builds the `-info` object the host passes to the plugin at startup.
 * Includes `application`, `plugin`, `devicePixelRatio`, `colors`, `devices`
 * and `devicesInfo`, just like Elgato's real software.
 */
export function buildInfoObject(opts: BuildInfoOptions): any {
  const deviceId = opts.deviceId ?? 'BUNDECK-VIRTUAL-1';
  return {
    application: {
      language: 'en',
      platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux',
      platformVersion: process.version,
      version: opts.appVersion ?? '6.4.0',
    },
    plugin: {
      uuid: opts.pluginUUID,
      version: opts.pluginVersion ?? '1.0.0',
    },
    devicePixelRatio: 2,
    colors: {
      systemColorDark: '#2d2d2d',
      systemColorDesaturatedDark: '#535353',
      systemColorLight: '#e1e1e1',
      systemColorDesaturatedLight: '#c9c9c9',
      systemColorMid: '#878787',
      systemColorDesaturatedMid: '#a0a0a0',
    },
    devices: [deviceId],
    devicesInfo: [
      {
        id: deviceId,
        name: opts.deviceName ?? 'BunDeck Virtual',
        type: 0,
        size: { columns: opts.columns ?? 5, rows: opts.rows ?? 3 },
      } satisfies ElgatoDeviceInfo,
    ],
  };
}

/** Serialized version of `buildInfoObject` (what goes in `-info`). */
export function buildInfoJson(opts: BuildInfoOptions): string {
  return JSON.stringify(buildInfoObject(opts));
}

/** ID of the virtual device the host emulates. */
export const VIRTUAL_DEVICE_ID = 'BUNDECK-VIRTUAL-1';

/**
 * Builds a host → plugin message (keyDown/keyUp/willAppear/...).
 */
export function buildHostMessage(
  event: HostToPluginEvent,
  opts: { action: string; context: string; device?: string; payload?: any }
): HostToPluginMessage {
  return {
    event,
    action: opts.action,
    context: opts.context,
    device: opts.device ?? VIRTUAL_DEVICE_ID,
    payload: opts.payload ?? {},
  };
}

/** Is it a plugin registration message? */
export function isRegisterMessage(msg: any): boolean {
  return !!msg && (msg.event === REGISTER_EVENT || msg.event === REGISTER_PLUGIN_EVENT);
}

/** Safely extracts the payload (the SDK sometimes omits it). */
export function payloadOf(msg: any): any {
  return msg?.payload ?? {};
}
