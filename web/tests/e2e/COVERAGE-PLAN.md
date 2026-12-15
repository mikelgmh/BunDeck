# BunDeck Playwright e2e coverage plan

Status quo (verified 2026-12-15 via `bunx playwright test --list` in `web/`):
**53 spec files, 152 tests, 1 chromium project.** This doc is the plan to cover
everything else. It does not add the backlog specs themselves — those are
separate future work.

## 1. How the suite works today

| Fact | Value (verified in `web/playwright.config.ts`) |
|---|---|
| Runner | Playwright (`@playwright/test`), chromium only, `Desktop Chrome` + 1600x900 viewport |
| Workers | `workers: 1`, `fullyParallel: false` — serial, like Cypress before it |
| Base URL | `http://localhost:4321` (Astro dev), `testIdAttribute: 'data-cy'` |
| Daemon | `http://localhost:3001`, shared by the whole run — **never auto-started**, no `webServer` block |
| Artifacts | `screenshot: 'only-on-failure'`, `video: 'off'`, output under `web/test-results/` |
| Setup | `tests/e2e/global-setup.ts` → `tests/e2e/global-teardown.ts` |
| Helpers | `tests/e2e/helpers.ts` (API seeding) + `tests/e2e/cleanup.ts` (residue sweep) |

Why serial: the daemon is shared. Parallel workers would race on
`current.profile_id/page_id` and on pages created mid-run. Keep `workers: 1`
until each spec can point at an isolated daemon (not planned).

Isolation model (do not break it):

1. `global-setup.ts` fails fast if the daemon is down, saves the user's
   `current.profile_id/page_id` to a tmp state file, sweeps residue from crashed
   runs (`sweepTestResidue`), creates the dedicated **"E2E Runner"** profile +
   `E2E Home` page, points the app at it, and enables `e2e.safe_mode`.
2. Each spec creates its own pages/buttons via the API helpers and deletes them
   in `afterEach`. Tests **never** touch user profiles.
3. `global-teardown.ts` sweeps residue again, disables `e2e.safe_mode`, and
   restores the user's view. The user can keep using the app while the suite runs.

`e2e.safe_mode` (see `daemon/src/e2e-safe.ts`): while the suite runs against the
shared dev daemon, actions with effects outside the app (minimize windows,
hotkeys, shell, volume, …) are logged no-ops. Specs assert the *logged intent*,
not the side effect.

## 2. Conventions (binding for new specs)

1. **Serial-safe**: no spec may assume it owns `current.page_id`, the clipboard,
   or any global setting outside its own `beforeEach`/`afterEach`. Create →
   assert → delete, always.
2. **`data-cy` mandatory on new UI**: every new interactive element ships with a
   `data-cy` selector (`testIdAttribute: 'data-cy'`). Never select by CSS
   structure, text content, or nth-child — both locales (`en`/`es`) run through
   the same selectors.
3. **Seed via API, assert via UI**: use `helpers.ts` (`seedButton`,
   `getRunnerProfile`, `setCurrentPage`, `gotoBoard`, …) for setup; assert what
   the user sees. Only drive creation through the UI when the creation flow
   itself is under test.
4. **Reuse, don't duplicate**: new helpers go in `helpers.ts`; new sweep patterns
   go in `cleanup.ts` so crashed runs don't pollute the next suite.
5. **Stub the outside world, not the app**: hardware (Stream Deck HID, audio
   mixer, window manager) and network (relay P2P, tunnel, update manifest) are
   stubbed at the transport/API boundary (`page.route`, local invite links,
   simulated relay as in `tunnel-kiosk.spec.ts`). The daemon + web build under
   test are always real. `e2e.safe_mode` covers the rest.
6. **Real vs mocked cheat sheet**:

   | Real | Stubbed / mocked |
   |---|---|
   | Daemon REST + WS on `:3001` | Stream Deck hardware (no HID in CI/dev) |
   | Astro web on `:4321` | Relay P2P/tunnel servers (simulated relay, local links) |
   | SQLite dev DB via API | System side effects (volume, hotkeys, shell → safe-mode no-ops) |
   | Time-sensitive UI with generous timeouts | Wall-clock time (inject via API, never `waitForTimeout` for state) |

7. **Viewport**: 1600x900. Below ~1360px the side library folds over the grid
   and covers keys — if a spec needs a narrow viewport (mobile/kiosk), collapse
   the drawer first (`collapseLeftPanel`) or assert against the kiosk layout.

## 3. Coverage matrix: spec ↔ feature

