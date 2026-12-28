# AGENTS.md — Hermes Flux Engineering Rules & Fast Workflow

## 1. Core Rules

- **One-way monorepo layering**: `packages/core` (platform-agnostic) -> `packages/ui` (React components, design tokens, i18n) -> `packages/desktop` & `packages/mobile` (thin shells). Never add DOM/Electron imports in `core` or desktop imports in `ui`.
- **Strict typing & explicit errors**: Forbid `as any` and `: any`. Never swallow errors in an empty `catch {}` — degraded catches require `// gate-degrade: <reason>`.
- **Real test coverage**: Every behavior change in `packages/*/src/` must add or update unit tests (no fake assertions, no real `setTimeout` sleeps in unit tests, `<= 1500` lines/file, `npm run coverage:new` at >=90% when executable TS lines change).
- **Entry-point branch tests & workflow**: For every behavior change or bug fix, reproduce with a failing test first (Red-to-Green), test from public entry points covering all affected `if/else`, early-return, error, and multi-flag branches with positive and negative assertions, update affected `docs/feature-trees/*.md`, and run independent full-diff review on cross-package or high-risk changes.
- **Zero secrets or PII**: Never commit `.env`, API keys, signing credentials, private local paths, or personal emails/names.
- **Single source of truth**: `package-lock.json` is the sole lockfile. Never weaken gate rules or expand `scripts/gates/.baseline.json`. Always regenerate `docs/invariants.md` (`npm run invariants:render`) and `docs/gateway/*.md` (`npm run contract:doc`).
- **E2E layering (L2 vs L3 vs L4)**:
  - **Stay in L2 (unit/component)** whenever a bug can be proven without real rendering or real peer processes (even for P0 algorithms, reducers, or form validation edge cases).
  - **Enter L3 (ephemeral real E2E, PR/CI gate, cap 20–40 cases)** only when the test requires real UI/Electron/process wiring (ephemeral real `hermes-gateway` + deterministic mock LLM + local Cloud/POP/Relay) **and** covers either a P0 user journey or a cross-boundary regression bug; each repo closes its own L2+L3 loop internally.
  - **Enter L4 (live staging smoke, local & nightly/release, cap 5–8 cases)** only for properties impossible to verify in L3: real public TLS/domains, real cross-region POP routing, real installer downloads, and live-model minimal connectivity. Never duplicate L3 functional regressions in L4.
  - **E2E hygiene**: Target stable `data-testid` / ARIA roles only, forbid fixed `sleep` waits, and capture trace + screenshots on failure.
- **Flux Design System 2.0 ([DESIGN.md](DESIGN.md))** — **MUST read before designing or modifying any UI**: single source of truth for UI principles, tokens, overlays, scope, density, and pre-delivery independent review; live shared components live in [primitives/index.ts](packages/ui/src/components-react/primitives/index.ts) and [patterns/index.ts](packages/ui/src/components-react/patterns/index.ts) (`@hermes-flux/ui`).

## 2. Local Verification Commands & CI Split

> Match local verification depth to change scope (docs-only -> S, single-package -> M, cross-package / FSM / RPC contract -> L).

| Tier | Scope | Local Commands |
| --- | --- | --- |
| **S** | Docs, templates, license | `npm run gates:changed` (+ `npm run gates:invariants` or `npm run contract:doc:check` if touched) |
| **M** | Single-package feature or fix | `npm run gates:changed`, `npm run typecheck`, `npm run build:<pkg>`, targeted `node --test <files>`, and `npm run coverage:new` |
| **L** | Cross-package, FSM, or RPC contract | Tier M + `npm run verify:formal` and `npm run contract:verify` |

