# BunDeck Marketplace (T2a)

Servidor dedicado del marketplace de BunDeck: catálogo de extensiones (plugins),
releases fijadas por SHA, install-info con compatibilidad y descarga por
redirect al repo del autor. Es el esqueleto de servicio de la fase T2a del
ítem 256: **sin UI pública** (eso es T3) y **sin cliente en el daemon** (eso es
T2b, que consumirá este contrato tal cual). Sin cuentas/OAuth todavía: la
tabla `users`/`sessions` existe en el esquema, vacía de uso.

## Arquitectura (10 líneas)

- Bun nativo en todo: `Bun.serve` (patrón fino de `site/server.ts`), `bun test`.
- Postgres con **Bun.SQL** (verificado en Bun 1.4.5: constructor y `unsafe()`
  disponibles; cero dependencias npm en este paquete).
- SQL directo tras una interfaz de repositorio (`src/repo.ts`): la única pieza
  que habla con la BD es `src/repo-pg.ts`; los tests usan `src/repo-fake.ts`.
- Migraciones numeradas en `migrations/`, aplicadas idempotentes al arrancar
  con tabla `schema_migrations` (patrón propio, sin framework).
- Sync en proceso: tags del repo (GitHub/GitLab) → `manifest.json` en el SHA
  del tag → release con SHA fijado en la primera vista.
- Descargas: nunca se sirven bytes; 302 al archivo del repo (codeload/GitLab)
  del commit fijado, contando máx. 1/hora/IP (hash sha256 en la BD).

## Contrato API (congelado para T2b)

Base: JSON; errores siempre `{error: {code, message}}` con status coherente.

- `GET /health` → `{ok:true, version, db:true}`; con la BD caída, `db:false` + 503.
  `GET /` devuelve lo mismo (única “UI” en T2a).
- `GET /api/v1/extensions?q=&category=&source=all|builtin|community&author=&sort=downloads|likes|updated|new&page=1&perPage=24`
  (perPage con tope 100) → `{items: ExtensionCard[], total, page, perPage}`.
  `ExtensionCard = {slug, title, summary, logo, author, category, tags[], builtin,
  version: latest|null, downloads, likes, updated_at, url}`.
  `url` es la futura ruta pública del propio servidor (`/extensions/:slug`),
  absoluta si `PUBLIC_BASE_URL` está configurado y relativa si no.
- `GET /api/v1/extensions/:slug` → card + `{description, homepage, repository,
  license, engine, os[], permissions[], images[], blocked:{reason}|null,
  notice:{level,text}|null, dependencies:[{slug}], releases:[Release]}`.
  No publicadas e inexistentes responden el **mismo 404** `not_found`
  (sin auth en T2a solo se ven `published`).
- `Release = {tag, version, sha, notes, publishedAt, source}` con
  `source = {type:'git', url:<repoUrl>, ref:<tag>, commit:<sha>}` o
  `{type:'zip', url:<endpoint publico de descarga>, sha256: string|null}`.
- `GET /api/v1/extensions/:slug/install-info?appVersion=X` →
  `{slug, builtin, blocked:{reason}|null, latest: Release|null,
  recommended: Release|null, compatible, warning:{level,text}|null,
  dependencies:[{slug, installed: null, url}], releases:[Release...]}`.
  `installed` es siempre `null` en T2a (el servidor no conoce el estado
  local: lo fusiona el cliente daemon en T2b). Builtins: `latest/recommended`
  null y `releases: []`.
  - Compatibilidad v1: `settings.api_breaks` = JSON `[{from, to, message}]`
    (rangos inclusivos sobre el core semver). Si `appVersion` cae en un rango:
    `compatible:false`, `warning:{level:'danger', text:<message del primer rango>}`
    y `recommended` = release más reciente con `version < from` del rango
    (si ninguno, `latest`). Sin `appVersion` (o no semver): `compatible:true`,
    `recommended = latest`, `warning: null`.
- `GET /api/v1/extensions/:slug/download/:tag` → **302** a
  `https://codeload.github.com/<owner>/<repo>/zip/<sha>` (GitHub) o
  `https://gitlab.com/<grupo>/<repo>/-/archive/<sha>/<repo>-<sha>.zip` (GitLab),
  usando el SHA fijado (o el tag si no hay SHA). Para releases `zip`, 302 a su
  `source_url` (sin `source_url` → 404). Cuenta máx. 1/hora/IP:
  throttle en memoria + agregado diario en `downloads_daily` con
  `ip_hash = sha256(ip)` (la IP en claro nunca llega a la BD).
  Bloqueada → 403 `blocked`; no existe/no publicada/tag inexistente → 404 `not_found`.
- `GET /api/v1/latest.json` → `{version, url}` con `version` de
  `LATEST_APP_VERSION` o, si no, del setting `latest_app_version` (null si
  ninguno) y `url = PUBLIC_BASE_URL + /download`. Mínimo para el futuro
  updater de la app; no es el sistema de updates.
- `POST /admin/sync` con `Authorization: Bearer <ADMIN_TOKEN>` → resumen
  `{checked, added, skipped, blocked, warnings[], errors[]}` (`warnings` es
  aditivo sobre el contrato base). Sin `ADMIN_TOKEN` configurado → 503.
  Token erróneo → 401. Intervalo automático si `SYNC_MINUTES>0` (defecto 0).

