/**
 * kioskTransport - honest LED -> kiosk-bar i18n-key mapping.
 *
 * The red LED (`disconnected`) showed the "P2P" text because the label
 * only distinguished relay from the rest. Each state now shows its text:
 * P2P only in green, Relay in amber, and the rest (testing/connecting/
 * disconnected) their own text.
 */

export type KioskTransport = 'p2p' | 'relay' | 'disconnected' | 'probing' | 'connecting';

/** i18n key of the label next to the LED (the component applies `t()`). */
export function kioskTransportLabelKey(transport: KioskTransport): string {
  switch (transport) {
    case 'relay':
      return 'bd.remoteUiTransportRelay';
    case 'disconnected':
      return 'bd.tunnelTransportDisconnected';
    case 'probing':
      return 'bd.tunnelTransportProbing';
    case 'connecting':
      return 'bd.tunnelTransportConnecting';
    case 'p2p':
    default:
      return 'bd.remoteUiTransportP2p';
  }
}