- **Pre-commit & CI split**: `.githooks/pre-commit.mjs` runs tiered local checks (`docs` / `tests` / `scoped`; set `PRECOMMIT_FULL=1` only when full local pre-commit is explicitly required). Full `ubuntu-latest` + `windows-latest` matrices, perf budgets, real Docker Hermes Gateway E2E, and `Gate 5` Stryker mutation testing run on PR CI — do not run Stryker locally on Windows unless reproducing a failing CI domain (`npm run mutation:stryker -- --domain=<name>`).
- **UI Preview & Pre-Delivery Blind Review (Mandatory after Code Review, before User Delivery)**:
  - Whenever a change touches visual UI (`packages/ui/src/`, `packages/desktop/src/renderer/{index.html,styles.css}`, or preview scenes), **after code review passes and BEFORE delivering to the user (not only before opening a PR)**:
    1. Run `npm run ui:preview -- --changed` (with `--design=<path.html>` whenever a standalone HTML design mockup exists so Playwright renders it to `design-ref-*.png`; never load multi-MB HTML mockups directly into context). This runs `verify-ui-preview-coverage.mjs`, builds `ui` + `desktop`, captures L1–L4 PNGs (plus `verify:flux-gallery` on `sharedUi` changes), and outputs `.preview-out/review-packet.json`.
    2. Dispatch an **independent read-only subagent** following the `ui-design-review` skill to perform dual-perspective blind review (code diff + rendered PNGs): verify Design System 2.0 compliance, zero wheel reinvention / zero raw non-DS2 controls, L1–L4 & mobile/narrow screenshot completeness, and code-vs-rendered parity.
    3. Fix any `FAIL` findings and re-run `npm run ui:preview -- --changed` until the blind review returns `PASS` before reporting completion to the user.

## 3. Release & Version Alignment Rules

- **Tag after all target PRs land**: Never cut a `vX.Y.Z` release tag until all intended PRs are merged into `main`. If any fix lands after a tag is pushed, bump to `vX.Y.(Z+1)` and cut a new tag — never reuse or move an existing release tag, and never assume post-tag `main` commits are included in the earlier release.
- **Keep all versioned manifests aligned**: Every release bump must update `package.json`, `package-lock.json`, `packages/{core,ui,desktop,mobile}/package.json`, and `packages/mobile/ios/App/App.xcodeproj/project.pbxproj` (`MARKETING_VERSION` and `CURRENT_PROJECT_VERSION`) together.
- **No silent `'0.1.0'` fallbacks in native builds**: `packages/mobile/android/app/build.gradle` resolves `rootProject.file('../../../package.json')` relative to `packages/mobile/android` (Gradle `rootProject`) and must throw `GradleException` if missing rather than falling back to `'0.1.0'`.
- **Mandatory pre-tag check**: Always run `node scripts/release/release-manifests.mjs --verify-version-only --tag=vX.Y.Z` before creating or pushing a release tag.

## 4. References

- [Client Feature Trees Index](docs/feature-trees/README.md)
- [Quality Gates Reference](docs/quality-gates.md)
- [CI Architecture (Single Source of Truth)](docs/ci-architecture.md)
- [Testing Strategy & Gate Architecture](docs/testing-strategy.md)
- [Formal Invariants Map](docs/invariants.md)
- [Gateway RPC Contract Index](docs/gateway/README.md)
- [Cross-Platform Release Signing Guide](docs/testing/cross-platform-release-signing.md)
- [Engineering Lessons Log](LESSONS.md) — review before touching release, signing, or cross-platform code; log new hotfixes here
- [Contributing Policy (Issues Only)](CONTRIBUTING.md)

## 5. Core Architecture & Behavioral Rules (Must Preserve)

