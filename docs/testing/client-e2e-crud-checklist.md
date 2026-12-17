# Flux Client E2E CRUD Functional Checklist & Audit (`01`–`15`)

> Scope: Headless Chromium L3 E2E coverage across `packages/desktop` + `packages/ui` + `packages/core` (`e2e/l3/01`–`15`), verified against `ephemeral-gateway-harness.mjs` + `ephemeral-gateway-crud-state.mjs` and the built desktop & mobile renderer bundles.

---

## 1. Path Exhaustive Checklist (Desktop & Mobile)

| Surface / Route / Shell | Viewport / Entry | Spec Coverage |
| :--- | :--- | :--- |
| Desktop Onboarding & Multi-Gateway Connection (`Direct`, `Account`, `Device`) | Desktop `1440×900` (`/?reset=1`) | `01`, `02`, `03`, `09`, `10` |
| Mobile Onboarding & Direct Gateway Connection | Mobile `390×844` (`/?shell=mobile&reset=1`) | `06`, `15A`, `15B` |
| Settings -> General (`general`) | Settings Dialog | `11A` |
| Settings -> Appearance & Fonts (`appearance`) | Settings Dialog | `11A` |
| Settings -> Projects (`projects`) | Settings Dialog & Mobile Subpage | `06`, `11B`, `15A` |
| Settings -> Bots / Profiles (`bots`) | Settings Dialog & Mobile Bot Hub | `05`, `11B`, `15B` |
| Settings -> Model Providers & OAuth (`providers`) | Settings Dialog & Mobile Subpage | `12A`, `12B`, `15A` |
| Settings -> Skills (`skills`) | Settings Dialog | `05`, `11B` |
| Settings -> MCP Servers (`mcp`) | Settings Dialog | `05`, `11B` |
| Settings -> Gateway & Relay Health (`gateway`) | Settings Dialog & Mobile Subpage | `06`, `09`, `10`, `11A`, `15A` |
| Settings -> Learning Constellation (`learning`) | Settings Dialog | `05`, `11B` |
| Settings -> About (`about`) | Settings Dialog & Mobile Subpage | `06`, `11A` |
| Scheduled Tasks & Blueprints (`AutomationDashboard` / `MobileAutomationScreen`) | Rail Icon / Inspector / Mobile Hub | `05`, `10`, `13A`, `13B`, `15B` |
| Workspace Left Rail (`Search`, `Folders`, `Bots`, `Sessions`, `Done`, `Groups`) | Desktop Left Rail & Mobile Chats | `04`, `10`, `14A`, `15B` |
| Chat Composer (`Approval`, `Model`, `/`, `@mention` -> `prompt.btw`, `Streaming`, `Copy`, `Fork`) | Middle Pod | `04`, `07`, `14A` |
| Interactive Prompt Cards (`Approval`, `Clarify`, `Credential`, `Connection`, `Background Top Pill`) | Middle Pod | `14B` |
| Right Inspector (`Files & Preview`, `Artifacts`, `Automation`) | Inspector Pod | `05`, `08`, `13A`, `13B` |

---

## 2. Button-by-Button CRUD Matrix (`11`–`15`)

