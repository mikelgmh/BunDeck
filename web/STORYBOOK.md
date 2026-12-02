# Storybook (web/)

Documentación y banco de pruebas visual de componentes. No toca `npm run dev/build`
ni los tests: las stories viven en `src/stories/` y vitest solo incluye
`*.{test,spec}` (ver `vite.config.ts`).

## Arranque

```bash
cd web
npm run storybook        # dev en http://localhost:6006
npm run build-storybook  # build estático a web/storybook-static/
```

Configuración: `web/.storybook/main.ts` (framework `@storybook/vue3-vite`,
alias `@`, plugin Tailwind v4) y `web/.storybook/preview.ts` (estilos globales
`global.css` + `bundeck.css` + `widget-data-anim.css`, theme dark, Pinia y
toolbar de idioma es/en que aplica `useI18nStore().setLocale()`).

> Nota: el repo usa TypeScript 7 (nativo, sin compiler API), así que Storybook
> no puede inferir props para la tabla de Docs/Controls. Las stories declaran
> `argTypes` explícitos; no cambies la versión de `typescript` por esto.

## Stories existentes

| Título | Stories (estados) |
|---|---|
| `BunDeck/SystemUpdateDialog` | `checking` (fetch sin respuesta), `uptodate`, `available`, `downloading` (42 %), `applying` (daemon caído → reconectando), `done`, `error` (checksum), `unmanaged` |
| `BunDeck/NavUpdateBadge` | pendiente v1.3.0 / sin pendiente (oculto) |
| `BunDeck/AboutVersionsBlock` | sincronizado, pendiente, mismatch en-uso≠instalada, unmanaged, error stale |
| `Widgets/MediaTransportControl` | 1×1, 1×2, solo lectura, error de envío (al pulsar) |
| `Widgets/VoicePanelControl` | Discord 1×1 y 1×2, Reuniones 2×2, Voicemod 1×2 |
| `Widgets/WorkflowControl` | Portapapeles 1×1 (carrusel) y 2×2 (lista), variable de flujo, OSC pad |

`SystemUpdateDialog` monta el componente **real** (`helpers/SystemUpdateStage.vue`
lo abre con `show()` y simula `/update/status|check|download|apply`; los casos
`applying`/`done` pulsan solos el botón de aplicar). El badge del nav y el
bloque about-versions son **réplicas fieles** del markup de `BunDeckApp.vue`
y `SettingsDialog.vue` (mismos `data-cy`, misma lógica de etiquetas):
el diálogo completo y el `SettingsDialog` entero son demasiado pesados para
montarlos tal cual (polling, múltiples fetches), así que se replica el
fragmento y se documenta la fuente en cada helper.

## Cómo añadir stories de un componente nuevo

1. Crea `src/stories/MiComponente.stories.ts` con `title` bajo `BunDeck/` o
   `Widgets/` y `tags: ['autodocs']`. Declara `argTypes` explícitos
   (ver nota TS 7 de arriba).
2. Sin backend: simula `fetch` con `helpers/fetchMock.ts`
   (`installFetchMock` + `json`), instalado en el `setup()` de un wrapper e
   restaurado en `onUnmounted`. Para widgets que usan `executeWidgetAction`
   (POST `/api/v1/actions/execute`) usa `helpers/widgetMocks.ts`
   (`installActionMock(execute, get)` o el decorador `withActionMock`).
3. Tamaños de modo libre: envuelve en `helpers/WidgetFrame.vue`
   (`<WidgetFrame :width="144" :height="296">`), porque los widgets usan
   container queries y responden al contenedor, no al viewport.
   Referencia: 1×1 = 144 px, 1×2 = 144×296, 2×2 = 296×296.
4. Idioma: no hagas nada, la toolbar global es/en del preview lo cubre.
5. Verifica: `npm run build-storybook` compila sin errores y
   `npx vitest run` sigue verde.
