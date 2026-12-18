# AGENTS.md — Hermes Flux Engineering Rules & Fast Workflow

## 1. Core Rules

- **One-way monorepo layering**: `packages/core` (platform-agnostic) -> `packages/ui` (React components, design tokens, i18n) -> `packages/desktop` & `packages/mobile` (thin shells). Never add DOM/Electron imports in `core` or desktop imports in `ui`.
- **Strict typing & explicit errors**: Forbid `as any` and `: any`. Never swallow errors in an empty `catch {}` — degraded catches require `// gate-degrade: <reason>`.
- **Real test coverage**: Every behavior change in `packages/*/src/` must add or update unit tests (no fake assertions, no real `setTimeout` sleeps in unit tests, `<= 1500` lines/file, `npm run coverage:new` at >=90%).
- **Red-to-Green Proof**: Every bug fix or behavior change must reproduce the failure first (failing unit/L3 test before the fix, passing after) and document the before/after proof in `.github/PULL_REQUEST_TEMPLATE.md`.
- **Zero secrets or PII**: Never commit `.env`, API keys, signing credentials, private local paths, or personal emails/names.
- **Single source of truth**: `package-lock.json` is the sole lockfile. Never weaken gate rules or expand `scripts/gates/.baseline.json`. Always regenerate `docs/invariants.md` (`npm run invariants:render`) and `docs/gateway/*.md` (`npm run contract:doc`).
- **E2E layering (L2 vs L3 vs L4)**:
  - **Stay in L2 (unit/component)** whenever a bug can be proven without real rendering or real peer processes (even for P0 algorithms, reducers, or form validation edge cases).
  - **Enter L3 (ephemeral real E2E, PR/CI gate, cap 20–40 cases)** only when the test requires real UI/Electron/process wiring (ephemeral real `hermes-gateway` + deterministic mock LLM + local Cloud/POP/Relay) **and** covers either a P0 user journey or a cross-boundary regression bug; each repo closes its own L2+L3 loop internally.
  - **Enter L4 (live staging smoke, local & nightly/release, cap 5–8 cases)** only for properties impossible to verify in L3: real public TLS/domains, real cross-region POP routing, real installer downloads, and live-model minimal connectivity. Never duplicate L3 functional regressions in L4.
  - **E2E hygiene**: Target stable `data-testid` / ARIA roles only, forbid fixed `sleep` waits, and capture trace + screenshots on failure.
- **UI Design System Contract ([docs/design-system/README.md](docs/design-system/README.md))** — **MUST read `docs/design-system/README.md` before designing or modifying any UI**:
  - **Canonical imports only**: Use `primitives/Switch` (never `role="switch"` or CSS `.m-toggle-switch`), `primitives/Select` (never `<select>`), `primitives/Input` (never raw text/search `<input>`), `primitives/Button`, `primitives/Tabs`, `patterns/GatewaySwitcher`, `patterns/BotSelector`, `patterns/ModelSelector`, `patterns/FilterTabs`, `patterns/CollectionFilterBar`, `patterns/BatchActionBar`, `patterns/EmptyState`, `patterns/RightInspectorShell`.
  - **UI Component Reuse (No Reinvention)**: Whenever reusable UI components already exist in `packages/ui/src/components-react/primitives/` or `patterns/`, screens must reuse them via `variant`/`density`/`placement` rather than hand-coding per-page duplicates. If similar interaction structures (filtering, multi-select, batch actions, etc.) repeat across screens, extract or extend a shared pattern first and converge all consumers onto it.
  - **Internal primitive imports**: Inside `packages/ui/src/components-react/`, always import from `../primitives/<Name>.js` (never `../primitives/index.js`).
  - **No overrides / no cross-feature `settings/` imports**: Never override primitive colors via CSS or `className`/`style`, never add arbitrary Tailwind values or fractional spacing, and never import `settings/` internals from `automation/`, `conversation/`, `status/`, `inspector/`, or `learning/`.
  - **Platform density**: Desktop docked inspectors lock to max 2 header bars (`40px` + `36px`) and `bg-card` L1 surfaces; Mobile controls pass `density="mobile"` (`>= 44px` hit targets, `var(--m-bottom-inset)` sheets).

