# AGENTS.md — Hermes Flux Engineering Rules & Fast Workflow

## 1. Core Rules

- **One-way monorepo layering**: `packages/core` (platform-agnostic) -> `packages/ui` (React components, design tokens, i18n) -> `packages/desktop` & `packages/mobile` (thin shells). Never add DOM/Electron imports in `core` or desktop imports in `ui`.
- **Strict typing & explicit errors**: Forbid `as any` and `: any`. Never swallow errors in an empty `catch {}` — degraded catches require `// gate-degrade: <reason>`.
- **Real test coverage**: Every behavior change in `packages/*/src/` must add or update unit tests (no fake assertions, no real `setTimeout` sleeps in unit tests, `<= 1500` lines/file, `npm run coverage:new` at >=90%).
- **Zero secrets or PII**: Never commit `.env`, API keys, signing credentials, private local paths, or personal emails/names.
- **Single source of truth**: `package-lock.json` is the sole lockfile. Never weaken gate rules or expand `scripts/gates/.baseline.json`. Always regenerate `docs/invariants.md` (`npm run invariants:render`) and `docs/gateway/*.md` (`npm run contract:doc`).
- **E2E layering (L2 vs L3 vs L4)**:
  - **Stay in L2 (unit/component)** whenever a bug can be proven without real rendering or real peer processes (even for P0 algorithms, reducers, or form validation edge cases).
  - **Enter L3 (ephemeral real E2E, PR/CI gate, cap 20–40 cases)** only when the test requires real UI/Electron/process wiring (ephemeral real `hermes-gateway` + deterministic mock LLM + local Cloud/POP/Relay) **and** covers either a P0 user journey or a cross-boundary regression bug; each repo closes its own L2+L3 loop internally.
  - **Enter L4 (live staging smoke, local & nightly/release, cap 5–8 cases)** only for properties impossible to verify in L3: real public TLS/domains, real cross-region POP routing, real installer downloads, and live-model minimal connectivity. Never duplicate L3 functional regressions in L4.
  - **E2E hygiene**: Target stable `data-testid` / ARIA roles only, forbid fixed `sleep` waits, and capture trace + screenshots on failure.

## 2. Tiered Verification Workflow

Run only the smallest tier that covers your change; leave full cross-platform regression to PR CI.

| Tier | Scope | Local Commands |
| --- | --- | --- |
| **S** | Docs, templates, license | `npm run gates:changed` (+ `npm run gates:invariants` or `npm run contract:doc:check` if touched) |
| **M** | Single-package feature or fix | `npm run gates:changed`, `npm run typecheck`, `npm run build:<pkg>`, targeted `node --test <files>`, and `npm run coverage:new` |
| **L** | Cross-package, FSM, or RPC contract | Tier M + `npm run verify:formal` and `npm run contract:verify` |

- **Pre-commit & CI split**: `.githooks/pre-commit.mjs` runs tiered local checks (`docs` / `tests` / `scoped`; set `PRECOMMIT_FULL=1` only when full local pre-commit is explicitly required). Full `ubuntu-latest` + `windows-latest` matrices, perf budgets, and `Gate 5` Stryker mutation testing run on PR CI — do not run Stryker locally on Windows unless reproducing a failing CI domain (`npm run mutation:stryker -- --domain=<name>`).

## 3. Review Policy

- **Default (no subagent review)**: Rely on Tier S/M/L checks and PR CI for routine changes.
- **When to run read-only review**: Invoke an independent read-only review only for major refactors, protocol/security-sensitive changes, or explicit user requests. Reviewers inspect `git diff` and test completeness only and must not re-run full builds or full test suites.

## 4. Release & Version Alignment Rules

- **Tag after all target PRs land**: Never cut a `vX.Y.Z` release tag until all intended PRs are merged into `main`. If any fix lands after a tag is pushed, bump to `vX.Y.(Z+1)` and cut a new tag — never reuse or move an existing release tag, and never assume post-tag `main` commits are included in the earlier release.
- **Keep all versioned manifests aligned**: Every release bump must update `package.json`, `package-lock.json`, `packages/{core,ui,desktop,mobile}/package.json`, and `packages/mobile/ios/App/App.xcodeproj/project.pbxproj` (`MARKETING_VERSION` and `CURRENT_PROJECT_VERSION`) together.
- **No silent `'0.1.0'` fallbacks in native builds**: `packages/mobile/android/app/build.gradle` resolves `rootProject.file('../../../package.json')` relative to `packages/mobile/android` (Gradle `rootProject`) and must throw `GradleException` if missing rather than falling back to `'0.1.0'`.
- **Mandatory pre-tag check**: Always run `node scripts/release/release-manifests.mjs --verify-version-only --tag=vX.Y.Z` before creating or pushing a release tag.

## 5. References

- [Quality Gates Reference](docs/quality-gates.md)
- [Testing Strategy & Gate Architecture](docs/testing-strategy.md)
- [Formal Invariants Map](docs/invariants.md)
- [Gateway RPC Contract Index](docs/gateway/README.md)
- [Cross-Platform Release Signing Guide](docs/testing/cross-platform-release-signing.md)