| Spec file | Feature covered |
|---|---|
| `libredeck.spec.ts` | Smoke: load, profile select, create button, add action, edit/use mode, multi-page, page rename, language switch, dialogs |
| `profiles.spec.ts` | Profile tabs: create dialog, `···` menu (rename/duplicate/delete), duplicate rewrites `pageId`, delete confirm |
| `profile-backup.spec.ts` | Per-profile export/import from tab menu, invalid-file warning |
| `platform-backup.spec.ts` | Versioned snapshots: create, diff, per-page restore |
| `platform-sdimport.spec.ts` | Stream Deck import veil: broken zip warns, non-profile file ignored |
| `deck-layouts.spec.ts` | Fixed grid: rows/cols resize + persistence, stale-position gap fill, no race on rapid clicks |
| `free-toggle.spec.ts` | Fixed ↔ Libre switching: confirm dialog accept/cancel, legacy out-of-grid keys, autosave icon |
| `free-mode-volume.spec.ts` | Libre gestures: move/resize persist, keyboard slider (safe mode), no PUT rewrite on remount |
| `dragdrop.spec.ts` | Classic drag reorder: optimistic UI, persisted after reload |
| `platform-keys.spec.ts` | Key history/clipboard: undo/redo, copy/paste, duplicate, dry-run maintenance |
| `platform-actions.spec.ts` | Action rows: per-row try + toasts, enable/disable persists, collapse |
| `probar-key.spec.ts` | "Probar" executes the key and shows its effect |
| `kiosk-press.spec.ts` | Kiosk touch: click/double/triple/hold behave like use mode |
| `preset-conditions.spec.ts` | Presets: mute/unmute pair, icon + second action with states |
| `live-looks.spec.ts` | Appearance reacts to live variable change (incl. manual numeric condition) |
| `audio-live-sync.spec.ts` | Audio live sync: multimedia mute button follows an external `multimediaMuted` change (simulated watcher publish via REST; real OS mute → watcher path is manual local-only) |
| `smarthome-live-sync.spec.ts` | Smart-home live sync: WLED strip button follows an external `wledOn` change (simulated watcher publish via REST; real physical-switch/vendor-app toggle → watcher poll/push path is manual local-only) |
| `brightness-live-sync.spec.ts` | Brightness live sync: display button follows an external `displayBrightness` change (simulated watcher publish via REST; real Fn-key press → watcher path is manual local-only) |
| `discord-live-sync.spec.ts` | Discord live sync: `discord.toggle-mute` button follows an external `discordMuted` change (simulated watcher publish via REST; real in-app mute → RPC push path is manual local-only, needs authorized Discord client) |
| `media-transport-sync.spec.ts` | Transport live sync: multimedia playpause button follows an external `multimediaPlaying` change (simulated watcher publish via REST; real keyboard media key / another app → SMTC/playerctl path is manual local-only) |
| `net-live-sync.spec.ts` | Net live sync: Bluetooth toggle button follows an external `netBluetoothOn` change (simulated watcher publish via REST; real OS/hardware-switch toggle → watcher path is manual local-only) |
| `obs-live-sync.spec.ts` | OBS live sync: stream button follows an external `obsStreaming` change (simulated watcher publish via REST; real OBS UI toggle → watcher path is manual local-only) |
| `rules-load.spec.ts` | `load` rule with toast persists + runs on page open |
| `press-logs.spec.ts` | Per-press logs: context menu → view logs, beacon row, pagination |
| `diagnostics.spec.ts` | Logs/diagnostics section placement + services |
| `platform-stats.spec.ts` | Per-key usage stats: empty state, summary, high-failure warning |
| `device-pages.spec.ts` | Page→device assignment: persists, Libre-incompatible guard, delete undo toast |
| `device-pages-instant.spec.ts` | Assignment + local invite link navigate instantly over WS (2 browsers) |
| `device-display.spec.ts` | Per-device display settings API + brightness UI |
| `device-sync.spec.ts` | Multi-screen sync: live change, kiosk boot page, hello authority, LAN revoke, distinct browsers |
| `multidevice.spec.ts` | Second window (tablet case): loads all, edits propagate without reload |
| `kiosk.spec.ts` | Kiosk mode enter (`?kiosk=1`/`?mode=kiosk`), exit confirm, Escape |
| `kiosk-bar.spec.ts` | Kiosk bar: floating pill, marquee/overflow invariants, collapse, resize, landscape |
| `tunnel-kiosk.spec.ts` | Tunnel modal in kiosk vs desktop (simulated relay), P2P-fail close |
| `remote.spec.ts` | Remote section: code generation, invalid-code error, device list + policy toggles |
| `relay-link-states.spec.ts` | Relay-state causes in QR dialog |
| `relay-remote-press.spec.ts` | Public relay remote press: icon update, 12-burst via `utility.delay` |
| `qr-approval-dialog.spec.ts` | Approval dialog compact size (BUG1) |
| `catalog.spec.ts` | Plugin catalog: list, search, category toggle, enable/disable |
| `webhooks.spec.ts` | Webhooks API lifecycle + nav-icon modal create/try |
| `elgato-shim.spec.ts` | Elgato shim: import → key → state → settings PUTs |
| `ux-library.spec.ts` | Action library: natural-language intent, auto-fold at 5+ rows |
| `ux-iconpicker.spec.ts` | Icon picker: suggestions, recents, bilingual search |
| `ux-onboarding.spec.ts` | Onboarding checklist completion survives reload |
| `ux-settings.spec.ts` | Unified settings modal: sections, plugin settings entry, search + Esc |
| `lan-invite.spec.ts` | LAN invite lifecycle: bind toggle persists across close/reopen + reload, invite link + expiry, link host is the ranked-first LAN IP, guest waits for approval → approve → join → reload → revoke, API-denied renders no-permission copy |
| `lan-invite-guest.spec.ts` | LAN invite guest via real LAN IP (local-only, skips in CI): QR/link guest waits for approval then gets control with no lan-denied, reload without code keeps session (regression for UI-shell consuming the single-use code) |
| `lan-invite-approval.spec.ts` | LAN invite host approval (local-only): QR/link attempt shows the host approval dialog (same as internet), deny shows lan-approval-denied and blocks control, approve grants the board (regression for direct entry without a modal) |
| `custom-color-picker.spec.ts` | Shared custom color picker: type a hex in the real drawer → key keeps it, star persists to `ui.colorFavorites`, another selector (base background, conditional-appearance bg) reads/applies the same list |
| `conditional-bg.spec.ts` | Conditional appearance: Fondo chip opens its picker with no base bg color + applies color; first swatch keeps the override open |
| `conditional-defaults-per-action.spec.ts` | Per-action conditional defaults with provenance: fresh multimedia add seeds only the playing pair (never muted); customized aspects survive an operation change to `next` with no dialog, and navigation offers no presets |
| `presskinds-swiper.spec.ts` | Press-kind strip Swiper pager: full-width strip + stable arrow slots, chunk paging, selection persists and stays visible, no-arrow locked state, keyboard arrows/Home/End with visible focus |

