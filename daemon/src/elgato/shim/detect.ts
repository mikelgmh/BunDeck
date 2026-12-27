/**
 * detect.ts — Classifies an Elgato CodePath's style without running it.
 *
 * - `'sdk'`: imports the SDK (`@elgato/streamdeck` or `streamdeck.*`) → the
 *   classic bridge auto-registers it in the fake SDK (`sdk.ts`).
 * - `'raw'`: speaks the WebSocket protocol raw (AUS-UV style:
 *   `new WebSocket` + `registerEvent`/`registerPlugin` + sends
 *   `setTitle`/`setImage`/`getSettings`/...) without importing the SDK → needs
 *   the in-Worker raw adapter (`raw-transport.ts`).
 * - `'unknown'`: no clear markers (treated as SDK for
 *   compatibility: the classic bridge is the default path).
 *
 * Heuristic over the source text, with no dependencies.
 */

export type ElgatoCodeStyle = 'sdk' | 'raw' | 'unknown';

const SDK_FROM = /from\s+['"]@elgato\/streamdeck['"]/;
const SDK_IMPORT_CALL = /import\s*\(\s*['"]@elgato\/streamdeck['"]\s*\)/;
const SDK_REQUIRE = /require\s*\(\s*['"]@elgato\/streamdeck['"]\s*\)/;
const STREAMDECK_DOT = /streamdeck\s*\.\s*(?:action|actions|connect|settings|devices|system|profiles|logger)/i;
const WS_NEW = /new\s+WebSocket\s*\(/;
const REGISTER_EVENT = /register(?:Event|Plugin)/;
const RAW_VERB = /\b(?:setTitle|setImage|setState|showAlert|showOk|getSettings|setSettings|setGlobalSettings|getGlobalSettings|sendToPropertyInspector|sendToPlugin|logMessage|openUrl|switchToProfile)\b/;
const RAW_EVENT_LITERAL = /['"]\b(?:willAppear|keyDown|keyUp|didReceiveSettings|didReceiveGlobalSettings|willDisappear|propertyInspectorDidAppear)\b['"]/;

/** Does the source import the Elgato SDK? */
export function importsElgatoSdk(code: string): boolean {
  if (typeof code !== 'string') return false;
  return SDK_FROM.test(code) || SDK_IMPORT_CALL.test(code) || SDK_REQUIRE.test(code) || STREAMDECK_DOT.test(code);
}

/** Does the source speak the raw protocol (WebSocket + register + verbs)? */
export function looksLikeRawProtocol(code: string): boolean {
  if (typeof code !== 'string') return false;
  if (!WS_NEW.test(code)) return false;
  if (!REGISTER_EVENT.test(code)) return false;
  return RAW_VERB.test(code) || RAW_EVENT_LITERAL.test(code);
}

/**
 * Classifies the CodePath's style. The SDK wins: a plugin that imports the
 * SDK and also opens sockets is considered `'sdk'` (the fake SDK already covers
 * `streamDeck.connect()`).
 */
export function detectElgatoCodeStyle(code: string | null | undefined): ElgatoCodeStyle {
  if (typeof code !== 'string' || !code.trim()) return 'unknown';
  if (importsElgatoSdk(code)) return 'sdk';
  if (looksLikeRawProtocol(code)) return 'raw';
  return 'unknown';
}
