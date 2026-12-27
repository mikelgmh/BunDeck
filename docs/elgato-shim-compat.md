# Matriz de compatibilidad — Shim Elgato en-Worker (v2)

Fecha: 2026-11-24. Modo: `elgato/shim/` (cero procesos `node`, cero `Bun.serve` por plugin).
Legacy por proceso (`host.ts`/`runtime.ts`): deprecated, solo con `LIBREDECK_ELGATO_SHIM=0`.

El shim distingue dos estilos de CodePath (`detectElgatoCodeStyle` en
`elgato/shim/detect.ts`, heurística sin ejecutar):
- `sdk`: importa `@elgato/streamdeck` → bridge clásico (auto-registro en el
  falso SDK).
- `raw`: protocolo WebSocket en crudo sin SDK (`new WebSocket` +
  `registerEvent`/`registerPlugin` + `setTitle`/`setImage`/`getSettings`/...)
  → bridge raw con transporte virtual en memoria (`raw-transport.ts`).
- `unknown`: sin marcadores → se trata como SDK (camino por defecto).

## Fixtures versionadas (propias, JS puro, Keypad)

Viven en `daemon/src/test/fixtures/elgato/<nombre>-v<N>/` y se ejercitan en
`daemon/src/test/elgato-shim.test.ts` (bun:test) y
`web/tests/e2e/elgato-shim.spec.ts` (Playwright, requiere daemon en :3001).

| Fixture | Versión | Cubre | Resultado bun:test |
|---|---|---|---|
| `counter-v1` | 1.0.0 | keyDown/Up, willAppear, settings persistidas, setTitle/setState, hold corto+largo, contexto único por botón, import→key→state, arranque <2s | ✅ |
| `clock-settings-v1` | 1.2.0 | settingsSchema desde `SettingsDefaults`, params→settings, didReceiveSettings, sendToPropertyInspector→evento | ✅ |
| `image-v1` | 1.0.0 | setImage relativo resuelto contra `elgato/` | ✅ |
| `alert-v1` | 2.0.0 | showAlert/showOk alternados | ✅ |
| `openurl-v1` | 1.0.0 | system.openUrl → evento `system.open-url` (sin abrir nada en servidor/tests) | ✅ |
| `multi-v1` | 1.1.0 | 2 acciones Keypad, 1 acción BunDeck por acción Elgato, contextos independientes | ✅ |
| `mixed-v1` | 1.0.0 | Keypad funciona + acción Encoder responde a rotate/push; dispararla como tecla es no-op guardado | ✅ |
| `sdk-v1` | 1.0.0 | Fixture SDK mínima (register + willAppear/keyDown/Up vía `@elgato/streamdeck`) | ✅ |
| `raw-v1` | 1.0.0 | Fixture raw mínima estilo AUS-UV (`new WebSocket` + `registerPlugin` + `setTitle` al `keyDown`, eco de settings) | ✅ |
| `dialonly-v1` | 1.0.0 | dial-only → importa activo como acción Encoder y responde a rotate | ✅ |

## Matriz por estilo de plugin (bridge v2)

| Tipo (UUID) | Estilo | Estado esperado | Notas |
|---|---|---|---|
| DeckCal (`com.ewels.deckcal`) | SDK | ✅ esperado | Caso de referencia de la auditoría; requiere `bin/plugin.js` compilado o build desde fuentes (automático si hay `package.json`+`scripts.build`) |
| SEMS (`dev.neave.sems.solar.monitoring`, SDK `@elgato/streamdeck ^2.0.0` + rollup) | SDK | ✅ esperado | `tryBuildElgatoFromSource` ejecuta `rollup -c` vía `scripts.build`; bridge clásico sin cambios |
| AUS-UV (`com.peterneave.streamdeck-plugin-au-uv`, raw `ws@8` + `fast-xml-parser`, bundle esbuild) | raw | ✅ esperado | `tryBuild` prueba `scripts.build` y cae a `scripts.bundle` (esbuild, reintento con npm); el bridge prefiere la fuente raw (`plugin.js`) al bundle opaco y reescribe `from "ws"` al socket virtual |
| Cualquier plugin JS + solo Keypad (SDK) | sdk | ✅ esperado | Si solo trae `CodePathMac`/`CodePathWin` sin genérico, `isElgatoManifest` ya lo acepta |
| Cualquier plugin JS + solo Keypad (raw, sin SDK) | raw | ✅ esperado | Transporte virtual: `willAppear/keyDown/keyUp/didReceiveSettings/didReceiveGlobalSettings` + `setTitle/setImage/setState/showAlert/showOk/setSettings/getSettings/setGlobalSettings/getGlobalSettings/openUrl/logMessage/sendToPropertyInspector`; mismo contexto único por botón (`ld:<plugin>:<acción>:<buttonId>`) y hold real |
| Plugin con `.exe`/`.dll`/`.so` o `bin/` nativo | nativo | ⛔ `needs-manual` | Sin ejecutables en el Worker; motivo en `last_error` |
| Plugin solo dial/encoder | dial-only | ✅ esperado | Las acciones Encoder importan como acciones BunDeck de encoder (ver sección de diales); sin encoder configurado para el gesto, la ejecución es no-op silencioso |

