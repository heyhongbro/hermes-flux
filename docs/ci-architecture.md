# Hermes Flux CI Architecture (Single Source of Truth)

> Sole authoritative reference for GitHub Actions workflows, trigger boundaries, overlap policy, required checks, and secret rotation.
> Enforced statically by `scripts/gates/verify-ci-workflow.mjs` (`npm run gates:ci`) and `scripts/gates/detect-ci-scope.mjs`.

---

## 1. Overall Rules (5 Core Invariants)

1. **Single-Pass Unit + Coverage**: `linux-gates-unit` executes `census-check.mjs unit --lcov-out=...` once and passes `--lcov-file=...` into `new-code-coverage.mjs` to avoid running the 390+ unit suite twice.
2. **Cross-Platform Shell Portability (`gates:ci`)**: Every workflow passes `verify-ci-workflow.mjs` — zero `bash`-only syntax on default runners, zero masked multi-command `run: |` blocks without `shell: bash` + `set -e`, zero `require.resolve('@hermes-flux/*')` before `npm run build`, explicit top-level `permissions:`, and per-job `timeout-minutes:`.
3. **Scoped PR Gating & Fail-Closed Defaults**: `detect-ci-scope.mjs` classifies PR diffs into `docs_only`, `e2e_browser`, `e2e_real_gateway`, `e2e_desktop`, `e2e_macos`, `e2e_android`, `e2e_ios`, and `ui_preview`. Non-PR events (`push`, `schedule`, `workflow_dispatch`) and diff failures fail closed to full execution.
4. **Safe Concurrency & Zero Pwn-Request**: Workflows triggered by `push` or `schedule` never hardcode `cancel-in-progress: true` unconditionally (`${{ github.event_name == 'pull_request' || github.ref != 'refs/heads/main' }}`, `${{ github.event_name == 'pull_request' }}`, or `false`), never include `'feat/**'` in `on.push.branches` alongside `pull_request`, and never combine `pull_request_target` with `actions/checkout` on PR head refs.
5. **Single Source of Truth**: All `.github/workflows/*.{yml,yaml}` files must be registered in this document (`ci/docs-inventory-sync`), and recurring CI/platform failures are tracked in [`LESSONS.md`](../LESSONS.md).

---

## 2. Workflow Inventory (All 8 Workflows)

| Workflow File | Purpose | Primary Triggers | Runners |
| --- | --- | --- | --- |
| `ci-gates-and-unit.yml` | Gate 0–4, single-pass unit + LCOV, Windows OS suite, Tier-0/1 capped PR mutation, `CI Gate Summary` | `push` (`main`, `dev/**`), `pull_request` (`main`, `dev/**`), `workflow_dispatch` | `ubuntu-latest`, `windows-latest` |
| `e2e-common.yml` | L3 Playwright Browser + Relay (`playwright-l3`), Real Upstream Hermes Gateway (`real-hermes-gateway-l3`) | `push` (`main`, `dev/**`), `pull_request` (`main`, `dev/**`), `workflow_dispatch` | `ubuntu-latest` |
| `e2e-os-shells.yml` | Electron Desktop (`ubuntu-latest`, `windows-latest`), Electron macOS (`macos-latest`), Android Emulator WebView CDP, iOS Simulator locale E2E | `push` (`main`, `dev/**`), `pull_request` (`main`, `dev/**`, incl. `labeled`: `e2e-macos`/`e2e-ios`), `workflow_dispatch` | `ubuntu-latest`, `windows-latest`, `macos-latest` |
| `pr-ui-preview.yml` | Scoped PR UI visual preview rendering, sticky comment posting (`ui_preview` from `scripts/preview/scene-map.mjs` or `ui-preview` label; publishes to `ui-previews` orphan branch for GitHub Pages when R2 is unset), and `UI Preview Summary` (`ui-preview-summary`) rollup check | `pull_request` (`main`, `dev/**`, incl. `labeled`), `workflow_dispatch` | `ubuntu-latest` |
| `nightly.yml` | Full Stryker mutation (`mutation-tier2-sweep`), Nightly macOS/iOS E2E, downstream integration E2E dispatch, and live public `broker.hermesflux.com` smoke (`live-cloud-smoke`) | `push` (`main`), `pull_request` (`main` + `e2e-cloud` label), `schedule` (`0 19 * * *`), `workflow_dispatch` | `ubuntu-latest`, `macos-latest` |
| `release-build.yml` | Tag version alignment check, signed Android/iOS/macOS/Windows/Linux artifacts, and atomic GitHub Release | `push` (tags `v*.*.*`), `workflow_dispatch` | `ubuntu-latest`, `windows-latest`, `macos-latest` |
| `external-pr-policy.yml` | Enforce Issues-Only policy on external fork PRs (`pull_request_target` without checkout; allows collaborators & same-repo branches) | `pull_request_target` (`opened`, `reopened`) | `ubuntu-latest` |
| `issue-command-router.yml` | Maintainer-only `/ready`, `/approve`, `/revise`, `/hold` state router for Issues and linked PRs (no checkout; freezes external issue body SHA-256 hash) | `issue_comment` (`created`) | `ubuntu-latest` |

---

## 3. Trigger & Scope Matrix