## 2. Mandatory 7-Stage Development Workflow

> Canonical specification: [`docs/development-workflow.md`](docs/development-workflow.md). Every new feature, enhancement, or cross-boundary bug fix MUST follow all 7 stages in order without skipping:

1. **Impact & Feature Enumeration**: After solution design, do NOT rush to code. Enumerate all added and affected features and transitively expand every linked/downstream surface (Desktop, Mobile, Bot/Session/Group modes, multi-gateway/Relay).
2. **Exhaustive Feature Tree Update (`docs/feature-trees/`)**: Record all enumerated features into the Feature Tree, iterating downward level by level (screen -> trigger/button/shortcut -> sub-screen/popover/sheet -> options/states/edge cases) until every leaf node is exhausted.
3. **Test Case Design + Dual Sub-Agent Review**: Design test cases first, then dispatch **2 independent read-only sub-agents** to review: (a) feature-tree completeness & 100% coverage with zero omissions, and (b) falsifiability & anti-false-green checks (no fake assertions, no silent skips, no mock bypasses).
4. **Red-First Test Implementation (Real Middleware) + CI Action Solidification**: Implement tests using **real Gateway & real dependent middleware** (real Docker `nousresearch/hermes-agent`, real Control Plane / POP / Sidecar whenever involved). Capture Red failure proof first, and wire into `.github/workflows/` with strict anti-skip guards (`FLUX_L3_MIN_PASSED`, `FLUX_L3_MAX_SKIPPED`).
5. **Implementation (Red -> Green)**: Implement the feature or fix only after Stages 1–4 are complete.
6. **Dual Sub-Agent Code & Spec Review**: Dispatch **2 independent read-only sub-agents** to review: (a) code quality, layering, gates, and regressions, and (b) strict alignment with requirements & Feature Tree (zero omissions, zero redundant content, zero wrong logic).
7. **Real E2E & All GitHub Actions Green**: Pass real E2E tests and confirm **every GitHub Action** succeeds. If any Action fails, analyze root cause and iterate until all Actions pass — only then is the task complete.

### Local Tiered Verification Commands

| Tier | Scope | Local Commands |
| --- | --- | --- |
| **S** | Docs, templates, license | `npm run gates:changed` (+ `npm run gates:invariants` or `npm run contract:doc:check` if touched) |
| **M** | Single-package feature or fix | `npm run gates:changed`, `npm run typecheck`, `npm run build:<pkg>`, targeted `node --test <files>`, and `npm run coverage:new` |
| **L** | Cross-package, FSM, or RPC contract | Tier M + `npm run verify:formal` and `npm run contract:verify` |

- **Pre-commit & CI split**: `.githooks/pre-commit.mjs` runs tiered local checks (`docs` / `tests` / `scoped`; set `PRECOMMIT_FULL=1` only when full local pre-commit is explicitly required). Full `ubuntu-latest` + `windows-latest` matrices, perf budgets, real Docker Hermes Gateway E2E, and `Gate 5` Stryker mutation testing run on PR CI — do not run Stryker locally on Windows unless reproducing a failing CI domain (`npm run mutation:stryker -- --domain=<name>`).

## 3. Mandatory Dual Sub-Agent Review Policy

- **Pre-Implementation Test Review (2 sub-agents, required)**: Before implementing tests/code, dispatch 2 independent read-only sub-agents: Reviewer 1 audits Feature Tree exhaustiveness and 100% test coverage; Reviewer 2 audits anti-false-green falsifiability and real-middleware coverage.
- **Post-Implementation Code & Alignment Review (2 sub-agents, required)**: After implementation passes tests, dispatch 2 independent read-only sub-agents: Reviewer 1 audits code quality, layering, types, and gate hygiene; Reviewer 2 audits exact requirement & Feature Tree alignment (no omissions, no redundant behavior, no logic errors).
- Reviewers operate read-only on specs/`git diff` and must not mutate workspace state.

