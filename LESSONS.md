# LESSONS.md — Hermes Flux Engineering Lessons Log

> Living log of post-merge regressions, hotfixes, and subtle cross-platform/AI-agent pitfalls.
> Agents should review this file before making changes in sensitive areas.
> Recurring lessons that persist across multiple releases should be promoted into `AGENTS.md` or automated rules in `scripts/gates/`.

## Entry Template

```markdown
### YYYY-MM-DD — <Short Title>
- **Area**: `packages/...` or `scripts/...`
- **What went wrong**: Brief description of the bug or regression.
- **Root cause**: Why existing tests/gates did not catch it.
- **Prevention rule**: Concrete rule or check to follow going forward.
- **Seen**: 1
- **Gate status**: `logged` | `promoted to AGENTS.md` | `automated in scripts/gates/`
```

---

## Active Lessons

### 2026-12-11 — Cross-Platform Release Version & Native Fallback Discipline
- **Area**: `packages/mobile/android/app/build.gradle`, `packages/mobile/ios/App/App.xcodeproj/project.pbxproj`, `scripts/release/release-manifests.mjs`
- **What went wrong**: Version mismatches across monorepo manifests and silent `'0.1.0'` fallbacks in native Android builds caused release artifacts to drift.
- **Root cause**: Native build files resolved relative paths differently from Node scripts without failing fast.
- **Prevention rule**: Always run `node scripts/release/release-manifests.mjs --verify-version-only --tag=vX.Y.Z` before tagging, and fail loudly (`GradleException`) instead of using silent version fallbacks.
- **Seen**: 1
- **Gate status**: `promoted to AGENTS.md`

### 2026-12-14 — Android WebView CDP Hang Without Socket Timeout or Close Handling
- **Area**: `packages/mobile/__tests__/adb-mobile-runner.mjs`
- **What went wrong**: Android emulator E2E hung until the CI job timeout when the WebView DevTools CDP WebSocket dropped or stalled mid-handshake.
- **Root cause**: CDP WebSocket client awaited responses without an explicit connect/command timeout or `close`/`error` rejection listener.
- **Prevention rule**: Every CDP/WebSocket test harness must wire `close` and `error` event rejection handlers plus a bounded command/connect timeout so dropped sockets fail fast instead of hanging CI runners.
- **Seen**: 1
- **Gate status**: `logged`

### 2026-12-14 — Duplicate CI Runs from `feat/**` Push Triggers Alongside `pull_request`
- **Area**: `.github/workflows/*.yml`, `scripts/gates/verify-ci-workflow.mjs`
- **What went wrong**: Workflows declaring `'feat/**'` inside `on.push.branches` alongside `pull_request` fired two full CI runs (push + PR) for every feature branch commit.
- **Root cause**: Branch push filters overlapped with `pull_request` triggers without an automated workflow lint check.
- **Prevention rule**: Restrict `on.push.branches` to protected integration branches (`main`, `dev/**`); enforced by `ci/no-duplicate-feat-push` in `scripts/gates/verify-ci-workflow.mjs`.
- **Seen**: 1
- **Gate status**: `automated in scripts/gates/`

### 2026-12-14 — macOS arm64 Runner Queue Contention from Unscoped E2E Matrices
- **Area**: `.github/workflows/e2e-os-shells.yml`, `scripts/gates/detect-ci-scope.mjs`
- **What went wrong**: Unscoped PR workflows allocated scarce `macos-latest` runners for renderer-only, docs, or Linux-only changes, causing queue starvation.
- **Root cause**: `macos-latest` Electron/iOS E2E jobs lacked path-based scope filtering (`e2e_macos`, `e2e_ios`).
- **Prevention rule**: Gate `macos-latest` E2E jobs behind `detect-ci-scope.mjs` (`e2e_macos` / `e2e_ios`) so macOS runners only spin up when macOS/iOS shell, signing, preload, or i18n surfaces change (or on non-PR `push`/`workflow_dispatch`).
- **Seen**: 1
- **Gate status**: `logged`

### 2026-12-23 — Stale `hasRelay` Unlocked Cloud Relay & Hid One-Click Install CTA (PR #63 + PR #67)
- **Area**: `packages/core/src/gateway/relayInstall.ts`, `packages/ui/src/components-react/settings/{GatewayRouteSection,GatewayManageSubpage,GatewayPluginSection,GatewayMobileViews,MobileRoutePickerSheet}.tsx`
- **What went wrong**: PR #63 (`8266c2f1`) dropped `!pluginExplicitlyMissing` from `canSelectRelay` and short-circuited `isDirectRelayInstallEligible` on `if (input.hasRelay)`; PR #67 (`1c693a23`) then gated missing-plugin install/login buttons on `!hasRelay`. Together, any gateway with stale `hasRelay: true` and confirmed-missing relay plugin unlocked Cloud Relay with no warning and hid the install CTA on both Desktop and Mobile.
- **Root cause**: Boolean gating rules were hand-copied across 5 TSX files outside `@hermes-flux/core`, outside `docs/invariants.json` and Stryker `MUTATION_DOMAINS`, and no test covered the `hasRelay: true + cloudSignedIn: true + confirmedNotInstalled` cell.
- **Prevention rule**: Centralize cross-platform gating logic in `evaluateGatewayRelayAccess` (`packages/core/src/gateway/relayInstall.ts`), enforce imports via the UI anti-drift contract test in `gateway-direct-install-ui.test.mjs`, guard the full Cartesian state matrix with `INV-RELAY-01`/`INV-RELAY-02` (`packages/core/__tests__/formal/relay-install-access-formal.test.mjs`), and register `relayInstallAccess` (`tier0`, `minScore: 85`) in `scripts/gates/lib/mutation-domains.mjs`.
- **Seen**: 2
- **Gate status**: `automated in scripts/gates/`