## 4. Gaps (no dedicated spec today)

Ordered by user impact. "Covered" means at least one spec asserts the path;
everything below has at most incidental coverage.

1. **Folder pages** — `is_folder` exists in types, zero specs navigate into/out
   of a folder or assert keys inside survive.
2. **Desktop press execution paths** — kiosk touch is covered; desktop
   single/double/hold ordering, failing-action error surfacing, and safe-mode
   no-op logging are not asserted end to end.
3. **Key editor round-trip** — label/colors/icon + multi-row add/remove
   persisting across reload (only toggle-adjacent paths are covered).
4. **Full backup file restore** — snapshots and per-profile import are covered;
   the full-file download → restore round-trip (and corrupt-file refusal) is not.
5. **Remote pairing accept flow** — only the invalid-code error path is covered;
   valid accept → device row → revoke is not.
6. **QR invite lifecycle** — LAN half covered by `lan-invite.spec.ts`
   (create → link/expiry → join → reload → revoke, denied-copy render);
   the relay/UI-code half (approve/deny/expired link across two contexts,
   `tunnelGoneMsg`) is still open — see backlog item 6.
7. **WS drop + reconnect** — no spec kills the socket; the offline hint
   (`diagWsHint`) and resync-without-reload are unasserted.
8. **Variables management UI** — reactions to API-set variables are covered;
   creating/setting/deleting variables from the UI is not.
9. **Plugin settings values** — opening the panel is covered; changing a value,
   persistence, and invalid-value rejection are not.
10. **Time-based conditions** — value-based conditions are covered; time-window
    visibility with a stubbed clock is not.
11. **Stream Deck hardware states** — conflict dialog (HID busy), rescan +
    reconnect copy exists in locales but has no spec (requires HID stub).
12. **Update flow UI** — version check states are unasserted (endpoints are
    legacy `501`; launcher owns updates — likely stub-only or wontfix).

Out of scope for this plan (owned by parallel workers): locale-name handling
and action-row drag specs — coordinate with those branches before adding
anything adjacent.

## 5. Backlog: next 10 specs (exact file names)

Propose in this order; one PR per spec, each following §2 and the template in
§7. Estimated size: 1–4 tests each, mirroring the smallest existing specs
(`rules-load`, `qr-approval-dialog`).

1. `web/tests/e2e/folders.spec.ts` — create folder page, enter via UI, add key
   inside, exit, reload: key still there; folder badge visible.