1. **Relay virtual origin, key pinning & Noise IK E2EE**: Relay gateways map strictly to `https://<instanceId>.relay.hermes.internal` so POP migrations never alter credential/cookie origins or trigger loopback FS paths; `gwPubKey` is pinned per `instanceId` (rejecting `<= keyEpoch` swaps), and `Noise_IK_25519_AESGCM_SHA256` binds canonical `prologue` with `65_519 B` max plaintext and auto-rekey at `2^20` frames or `1 GiB`.
2. **Quality-driven route arbitration, caching, passive monitoring & Relay close semantics**: `arbitrateRoute` places all direct candidates (`custom-direct`, `lan`, `tailscale`, `public`, `p2p-direct`) and `relay` in the **same pool** purely on measured quality (no artificial Relay delay or fixed-type grace window; `ROUTE_PRIORITY_ORDER` serves only as tie-breaker). On connect, reuse cached last-good route first (`1200ms` timeout); on cache miss/failure or network change (`online`, `mobile-network-change`, `netinfo-change`, which clears cache and resets backoff immediately), run parallel `probeRouteQuality` across all candidates (`1` warmup excluded from RTT + `3` keep-alive application-layer RTT samples; `1200ms` single timeout / `3000ms` total route timeout; `0` successes or warmup failure eliminates route; score `medianRttMs + jitterMs*0.5 + lossPenalty` where `0` loss=`healthy`+`0`, `1` loss=`degraded`+`400`, `>=2` loss=`last-resort`+`2000` fallback-only). Do NOT blindly poll on fixed intervals: `RouteHealthMonitor` passively tracks heartbeat/probe outcomes (last `5` samples) and triggers active reprobe only on `3` consecutive `> 600ms` RTTs, `>= 2/5` failures/timeouts (`>= 40%`), disconnect, or network change. `shouldSwitchRoute` requires `!isStreaming`, `120s` post-switch cooldown, and either clean 0-loss recovery or `>= 50ms` & `>= 30%` better score; if reprobe finds no valid switch ("all bad"), high-RTT triggers enter `[120_000, 300_000, 600_000]` ms (`2m -> 5m -> 10m`) exponential backoff (severe loss `>= 2/5` bypasses backoff). Failed direct endpoints/drops within `15s` enter `120s` cooldown. WS `4003`/`4009` lock auto-reconnect without wiping local keys, while `4011`/`4012` clear cached `activePopMeta` for a one-shot forced POP refresh and `session.events.since` reconciliation by ascending `seq`.
3. **Multi-gateway slot isolation, clone protection & origin-bound credentials**: `GatewayConnectionPool` gives each `gatewayId` orthogonal state and an origin-scoped `restProxy`; multi-route deduplication merges only matching `(installId, fingerprint/origin)` while isolating same-`installId` / different-`fingerprint` VM clones as `clone-collision`, and `verifyCredentialBinding` requires exact `(gatewayId, origin, username)` match without cross-origin auto-rebinding.
4. **5-tuple message cache, `__room__` sentinel & fenced merges**: Message cache keys by `(gatewayId, profile, channel, channelId, orderKey)` (capped at `200` sessions/gateway, `5000` msgs/channel), isolates group rooms under `__room__` with monotonic `authorityEpoch`, serializes writes per channel, evicts only `(remoteMax, fenceMax]` non-pending rows, picks richer duplicates (`toolCalls > reasoning > text/complete`), and sorts UI display by `displaySeq` before `orderKey`.
5. **RPC FSM, pure event reducer & sliding watchdog**: WS backoff runs `1s–30s` (`1.5x` + jitter) with `manualDisconnected`/`authError` dominating reconnect, refreshes one-time `ws-ticket` on reconnect, validates methods against `CONTRACT_METHODS`/`EXTRA_METHODS` before send, pauses heartbeat during active bulk transfers, and normalizes `< 1e11` timestamps to ms; `LiveStreamRegistry` maintains a `1:1` `storedSessionId <-> messageId` bijection with non-regressing text, paired with `SlidingActiveWatchdog` (`60s` idle / `30min` hard limit / `<= 2` probe error tolerance).
6. **Fenced interactive prompts, subagents, group pollers & queue/cron**: Server requests route `method` before `id`, `InteractiveRequestCoordinator` prevents slow snapshots from wiping newer WS prompts (`captureSyncFence` + `Cancel-Dominates-Rollback`), and `resolveReplyRoute` fences replies by `socketGeneration` while isolating Classic vs. Canonical params; `SubagentStore` merges monotonically (`queued < running < terminal`, source priority `4 > 3 > 2 > 1`) with `1000`-line ring buffers, `GroupLogPollerManager` pauses counters while `isBlocked` (cap `30` rounds/`20` stagnant, excluding user-only rows), and `ChatQueueStore` freezes model/thinking/attachment snapshots at enqueue time.
7. **Vault encryption, `hermes-media://` / `hermes-preview://` & signed updates**: `SecretStore` encrypts via OS `safeStorage` or `0600` AES-256-GCM (memory-only fallback, never plaintext disk) and IPC blocks renderer access to `relay:*` reserved keys; `GatewayCookiePool` scopes cookies by lowercase `origin` and `assertNoProxyRedirect` blocks `3xx` redirects. `hermes-media://` (Range `206`/`416`) and `hermes-preview://` (`64`-session LRU, `allow-scripts` without `allow-same-origin`) require per-process random tokens and block `.env*`, system roots, `realpath` symlink escapes, and `text/html` SPA fallbacks; app/mobile updates enforce `https://` origin allowlists + SHA-256 verification and releases require `npm run signing:check -- --strict`.