## Plugins reales de marketplace.elgato.com (validación manual)

No se descargan automáticamente: las licencias de cada plugin lo permiten para
uso propio, pero no redistribuimos binarios. Procedimiento: descargar el
`.streamDeckPlugin` desde la tienda, `POST /api/v1/plugins/import-elgato`
con `{ "url": "file:///..." }` o `{ "dir": "<carpeta>" }`, y registrar aquí.

> Nota: los plugins raw usan `fetch` global (red directa) en vez de
> `http.fetch` mediado: necesitan el permiso `network` igualmente, pero el
> tráfico no pasa por el puente del padre (límite 30s/5MB no aplicable).

| Plugin (UUID) | Tipo | Estado esperado | Notas |
|---|---|---|---|
| Plugin con Property Inspector web | JS/Node | ⚠️ parcial | La PI no tiene UI en BunDeck: `sendToPropertyInspector` → log + evento `elgato.pi-send`; los ajustes se editan vía `settingsSchema` generado |
| Plugin con `switchToProfile` | JS/Node | ⚠️ emulado | No-op avisado + evento `profile.switch` (mapeo a page/select pendiente) |

## Diales/encoders: mapeo gesto BunDeck → handler Elgato (item 235)

Las acciones con `Controllers: ["Encoder"]` se importan como acciones
BunDeck normales (con sus `controllers` declarados en el manifiesto
convertido) y se asignan a triggers de encoder igual que cualquier otra
acción. La ejecución entra por el mismo camino que el hardware físico, el
virtual GPUI y el simulador dev (`POST /api/v1/encoders/press` →
`executeEncoderFlow`); el shim no distingue el origen más allá del
contexto (`source`/`deviceId`) que ya trae el gesto.

| Gesto BunDeck | Handler del plugin | Payload añadido |
|---|---|---|
| `cw` / `ccw` (una ejecución por report de rotación) | `onDialRotate` ×1 | `ticks` con signo (total del report, sin partir ni agregar), `pressed`, `coordinates{column,row}`, `controller:"Encoder"` |
| `push` resuelto a `short`/`long`/`double`/`triple` | `onDialDown` + `onDialUp` ×1 par | `coordinates`, `controller:"Encoder"` (en `long` hay espera real entre down y up, igual que en teclas) |
| `touch` / `longTouch` | `onTouchTap` ×1 | `coordinates`, `tapPos:[x,y]` si hay posición, `hold` (true en `longTouch`) |
| `swipe` | — (sin evento en el SDK de plugins; es gesto solo-HID) | No-op con log `debug` acotado |

- **Mapeo pressType → down/up**: el driver ya resuelve el pressType antes
  de ejecutar (PressTracker); cada ejecución `push:*` es una pulsación
  completa, así que el plugin recibe su par down/up una vez por gesto
  resuelto, como haría una tecla. `double`/`triple` no tienen noción
  multi-tap en el plugin: también son un par down/up.
- **Coordenadas**: el modelo persistido de encoder solo conoce el índice,
  así que `column = encoderIndex` y `row = 0` (emulación documentada,
  igual que las coordenadas `{0,0}` de teclas), salvo que el contexto
  traiga coordenadas explícitas.