## 4. Release & Version Alignment Rules

- **Tag after all target PRs land**: Never cut a `vX.Y.Z` release tag until all intended PRs are merged into `main`. If any fix lands after a tag is pushed, bump to `vX.Y.(Z+1)` and cut a new tag — never reuse or move an existing release tag, and never assume post-tag `main` commits are included in the earlier release.
- **Keep all versioned manifests aligned**: Every release bump must update `package.json`, `package-lock.json`, `packages/{core,ui,desktop,mobile}/package.json`, and `packages/mobile/ios/App/App.xcodeproj/project.pbxproj` (`MARKETING_VERSION` and `CURRENT_PROJECT_VERSION`) together.
- **No silent `'0.1.0'` fallbacks in native builds**: `packages/mobile/android/app/build.gradle` resolves `rootProject.file('../../../package.json')` relative to `packages/mobile/android` (Gradle `rootProject`) and must throw `GradleException` if missing rather than falling back to `'0.1.0'`.
- **Mandatory pre-tag check**: Always run `node scripts/release/release-manifests.mjs --verify-version-only --tag=vX.Y.Z` before creating or pushing a release tag.

## 5. References

- [Standardized 7-Stage Development Workflow](docs/development-workflow.md)
- [Client Feature Trees Index](docs/feature-trees/README.md)
- [Quality Gates Reference](docs/quality-gates.md)
- [CI Architecture (Single Source of Truth)](docs/ci-architecture.md)
- [Testing Strategy & Gate Architecture](docs/testing-strategy.md)
- [Formal Invariants Map](docs/invariants.md)
- [Gateway RPC Contract Index](docs/gateway/README.md)
- [Cross-Platform Release Signing Guide](docs/testing/cross-platform-release-signing.md)
- [Engineering Lessons Log](LESSONS.md) — review before touching release, signing, or cross-platform code; log new hotfixes here
- [Contributing Policy (Issues Only)](CONTRIBUTING.md)

## 6. Core Architecture & Behavioral Rules (Must Preserve)

