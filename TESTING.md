# BunDeck Testing

Esta guía explica cómo ejecutar los tests en BunDeck.

## 🧪 Tipos de Tests

### 1. **Unit Tests** (Bun Test Runner)
- **Daemon**: Tests unitarios para lógica del backend usando el test runner nativo de Bun
- **Frontend**: Tests unitarios para componentes Vue y utilidades con Vitest

### 2. **Integration Tests** (Bun Test Runner)
- Tests de integración entre módulos
- Tests de API endpoints

### 3. **E2E Tests** (Playwright)
- Tests end-to-end completos
- Simulación de usuario real

## 🚀 Ejecutar Tests

### Tests del Daemon
```bash
cd daemon
bun test              # Ejecutar todos los tests (test runner nativo de Bun)
bun test --watch      # Modo watch
bun test --coverage   # Con reporte de cobertura
```

### Tests del Frontend
```bash
cd web
bun run test          # Unit tests con Vitest
bun run test:watch    # Modo watch
bun run test:coverage # Con cobertura
bun run test:e2e      # E2E con Playwright (requiere daemon :3001 + web :4321 ya levantados)
bun run test:e2e:headed # E2E con navegador visible
bun run test:e2e:ui   # E2E en modo UI interactivo (debug)
```

### Tests Globales
```bash
# Desde la raíz del proyecto
bun run test          # daemon (bun:test) + web (vitest), lo que corre CI
bun run test:coverage # Cobertura completa
bun run test:e2e       # Solo E2E
```

## 📁 Estructura de Tests

```
daemon/
├── src/
│   ├── test/
│   │   ├── setup.ts
│   │   └── action-runner.test.ts
│   └── ...
└── package.json (con scripts bun test)

web/
├── src/
│   ├── test/
│   │   ├── setup.ts
│   │   └── ButtonEditor.test.ts
│   └── ...
├── tests/
│   └── e2e/                    # Playwright: 40 specs, 131 tests (verificado con --list)
│       ├── ../../playwright.config.ts  # baseURL :4321, 1 worker, sin webServer
│       ├── global-setup.ts     # crea el perfil "E2E Runner" + e2e.safe_mode
│       ├── global-teardown.ts  # limpia y restaura la vista del usuario
│       ├── helpers.ts          # seed por API (seedButton, gotoBoard, …)
│       ├── cleanup.ts          # barrido de restos de runs anteriores
│       └── *.spec.ts
├── vite.config.ts
└── package.json (con scripts bun test + playwright)
```

## 🛠️ Configuración

### Bun Test Runner (Unit/Integration - Daemon)
- **Environment**: Node.js nativo con Bun
- **Globals**: Habilitados para simplificar imports
- **Coverage**: Reportes integrados con Bun
- **Setup**: Archivo `src/test/setup.ts` para configuración global

### Vitest (Unit/Integration - Frontend)
- **Environment**: jsdom para simulación del DOM
- **Globals**: Habilitados para simplificar imports
- **Coverage**: Reportes HTML, JSON y texto
- **Setup**: Archivos de configuración global

### Playwright (E2E)
- **Base URL**: `http://localhost:4321` (Astro dev), daemon en `http://localhost:3001`
- **Workers**: 1, serie (`workers: 1`, `fullyParallel: false`) — el daemon es compartido
- **Config**: `web/playwright.config.ts` (sin `webServer`: NO arranca servidores solo)
- **Selector**: `data-cy` (`testIdAttribute: 'data-cy'`) — obligatorio en UI nueva
- **Screenshots**: solo en fallos (`web/test-results/`); vídeo desactivado
- **Aislamiento**: `global-setup.ts` crea el perfil dedicado **"E2E Runner"** (+ página `E2E Home`) y apunta `current.profile_id/page_id` a él; `global-teardown.ts` lo borra todo y restaura la vista previa del usuario. Los tests NUNCA tocan perfiles/páginas del usuario: cada spec crea sus propias páginas y las borra en `afterEach`. Así se puede seguir usando la app mientras corre la suite.
- **Modo seguro**: el setup activa `e2e.safe_mode` (acciones con efectos fuera de la app son no-ops logueados); el teardown lo desactiva.
- **Plan de cobertura**: ver `web/tests/e2e/COVERAGE-PLAN.md` (matriz spec↔feature, backlog, cómo añadir un spec).