2. `web/tests/e2e/press-execution.spec.ts` — desktop: multi-action chain order,
   double-click vs two singles, failing action → daemon error toast, safe-mode
   run is logged no-op (assert via press logs).
3. `web/tests/e2e/button-editor.spec.ts` — edit label/colors/icon, add second
   action row, delete row, reload: everything persists; autosave keeps default
   icon for action-less keys.
4. `web/tests/e2e/import-restore.spec.ts` — download full backup, restore into
   runner profile, profiles/pages/buttons match; corrupt file → warning, zero
   changes.
5. `web/tests/e2e/remote-pairing.spec.ts` — accept with valid code (mocked
   pairing): device row appears with policy toggles; revoke removes it.
6. `web/tests/e2e/qr-pairing.spec.ts` — relay/UI-code half of the invite
   lifecycle (approve on second context, deny, expired link → `tunnelGoneMsg`).
   The LAN half is covered by `lan-invite.spec.ts` since 2026-12-13.
7. `web/tests/e2e/ws-reconnect.spec.ts` — abort WS via `page.route`: offline hint
   appears, edits queue visibly; restore route: grid resyncs without reload.
8. `web/tests/e2e/variables-ui.spec.ts` — create/set/delete variable from UI;
   bound key appearance reacts; values survive reload.
9. `web/tests/e2e/plugin-settings.spec.ts` — change a built-in plugin setting,
   reload: value persists; invalid value rejected without saving.
10. `web/tests/e2e/conditions-time.spec.ts` — time-window condition with stubbed
    clock: key visible inside window, hidden outside, reappears after.

## 6. CI treatment

Verified today (read `package.json`, `web/package.json`, `.github/workflows/`):

- `web/test:e2e` = `playwright test`. UI/debug variants that exist:
  `test:e2e:headed` (`--headed`), `test:e2e:ui` (`--ui`). There is **no**
  `test:e2e:open` or `test:component` script in `web/package.json` — do not
  reference them.
- Root `test:e2e` boots the stack via `start-server-and-test` then runs the
  web suite; root `test:e2e:open` chains to the web UI variant.
- `release.yml` currently runs **no e2e job** — unit tests only (`bun run test`:
  daemon + relay + web + host + cli). **Every e2e spec, including
  `lan-invite.spec.ts`, `lan-invite-guest.spec.ts` and
  `lan-invite-approval.spec.ts`, is local-only today**:
  run it with the dev stack up with LAN bind
  (`./dev.sh dev` or `BUNDECK_BIND_LAN=1`, then
  `cd web && bunx playwright test lan-invite-approval`). `lan-invite-guest`
  additionally skips (not fails) when the LAN frontend is unreachable, so CI
  stays green if it ever runs there. The CI safety net for this LAN-invite
  approval regression is the unit layer, which does run in CI:
  `daemon/src/test/lan-invites.test.ts` (pending → approved/denied
  transitions, direct access still denied, WS pending) and web
  `src/test/LanInvite.test.ts` (QR/link build/parse round-trip, pending vs
  denied error helpers). The older docs (`network-ips.test.ts`,
  `settings-lan-roundtrip.test.ts`, `lan-bind.test.ts`, web `LanBind.test.ts`)
  still cover bind + ranking. When e2e reaches CI: run headed-off on ubuntu, `bunx playwright` with the dev stack
  already up (config has no `webServer`), upload `web/test-results/` +
  `playwright-report/` as failure artifacts, keep the serial worker (do not
  shard until daemon isolation exists).

Failure triage: `screenshot: only-on-failure` lands in `web/test-results/`;
start with the screenshot + the `144 tests in 45 files` list output to find the
flaky spec; residue from a crashed run is swept by the next `global-setup`.

## 7. Add a new spec in 5 minutes

```ts
// web/tests/e2e/my-feature.spec.ts
import { test, expect } from '@playwright/test';
import {
  getRunnerProfile, getPages, gotoBoard, deletePage,
} from './helpers';

test.describe('My feature', () => {
  test('does the thing the user asked for', async ({ page, request }) => {
    const profile = await getRunnerProfile(request);
    const { id: pageId } = await (await request.post(
      'http://localhost:3001/api/v1/pages',
      { data: { profile_id: profile.id, name: 'E2E My Feature', data: {} } },
    )).json();
    try {
      await gotoBoard(page);
      // …act via [data-cy=…] selectors, assert what the user sees…
      await expect(page.locator('[data-cy=my-thing]')).toBeVisible();
    } finally {
      await deletePage(request, pageId); // never leak pages into the next spec
    }
  });
});
```

Then: `bunx playwright test my-feature --list` (parses), then run it against the
live dev stack (`:3001` + `:4321`), then open the PR. One spec per PR, named
exactly as in §5 so the matrix stays greppable.