| Spec | Flow / Module | Interactive Buttons & Controls Covered | Verified Outcomes |
| :--- | :--- | :--- | :--- |
| **`11A`** | Desktop Settings (`General`, `Appearance`, `Gateway`, `About`) | Settings sidebar search input (`settings-search-input`), sidebar tabs, General switches/dropdowns/language `zh-CN`<->`en`, Appearance 5 themes + 3 activity indicators (`role="radio"` `aria-checked`) + width/size controls, Gateway edit/reconnect/status, About version & external links | Search jumps directly to matching panels; theme/locale/general preferences update and roundtrip cleanly without runtime errors |
| **`11B`** | Desktop Settings (`Projects`, `Bots`, `Skills`, `MCP`, `Constellation`) | Project create (`+`), Show in Rail switch, Rename, Delete confirm; Bot Basic info edit + unsaved-change dirty guard (`Confirm`/`Discard`), SOUL editor, Toolsets toggle & Save; Skills Inspect + Install; MCP Test + Add + Remove; Learning Constellation node Inspect + Edit + Delete | All 5 subpanels execute stateful RPC/REST mutations and persist across re-renders |
| **`12A`** | Desktop Model Providers: Built-in Subscription Login (OAuth) | `provider-add-btn`, built-in provider `externalCli` copy command, OAuth `start` failure -> **Retry** & **Dismiss** (`provider-login-dismiss`, non-blocking), `device_code` user code + verification URL + copy + **Cancel**, poll `pending -> approved`, `provider-row-models-<id>`, `provider-row-logout-<id>` -> cancel & confirm (`#btn-confirm-modal-ok`) | OAuth error no longer locks SegmentedControl/Close; approved login renders provider & models; logout removes provider after confirmation |
| **`12B`** | Desktop Model Providers: Custom Endpoint & Binding | `provider-tab-custom`, `provider-probe-btn` (unreachable, `401`, `200 OK`), API key show/hide toggle, Bot Avatar FanOut toggle, `makeDefault`, auto `/api/env/reveal`, missing-key `InlineStrip` prompt + submit, Edit + ClearKey, `SwitchDefaultProviderDialog` expensive-model confirmation, Delete enabled only after switch default | Unreachable/401 probe errors surface inline; expensive-model guard requires explicit confirmation; protected active-default deletion unlocks after switching away |
| **`13A`** | Desktop Scheduled Tasks (Cron) Full CRUD | Rail/Inspector toggle, Refresh (`cron-refresh-btn`), Fullscreen/Docked toggle, KPI strip, Search, Profile filter, Status filters (`all`/`active`/`paused`/`error`), Create dialog validation & presets, Card Pause/Resume switch, Detail panel, async `Run Now` + `cron-detail-cancel-run-btn` (`cron.cancel`), Copy `/cron`, Edit active & paused jobs, script-only edit guard, Delete confirm | Every button and async run transition updates job state; script-only jobs block prompt edits cleanly; monotonic job IDs stay consistent |
| **`13B`** | Desktop Scheduled Blueprints | Blueprints tab (`automation-tab-blueprints`), search input, category filters, launch modal (`bp-launch-btn-*`), required slot validation, prompt preview, **Send to Chat** (`bp-launch-prefill-btn` -> populates composer & closes dashboard), reopen dashboard -> **Create Scheduled Job** | Blueprint prefill populates input without RPC error; reopening Blueprints creates live cron job |
| **`14A`** | Desktop Workspace Rail & Composer | Rail search filter/clear, New Folder modal create, Session context menu Rename (`window.prompt`), Mark Done -> Done drawer -> Restore -> Delete (`#btn-confirm-modal-ok`), `NewChatDialog` Group Create -> `groups.send` -> Rename -> Disband, Composer Approval mode & Model picker, `/` -> `complete.slash`, `/btw` -> `slash.exec`, normal prompt stream -> Copy & Fork (`session.branch`), Bot station `@reviewer` -> `prompt.btw` | Full session/group lifecycle and message/bot side-agent routes hit expected RPCs |
| **`14B`** | Desktop Interactive Prompt Cards | Server-initiated `approval`, `clarify`, `credential` (`__FLUX_SECRET__`), `connection` requests + running turn `BackgroundPromptTopPill` | Cards render, accept user decisions/inputs, send `approval.respond`/`clarify.respond`/`connection.respond`, and clear cleanly |
| **`15A`** | Mobile (`390×844`) Providers & Multi-GW Projects | Add second gateway (`MobB`), Mobile `Model Providers` OAuth `device_code` poll -> approved -> Logout (`#btn-confirm-modal-ok` on mobile!), Custom Endpoint probe/add/edit/delete, `Projects` subpage under Multi-Gateway Create/Rename/Delete + `assertNoHorizontalOverflow` | Mobile `ConfirmModal` mounts & binds cleanly (`renderCoordinator.ts` + `index.ts`); `isSelectedSettingsGatewayConnected` keeps project actions enabled per selected gateway; 0 horizontal overflow |
| **`15B`** | Mobile (`390×844`) Automation CRUD & Bot Hub | Hub menu -> Automation (`mobile-automation-screen`), Filter Sheet -> `active` -> inline reset, Create (`Mobile Pulse`), Card -> Detail -> Edit -> Save closes overlay cleanly (**no blank overlay**), Run Now & Delete, Blueprints -> Launch Morning Brief -> Back -> Hub menu -> Bots (`mobile-bot-hub`) -> Back -> New Chat Sheet | Edit save closes `mobile-automation-overlay` cleanly via `onSuccess` without reopening stale detail; zero runtime errors or horizontal overflow |