1. **Relay virtual origin, key pinning & Noise IK E2EE**: Relay gateways map strictly to `https://<instanceId>.relay.hermes.internal` so POP migrations never alter credential/cookie origins or trigger loopback FS paths; `gwPubKey` is pinned per `instanceId` (rejecting `<= keyEpoch` swaps), and `Noise_IK_25519_AESGCM_SHA256` binds canonical `prologue` with `65_519 B` max plaintext and auto-rekey at `2^20` frames or `1 GiB`.
2. **Quality-driven route arbitration, caching, passive monitoring & Relay close semantics**: `arbitrateRoute` places all direct candidates (`custom-direct`, `lan`, `tailscale`, `public`, `p2p-direct`) and `relay` in the **same pool** purely on measured quality (no artificial Relay delay or fixed-type grace window; `ROUTE_PRIORITY_ORDER` serves only as tie-breaker). On connect, reuse cached last-good route first (`1200ms` timeout); on cache miss/failure or network change (`online`, `mobile-network-change`, `netinfo-change`, which clears cache and resets backoff immediately), run parallel `probeRouteQuality` across all candidates (`1` warmup excluded from RTT + `3` keep-alive application-layer RTT samples; `1200ms` single timeout / `3000ms` total route timeout; `0` successes or warmup failure eliminates route; score `medianRttMs + jitterMs*0.5 + lossPenalty` where `0` loss=`healthy`+`0`, `1` loss=`degraded`+`400`, `>=2` loss=`last-resort`+`2000` fallback-only). Do NOT blindly poll on fixed intervals: `RouteHealthMonitor` passively tracks heartbeat/probe outcomes (last `5` samples) and triggers active reprobe only on `3` consecutive `> 600ms` RTTs, `>= 2/5` failures/timeouts (`>= 40%`), disconnect, or network change. `shouldSwitchRoute` requires `!isStreaming`, `120s` post-switch cooldown, and either clean 0-loss recovery or `>= 50ms` & `>= 30%` better score; if reprobe finds no valid switch ("all bad"), high-RTT triggers enter `[120_000, 300_000, 600_000]` ms (`2m -> 5m -> 10m`) exponential backoff (severe loss `>= 2/5` bypasses backoff). Failed direct endpoints/drops within `15s` enter `120s` cooldown. WS `4003`/`4009` lock auto-reconnect without wiping local keys, while `4011`/`4012` clear cached `activePopMeta` for a one-shot forced POP refresh and `session.events.since` reconciliation by ascending `seq`.
3. **Multi-gateway slot isolation, clone protection & origin-bound credentials**: `GatewayConnectionPool` gives each `gatewayId` orthogonal state and an origin-scoped `restProxy`; multi-route deduplication merges only matching `(installId, fingerprint/origin)` while isolating same-`installId` / different-`fingerprint` VM clones as `clone-collision`, and `verifyCredentialBinding` requires exact `(gatewayId, origin, username)` match without cross-origin auto-rebinding.
4. **5-tuple message cache, `__room__` sentinel & fenced merges**: Message cache keys by `(gatewayId, profile, channel, channelId, orderKey)` (capped at `200` sessions/gateway, `5000` msgs/channel), isolates group rooms under `__room__` with monotonic `authorityEpoch`, serializes writes per channel, evicts only `(remoteMax, fenceMax]` non-pending rows, picks richer duplicates (`toolCalls > reasoning > text/complete`), and sorts UI display by `displaySeq` before `orderKey`.
5. **RPC FSM, pure event reducer & sliding watchdog**: WS backoff runs `1s–30s` (`1.5x` + jitter) with `manualDisconnected`/`authError` dominating reconnect, refreshes one-time `ws-ticket` on reconnect, validates methods against `CONTRACT_METHODS`/`EXTRA_METHODS` before send, pauses heartbeat during active bulk transfers, and normalizes `< 1e11` timestamps to ms; `LiveStreamRegistry` maintains a `1:1` `storedSessionId <-> messageId` bijection with non-regressing text, paired with `SlidingActiveWatchdog` (`60s` idle / `30min` hard limit / `<= 2` probe error tolerance).
6. **Fenced interactive prompts, subagents, group pollers & queue/cron**: Server requests route `method` before `id`, `InteractiveRequestCoordinator` prevents slow snapshots from wiping newer WS prompts (`captureSyncFence` + `Cancel-Dominates-Rollback`), and `resolveReplyRoute` fences replies by `socketGeneration` while isolating Classic vs. Canonical params; `SubagentStore` merges monotonically (`queued < running < terminal`, source priority `4 > 3 > 2 > 1`) with `1000`-line ring buffers, `GroupLogPollerManager` pauses counters while `isBlocked` (cap `30` rounds/`20` stagnant, excluding user-only rows), and `ChatQueueStore` freezes model/thinking/attachment snapshots at enqueue time.
7. **Vault encryption, `hermes-media://` / `hermes-preview://` & signed updates**: `SecretStore` encrypts via OS `safeStorage` or `0600` AES-256-GCM (memory-only fallback, never plaintext disk) and IPC blocks renderer access to `relay:*` reserved keys; `GatewayCookiePool` scopes cookies by lowercase `origin` and `assertNoProxyRedirect` blocks `3xx` redirects. `hermes-media://` (Range `206`/`416`) and `hermes-preview://` (`64`-session LRU, `allow-scripts` without `allow-same-origin`) require per-process random tokens and block `.env*`, system roots, `realpath` symlink escapes, and `text/html` SPA fallbacks; app/mobile updates enforce `https://` origin allowlists + SHA-256 verification and releases require `npm run signing:check -- --strict`.