**Slugs**: el slug es el `id` de plugin tal cual (puede llevar puntos y dashes;
en el futuro `@scope/nombre`). En rutas viaja **URL-encoded** y el handler hace
`decodeURIComponent`; aceptación `^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$`.
El cliente (T2b) debe usar siempre `encodeURIComponent(slug)`.

## Variables de entorno

Ver `.env.example`: `DATABASE_URL` (obligatoria), `PORT` (3030),
`PUBLIC_BASE_URL`, `ADMIN_TOKEN`, `GITHUB_TOKEN`, `SYNC_MINUTES`,
`LATEST_APP_VERSION`, `BUNDECK_BASE_URL` (seed), `MARKETPLACE_TEST_DATABASE_URL`
(gated). Secretos solo por env; jamás en el repo.

## Desarrollo local

```bash
cd marketplace
docker compose up -d          # Postgres 16 en 127.0.0.1:54329 (credenciales DEV, no producción)
cp .env.example .env          # ajusta DATABASE_URL si hace falta
bun install                   # sin dependencias: solo crea el lockfile
bun run dev                   # watch; aplica migraciones y escucha en :3030
bun run seed                  # builtins desde el daemon en http://127.0.0.1:3001 (debe estar en marcha)
bun test                      # handlers/sync/seed sin red; el test PG real se salta sin MARKETPLACE_TEST_DATABASE_URL
```

Provision de producción (dominio, BD gestionada, despliegue, TLS) **pendiente**:
es decisión de infraestructura del owner, no se inventa aquí. Este paquete no
se despliega solo; el compose es únicamente para desarrollo local.

## Sync: reglas elegidas

- Objetivos: extensions `builtin=false` con status `pending|published` y sin
  `blocked_reason`. Builtins nunca se tocan (quedan sin releases).
- `repoId` del host (`github:<id>` / `gitlab:<id>`) se fija en el primer sync.
  Si cambia (repo borrado/recreado), se marca `blocked_reason='repository changed'`
  y no se añaden releases de ese repo. **El desbloqueo admin queda fuera de
  T2a**: basta poner `blocked_reason` a NULL por SQL hasta que exista UI admin.
- Release nueva = tag semver (`vX.Y.Z` o `X.Y.Z`) no visto: se lee
  `manifest.json` en el SHA del tag y se valida mínimo (`id == slug`,
  `version == tag sin v` si la declara). El SHA se guarda fijado: si el tag se
  mueve después, sync avisa (`warnings`) y **no** actualiza el SHA.
- Tag desaparecido del repo → su release se **borra físicamente** (patrón
  DashHub), pero solo si quedan tags semver vivos (una respuesta vacía por
  rate-limit no vacía el catálogo).
- Errores por extensión van al resumen; el ciclo nunca se cae por uno solo.

## Seed de builtins

`bun run seed` (`scripts/seed-builtins.ts`) consume `GET /api/v1/catalog` del
daemon (`BUNDECK_BASE_URL`, defecto `http://127.0.0.1:3001`) y hace upsert de
cada entrada como `builtin=true, status='published'` (slug=id, title=name,
summary/description=description, category la inferida del catálogo,
tags=keywords recortadas a 20, author_name=author, engine/os/permissions del
catálogo). Idempotente: re-ejecutar actualiza metadatos sin duplicar ni tocar
releases. Si el daemon no responde, el script falla con mensaje claro.
Sin ejemplos falsos por defecto: la primera extension community se da de alta
por SQL (insert en `extensions` con `repo_url` público) o, en T3, por la UI de
submit. Desviación menor documentada: el esquema añade las columnas
`homepage, license, engine, os, permissions` a `extensions` porque el contrato
de detalle las exige y el esquema base no las listaba.

## Tests

- `test/handlers.test.ts`: catálogo (filtros/sort/paginación con topes),
  detalle 404 indistinguible, install-info (breaks, sin appVersion, blocked,
  builtin), download (302 al ZIP del SHA fijado, throttle 1/hora/IP con reloj
  inyectado, 403/404), latest.json y auth de `/admin/sync`.
- `test/sync.test.ts`: fetch mockeado de GitHub (tags, manifiesto en SHA,
  repoId): inserción, tag movido, repo cambiado→blocked, manifiesto inválido,
  retirada de tags desaparecidos, builtins saltados.
- `test/seed-map.test.ts`: mapeo catálogo→filas con fixture.
- `test/pg-integration.test.ts`: **real contra Postgres solo si**
  `MARKETPLACE_TEST_DATABASE_URL` está puesta; si no, se salta limpio.

## Limitaciones y qué sigue

- Sin cuentas/OAuth (esquema preparado), sin UI pública (T3), sin cliente en
  el daemon (T2b consumirá este contrato y fusionará `installed` local),
  sin hosting provisionado, sin moderación (los estados existen; el alta de
  community es por SQL/admin sync), likes/descargas son contadores simples.
- `latest.json` es mínimo (versión+url); el updater de la app es otro sistema.
- El throttle de descargas es en memoria del proceso (con réplicas, el conteo
  horario sería por instancia; el agregado diario con hash se mantiene).