---

## 3. Explicit Exclusion List (Out of Headless Browser L3 Scope)

1. **Electron Main Process & Native OS APIs**: Window frame minimize/maximize/close IPC, deep-link protocol registration (`flux://`), auto-updater, OS keychain native credential vault, native file dialog chooser.
2. **Mobile Native Shells (Android APK / iOS IPA / Capacitor)**: APK installer/updater prompts, biometric/OS keystore, push notification native tokens, native StatusBar plugin APIs (covered only up to `capacitor-bridge.js` build & viewport geometry).
3. **Cloud Relay Control Plane & Production OAuth Vendors**: Live third-party OAuth browser redirects (GitHub/OpenAI/Anthropic external servers) and remote multi-region relay POP tunneling (simulated locally via `ephemeral-gateway-harness.mjs` and `ephemeral-gateway-crud-state.mjs`).

---

## 4. Eight-Point `e2e-test-design` Audit

1. **Real User Entrypoints**: Every spec boots from live DOM clicks (`rail-new-chat-btn`, `provider-add-btn`, `mobile-hub-menu-trigger`, context menus) without calling internal `__flux*` hooks for mutations.
2. **Async Polling Without Fixed Sleeps**: Uses `expect.poll(...)`, `expect(locator).toBeVisible()`, and `toHaveCount(0)` across all gateway/OAuth/cron transitions; zero `page.waitForTimeout` calls.
3. **Error Guarding**: Every test installs `attachPageErrorGuard(page)` and asserts `guard.assertClean()` in `try`, allowing expected negative-path status codes (`allowExpectedHttpErrors`) only inside scoped test blocks.
4. **Isolated Ephemeral State**: Each test provisions fresh ephemeral gateway(s) on random localhost ports (`getFreePort()`) with isolated `reset=1` localStorage and closes `gw` + `live` in `finally`.
5. **Closed-Loop Mutation Verification**: Create/Edit/Delete steps assert both UI DOM convergence (list rows, badges, detail view) and backend/harness state or RPC call receipts.
6. **Negative & Guard Paths**: Tests explicitly cover OAuth failure retry/dismiss, unreachable/401 endpoint probe, missing API key inline strip, expensive-model switch confirmation, protected active-provider deletion lock, and script-only cron edit blocking.
7. **Multi-Gateway Scoping**: Specs `10` and `15A` verify project/provider operations under two live gateways (`MOB-A` + `MOB-B`) without cross-gateway state leakage.
8. **Viewport & Responsive Geometry Integrity**: Mobile specs (`15A`, `15B`) execute in `390×844` mobile project with `?shell=mobile` and run `assertNoHorizontalOverflow(page)` across Settings, Providers, Projects, Automation, Bot Hub, and New Chat Sheet.

---

## 5. Red-to-Green Bug Fix Log