## 📝 Escribir Tests

### Test Unitario (Bun Test Runner)
```typescript
import { describe, it, expect, mock } from 'bun:test'

describe('ActionRunner', () => {
  it('debería ejecutar acciones correctamente', () => {
    // Test implementation
  })
})
```

### Test Unitario (Vitest - Frontend)
```typescript
import { describe, it, expect } from 'vitest'

describe('MiComponente', () => {
  it('debería renderizar correctamente', () => {
    // Test implementation
  })
})
```

### Test E2E (Playwright)
```typescript
import { test, expect } from '@playwright/test';
import { getRunnerProfile, gotoBoard, deletePage } from './helpers';

test('la tecla creada por API se ve en el grid', async ({ page, request }) => {
  const profile = await getRunnerProfile(request);
  // …crear página por API, sembrar botón con seedButton…
  await gotoBoard(page);
  await expect(page.locator('[data-cy=bd-grid-key]').first()).toBeVisible();
  // …borrar la página en afterEach: nunca filtrar estado al siguiente spec…
});
```

## 🔧 Comandos Útiles

### Desarrollo con Tests
```bash
# Ejecutar tests del daemon en modo watch
cd daemon && bun test --watch

# Ejecutar solo tests específicos del daemon
cd daemon && bun test action-runner.test.ts

# Ejecutar tests del frontend
cd web && bun run test:watch

# Ejecutar con coverage del daemon
cd daemon && bun test --coverage
```

### Playwright (Tests E2E)
```bash
# Stack ya levantado en otras terminales (el config NO los arranca):
bun run dev             # daemon :3001 + web :4321 (+ launcher)
# o por separado: cd daemon && bun run dev | cd web && bun run dev

# Ejecutar la suite E2E (40 specs, 131 tests, 1 worker serie)
cd web && bun run test:e2e
# Solo un spec: cd web && bunx playwright test profiles
# Solo listar (sin servidores): cd web && bunx playwright test --list

# Debug interactivo / con navegador visible
cd web && bun run test:e2e:ui      # modo UI
cd web && bun run test:e2e:headed  # navegador visible

# Atajo raíz (levanta el stack solo vía start-server-and-test)
bun run test:e2e
bun run test:e2e:open  # idem pero abre Playwright UI (web test:e2e:ui)

# Limpiar restos de un run interrumpido
cd web && bun run test:e2e:cleanup
```

### Debugging
```bash
# Ejecutar tests del daemon con verbose
cd daemon && bun test --verbose

# Abrir Vitest UI para tests del frontend
cd web && bun run test:ui
```

## 📊 Cobertura

Los reportes de cobertura se generan en:
- `daemon/coverage/` - Cobertura del daemon
- `web/coverage/` - Cobertura del frontend

## 🚨 CI/CD

Para integración continua, usar:
```bash
bun run test:coverage  # Tests con cobertura
bun run test:e2e       # Tests E2E (inicia servidores automáticamente)
```

## 🐛 Troubleshooting

### Tests no pasan
1. Verificar que las dependencias estén instaladas
2. Para tests E2E, usar `bun run test:e2e` (inicia servidores automáticamente)
3. Si ejecutas manualmente, asegurar que el daemon esté ejecutándose en puerto 3001
4. Revisar logs de error en la consola

### Playwright no encuentra elementos
1. Agregar `data-cy` attributes a los elementos (obligatorio en UI nueva)
2. Usar `expect(...).toBeVisible()` con timeout en vez de esperas fijas
3. Verificar que el daemon esté corriendo en puerto 3001 y la web en 4321
4. A viewport <1360px la librería tapa el grid: usar 1600x900 o `collapseLeftPanel`

### Vitest errors
1. Verificar imports y tipos
2. Usar mocks para dependencias externas
3. Configurar jsdom correctamente para tests del frontend

### Bun test errors
1. Verificar que uses `import { ... } from 'bun:test'` en lugar de vitest
2. Usar `mock.module()` para mockear módulos completos
3. Asegurar que los mocks estén antes de cualquier import