| Event / Scope | `ci-gates-and-unit.yml` | `e2e-common.yml` | `e2e-os-shells.yml` | `pr-ui-preview.yml` | `nightly.yml` |
| --- | --- | --- | --- | --- | --- |
| PR (`docs_only=true`) | `docs-gates` + `ci-gate-summary` | All jobs skipped | All jobs skipped | Skipped | Skipped |
| PR (non-docs, scoped) | `linux-gates-unit` + `windows-os-unit` + `pr-mutation` (Tier-0/1, cap 60, 12m) + `ci-gate-summary` | `playwright-l3`; `real-hermes-gateway-l3` if `e2e_real_gateway` | `electron-desktop` (`e2e_desktop`), `electron-macos` (`e2e_macos` or label), `android-emulator` (`e2e_android`), `ios-simulator` (`e2e_ios` or label) | Runs if `ui_preview` or `ui-preview` label | `dispatch-real-cloud` ONLY on `e2e-cloud` label |
| `push` (`main`, `dev/**`) | `linux-gates-unit` + `windows-os-unit` + `ci-gate-summary` | `playwright-l3` + `real-hermes-gateway-l3` | All 4 OS shell jobs | — | `dispatch-real-cloud` + `live-cloud-smoke` (`main` push only) |
| `schedule` (`0 19 * * *`) | — | — | — | — | `mutation-tier2-sweep` + macOS/iOS E2E + `dispatch-real-cloud` + `live-cloud-smoke` |

---

## 4. Documented Overlaps (Intentional)

1. **Per-host Relay E2EE Smoke (`e2e-common.yml` `09-relay-e2e-clients` vs `e2e-os-shells.yml` Electron/Android vs downstream full-stack E2E)**: Each host tests a distinct transport bridge (9120 Browser HTTP proxy vs Electron IPC/preload vs Android Capacitor WebView CDP vs full-stack POP+Gateway stack).
2. **`e2e-os-shells.yml` Linux Electron vs downstream full-stack Electron E2E**: Both invoke `run-electron-relay-e2e.mjs` under `xvfb`, but PRs run `e2e-os-shells.yml` directly (fast ephemeral feedback, including fork/`dev/**`), while `nightly.yml` (`push: main` / Nightly / `e2e-cloud` label) exercises the live full-stack environment.
3. **`ci-gates-and-unit.yml` (`pr-mutation`) vs `nightly.yml` (`mutation-full-shards`)**: PRs run capped Tier-0/1 incremental diff mutation (`--tiers=tier0,tier1 --max-mutants=60 --max-wall-ms=720000`) for fast feedback, whereas Nightly runs uncapped full-domain Stryker across all 45 registered domains (including Tier 2 and any PR-deferred hunks).
4. **`e2e-common.yml` (`playwright-l3` mobile viewport) vs `pr-ui-preview.yml`**: `playwright-l3` asserts functional invariants and geometry in headless Chromium, whereas `pr-ui-preview.yml` renders and uploads bilingual visual screenshots/videos for human PR review.

---

## 5. Secrets Inventory & Rotation Table

| Secret / Variable | Used In | Scope & Purpose | Rotation Cadence & Owner |
| --- | --- | --- | --- |
| `GITHUB_TOKEN` | `release-build.yml`, `external-pr-policy.yml`, `pr-ui-preview.yml`, `issue-command-router.yml` | Ephemeral Actions token for GitHub Release upload, PR policy comment/close, `ui-previews` orphan branch publishing, and maintainer slash-command state routing | Auto-rotated per job by GitHub |
| `FLUX_CLOUD_DISPATCH_TOKEN`, `E2E_DISPATCH_URL` | `nightly.yml` | Fine-grained PAT (`actions:write` / `contents:write`) + private dispatch endpoint URL for triggering downstream integration E2E (`push: main`, Nightly, `e2e-cloud` label, manual) | 90 days · Repo Owner |
| `LIVE_CLOUD_EMAIL`, `LIVE_CLOUD_PASSWORD` | `nightly.yml` | Dedicated isolated test account credentials for `live-cloud-smoke` (`push: main`, Nightly, manual) | 180 days · Repo Owner |
| `CLOUDFLARE_R2_*` *(optional)* | `pr-ui-preview.yml` | Optional R2 preview-only credentials (`ENDPOINT`, `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `PUBLIC_BASE_URL`) isolated from `www.hermesflux.com` with 14d TTL; falls back automatically to the `ui-previews` orphan branch (GitHub Pages) when unset | 180 days · Repo Owner |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | `release-build.yml` | Android APK release keystore & credentials | Annual / on compromise · Release Maintainer |
| `CSC_LINK`, `CSC_KEY_PASSWORD`, `CSC_NAME`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | `release-build.yml` | macOS Developer ID code signing & Apple notarization | Annual cert / 180d API key · Release Maintainer |
| `AZURE_SIGNING_*`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `WIN_CSC_*` | `release-build.yml` | Windows Azure Trusted Signing / Authenticode PFX signing | 180d client secret / annual cert · Release Maintainer |

---

## 6. Required Branch Protection Checks

Configure branch protection on `main` (and `dev/**`) to require:

- **`CI Gate Summary`** (`ci-gates-and-unit.yml`) — single rollup gate covering `scope`, `docs-gates`, `linux-gates-unit` (including PR `verify-ui-preview-coverage.mjs --ci`), `windows-os-unit`, and `pr-mutation` (properly handles `docs_only` and `push` skips).
- **`L3 Headless Browser E2E (Desktop + Mobile + Relay)`** (`e2e-common.yml`) — required whenever `e2e_browser == 'true'` (GitHub treats skipped required checks as neutral/passing when path-gated via `scope`).
- **`UI Preview Summary`** (`pr-ui-preview.yml`, job `ui-preview-summary`) — single rollup check for scoped PR UI visual previews (passes when `detect == skipped` or `should_run == false`, fails whenever `should_run == true` and `record != success`; prevents `labeled` trigger bypass).