| Bug Area | Symptom Discovered During E2E/Code Audit | Root Cause | Fix & Verified Regression Tests |
| :--- | :--- | :--- | :--- |
| **Built-in Subscription Login (OAuth)** | OAuth login error locked dialog tabs/Close button; failed start could not retry/dismiss cleanly; empty code input broke PKCE completion | `providerDialogLogic.ts`, `LoginPanel.tsx`, `AddProviderDialog.tsx`, `SegmentedControl.tsx` kept submitting/disabled lock across error states and lacked dismiss/retry decoupling | `providers-oauth-login.test.mjs`, L3 `12A`, `15A` |
| **Scheduled Tasks (`CronJobDetailPanel` & `automationService.ts`)** | Running cron job missed Cancel button visibility; poll error/timeout left stale state or missed multi-bot jobs once `profiles.list` grew past `['default']` | `CronJobDetailPanel.tsx` cancel gating; `automationService.ts` snapshot fingerprint & missing `lastLoadedProfilesKey` (`${targetGw}::${targetProfiles.join(',')}`) cache invalidation on `ensureLoaded()` | `automation-poll-recovery.test.mjs` (`3/3`), L3 `13A`, `13B` |
| **Mobile Automation Edit Blank Overlay** | Saving an edit in Mobile Automation displayed `"Updated scheduled job"`, yet stayed stuck on an empty `"Schedule Details"` overlay | `CronJobCreateForm.submitValidatedDraft` (`CronJobCreateDialog.tsx:100`) unconditionally called `onCancel()` after `onSubmit`, overwriting `onChangeOverlay(null)` with `{ kind: 'detail', jobKey: oldJobKey }` whose ID changed on `updateJob` | Added `onSuccess?: () => void` on `CronJobCreateForm` and wired `onSuccess={() => onChangeOverlay(null)}` in `MobileAutomationScreen.tsx`; verified by `automation-ui-mutation.test.mjs` + L3 `15B` |
| **Mobile Settings Multi-Gateway Projects** | Mobile Projects subpage locked or mis-scoped operations when switching between multiple configured gateways | `MobileSettingsPage.tsx` read global connection instead of per-selected settings gateway (`isSelectedSettingsGatewayConnected`) | `MobileSettingsPage.tsx` fix verified by L3 `06`, `15A` |
| **Mobile `ConfirmModal` Unmounted & Unbound** | Clicking **Logout** or **Delete** on a model provider in Mobile Settings never showed/submitted the confirm dialog | `renderCoordinator.ts` (`activeMobile` branch) skipped `deps.modalInteractionController.updateModals(root)`, and `index.ts` `bindEvents()` returned early on mobile before `modalInteractionController.bindDomEvents()` | Added `updateModals(root)` in `activeMobile` render + moved `modalInteractionController.bindDomEvents()` above mobile early return in `index.ts`; verified by `mobile-confirm-modal-render.test.mjs` + L3 `15A` |

---

## 6. CI Workflow Enforcement & Zero-Mock Real-Gateway / Electron Shell Gates

| Layer | File / Workflow | Enforcement Rule | Verified Locally |
| :--- | :--- | :--- | :--- |
| **Mandatory Real-Gateway PR Gate** | `scripts/gates/detect-ci-scope.mjs`, `.github/workflows/e2e-common.yml` | Added `feat/relay` to `push`/`pull_request` branches; every non-docs PR forces `e2e_real_gateway = true` (`real-hermes-gateway-l3` runs Docker `nousresearch/hermes-agent:stable` with `npm run build:mobile:assets` + `FLUX_L3_MIN_PASSED=3` + `FLUX_L3_MAX_SKIPPED=0`) | `detect-ci-scope.test.mjs`, `pre-commit-plan.test.mjs`, `npm run gates:ci` |
| **Zero-Mock Real-Gateway Interactive CRUD** | `e2e/l3/05b-real-hermes-gateway-crud.spec.mjs`, `e2e/l3/playwright.config.mjs` | Runs inside `real-gateway` project strictly against `E2E_REAL_GATEWAY_URL` (no gateway mocks; fails loudly if unset): Desktop Providers/Cron/Projects/Sessions CRUD + `page.reload()` persistence; Mobile ConfirmModal Provider Delete + Automation Edit overlay clean close | `node e2e/l3/run-l3.mjs --project=real-gateway --list` (3 tests across `05` + `05b`), `node --check` |
| **Playwright L3 Anti-Skip Guard** | `e2e/l3/run-l3.mjs`, `e2e/l3/run-l3-guard.mjs` | `playwright-l3` enforces `FLUX_L3_MIN_PASSED=25` and `FLUX_L3_MAX_SKIPPED=5` via temp JSON summary parsing in `finally` | `scripts/__tests__/l3-run-guard.test.mjs`, `FLUX_L3_MIN_PASSED=25 FLUX_L3_MAX_SKIPPED=5 npm run test:e2e:l3` |
| **Real Electron Shell CRUD Smoke** | `scripts/e2e/run-electron-crud-e2e.mjs`, `.github/workflows/e2e-os-shells.yml` | Added `feat/relay` branch trigger and `run-electron-crud-e2e.mjs` across Ubuntu (`xvfb-run`), Windows, and macOS Electron jobs (`test:e2e:crud:electron`) | `node scripts/e2e/run-electron-crud-e2e.mjs` (`win32` passed) |