- **Feedback**: `setFeedback` mapea `title`/`$A0` y `value`/`$A1`
  (escalar o `{value}`) al snapshot visual (`feedback.title`/`feedback.value`)
  y los emite como evento `elgato.feedback`. El pintado del segmento sigue
  gobernado por la config `feedback` del encoder (`titleTemplate`/`valueVar`
  sobre vars), así que hoy el feedback del plugin no pinta por sí solo en el
  segmento. El resto de claves se ignora con un log `debug` acotado por llamada.
- **Superficie**: si el manifiesto declara `controllers`, disparar una
  acción solo-Encoder como tecla (o una solo-Keypad como encoder) es un
  no-op guardado con `warn` acotado, y la paleta solo la ofrece en su
  superficie. Las instalaciones previas al item 235 deben reimportarse
  para ganar las acciones Encoder que antes se descartaban; el bridge se
  regenera solo al cargar (versión 3) si el manifiesto ya las contiene.
- **Sin encoder para ese device/gesto**: sigue siendo no-op silencioso
  (sin regresión): no hay error visible más allá del log existente.

### Qué queda fuera de v2 (explícito)

- Layouts declarativos de dial (`setFeedbackLayout`, items `$X1`/`$A0`/`$B1`/`$B2`/`$C1` del runtime Elgato): **no** se implementan; de `setFeedback` solo se mapea título/valor al snapshot/evento (sin pintado propio en el segmento, ver arriba), y `setFeedbackLayout`/`setTriggerDescription` se ignoran con log `debug` acotado. Sin motor de layouts en esta fase.
- `swipe` de tira como evento de plugin: no existe en el SDK oficial de plugins (solo a nivel HID), así que no se mapea a ningún handler.
- Property Inspector HTML: sin WebView; ajustes vía schema generado + `didReceiveSettings` en cada pulso.
- `switchToProfile` real (navegación entre páginas por nombre Elgato): emulado como no-op avisado.
- `setImage` binario en la UI: la ruta se resuelve contra el paquete y viaja en `elgato.state`, pero el render depende del frontend.
- `titleParameters`/`deviceDidConnect`/`appLaunch` con valores reales: emitidos con valores básicos documentados como emulados (coordenadas `{0,0}`, `userDesiredState {}`).
- Dependencias nativas (`node-gyp`, `node-hid`, `serialport`, `sqlite3`, ...): no se instalan; el plugin queda `needs-manual` con el motivo.
- Nodos `bin/` sin compilar y sin `scripts.build`/`scripts.bundle`: `needs-manual` (CodePath ausente).
- Bundles opacos sin fuentes raw (bundle con `ws` dentro y sin `plugin.js` fuente en el paquete): el bridge cae al camino SDK/`unknown`; sin adaptador posible hasta que el autor publique fuentes.
- `sendToPlugin`/`didReceiveGlobalSettings` push en caliente (SDK): los settings globales se leen/escriben, pero el push al Worker ocurre en el próximo pulso/willAppear.

## Detalles de implementación del camino raw (v2)

- Bun trae un `ws` incorporado con prioridad sobre `node_modules` (ni `paths`
  de tsconfig ni `Bun.plugin(onResolve)` lo ven): el stub `node_modules/ws`
  es solo fallback para otros runtimes. El bridge genera
  `elgato/shim-raw-entry.js` (copia del entry con `from "ws"`/`import("ws")`/
  `require("ws")` reescritos a `elgato-raw-transport.js`); las fuentes
  originales no se tocan y los imports relativos se preservan (la copia vive
  en el mismo directorio).
- Si el CodePath es un bundle opaco (esbuild/rollup con `ws` dentro),
  `findRawSourceEntry` prefiere la fuente raw del paquete que mencione el
  UUID (caso AUS-UV: `plugin.js` sobre `bin/plugin.js`); el entry efectivo
  queda en `x-elgato.bridgeEntry` del manifest convertido.
- `installRawGlobals` fija `globalThis.WebSocket` al socket virtual y
  `process.argv` (`-port/-pluginUUID/-registerEvent`) antes del import
  dinámico del entry; el import es dinámico a propósito (un static import se
  izaría antes que los globales).
- `WebSocket.Server` lanza (cero `Bun.serve` por plugin); `process.argv` real
  del Worker no se usa para nada más.
