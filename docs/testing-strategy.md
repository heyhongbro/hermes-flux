# Hermes Flux Testing Strategy & Gate Architecture

> Design and enforcement manual for the verification pipeline.
> Standardized 7-stage requirement-to-CI workflow lives in [`development-workflow.md`](development-workflow.md) and leaf-level feature inventories live in [`feature-trees/README.md`](feature-trees/README.md).
> Implementations live in `scripts/gates/`, `scripts/verify/`, and the split CI workflows documented in [`ci-architecture.md`](ci-architecture.md);
> see [`quality-gates.md`](quality-gates.md) for gate rules and [`invariants.json`](invariants.json) for the single source of formal invariants.

---

## 0. Core Principles

1. **Tests prove breakage sensitivity, not mere existence.** A test is valuable only if deliberately breaking the code under test causes the test to fail. A test that always passes offers zero protection.
2. **"Command exited 0" is distinct from "tests actually ran".** Exit code `0` alone cannot distinguish real execution from empty globs, skipped files, or premature exits—hence the execution census layer.
3. **90% incremental coverage on new production code; ratchet-only on legacy code.** Requiring 80% global coverage immediately encourages trivial tests on legacy files, whereas enforcing >=90% line and branch coverage on newly added/modified production code ensures every change carries its own proof.
4. **Tools cannot infer missing features**, only verify existing implementations. New domain logic must ship with unit tests, formal invariant mappings, and coverage evidence.
5. **File size is a maintainability boundary.** Files over 1,500 lines resist safe refactoring and are guarded automatically.

---

## 1. Why Multiple Verification Layers Are Needed

No single check catches every failure mode:

| Technique | Catches | Misses |
|---|---|---|
| Unit tests | Behavior on known inputs | Unanticipated edge inputs |
| Code coverage | Unexecuted lines/branches | Executed lines without assertions |
| Mutation testing | Weak or non-falsifying assertions | Entirely missing features |
| Property-based testing (`fast-check`) | Invariant violations over arbitrary inputs | Incorrectly specified invariants |
| Execution census | Tests silently skipped or dropped by globs | Tests that run with vacuous assertions |
| Manual / visual review | Requirement or UX mismatches | Regressions across large codebases |

### 1.1 Why Incremental 90% Coverage

Global coverage averages hide unverified new code behind well-tested legacy modules and incentivize padding simple legacy paths. Focusing strictly on `git diff` / new files makes each commit accountable for its own additions.

### 1.2 Why Mutation Testing Is Required

Coverage answers "did this line execute?"; mutation testing answers "would a bug on this line fail a test?". `scripts/gates/mutation-check.mjs` verifies anchor uniqueness strictly (must match exactly once) so refactored anchors fail loudly rather than skipping silently.

### 1.2.1 Zero-Line-Number Registry & Git-Diff Incremental Mutation

`scripts/gates/lib/mutation-domains.mjs` deliberately stores **whole-file paths only** (no hardcoded `:startLine-endLine` slices and no brittle line-number fingerprint JSON). Any insertion or refactoring elsewhere in a file never breaks unrelated PRs with line-drift errors.

Incremental scoping happens dynamically at PR time:

| Gate | Command | Scope |
|---|---|---|
| Gate 0-4 (`gates` job, ubuntu + windows) | `npm run mutation:fingerprints` (`Gate 0e`) | Validates whole-file registry integrity (forbids `:start-end` line ranges and verifies all file paths exist) |
| Gate 5 (`pr-mutation` job) | `mutation-stryker-changed.mjs --ci` | Parses `git diff --unified=0` hunks into exact `file:hunkStart-hunkEnd` targets; auto-discovers unit tests for unregistered source files; runs `test-only` domain guard when only tests change |
| Single domain | `mutation-stryker.mjs --domain=<name>` | Runs the registered domain (uses `coveredScore` for `partialFile: true` domains and `mutationScore` for full-file domains) |

Both Gate 0e and Gate 5 fail closed if any hardcoded line range or missing file path is introduced into `MUTATION_DOMAINS`. When a PR touches only TypeScript types, comments, or imports (`allowZeroMutants: true` on diff targets), 0 valid mutants skips scoring cleanly, whereas `test-only` changes never allow zero mutants.

Gate 5 applies a two-tier policy (`scripts/gates/lib/mutation-tiers.mjs`) automatically by architecture path so newly added core files are protected without manual registry edits:

| Tier | Scope | Diff `minScore` | Excluded Mutators |
|---|---|---:|---|
| **Tier 1 (Core)** | `packages/core/src/**`, `scripts/signing/**`, `packages/(desktop\|mobile)/scripts/*-signing-config.mjs`, `packages/desktop/src/main/**`, `packages/desktop/src/renderer/(gateway\|stream\|viewport)/**`, and non-`tier2` `MUTATION_DOMAINS` | `≥ 80%` (preserves higher domain thresholds) | `StringLiteral`, `Regex` |
| **Tier 2 (UI / Glue)** | Remaining `packages/ui/src/**`, `packages/desktop/src/**`, `packages/mobile/src/**`, and `tier: 'tier2'` domains | `≥ 60%` (`.tsx` views `≥ 55%`) | `StringLiteral`, `Regex`, `OptionalChaining` |

### 1.3 Scan Scope Hygiene

A broken rule errors visibly; an incomplete scan scope stays silent. Every static gate rule must verify it actually reaches its target files (`packages/core/src`, `packages/ui/src`, `packages/desktop/src`, `packages/mobile/src`, and `testAware` targets).

---

## 2. Measured Baselines & False-Green Failure Modes

### 2.1 False-Green Patterns Blocked by Execution Census

| Technique | Raw `node --test` Behavior | Caught by Census? |
|---|---|---|
| Empty glob (`node --test "empty/**/*.test.mjs"`) | `exit=0`, `tests=0` | **Yes** |
| Directory rename breaking glob | `exit=0`, `tests=0` | **Yes** |
| Top-level `process.exit(0)` | `exit=0`, `tests=1`, `pass=1` | **Yes** (`tests < minFiles` / count ratio) |
| `process.exit(0)` inside `uncaughtException` | `exit=0`, `tests=1`, `pass=1` | **Yes** |
| Assertion followed by `process.exit(0)` | `exit=1`, `fail=1` | Handled natively by Node 24 |
| Whole-file `t.skip()` | `exit=0`, `pass=0`, `skipped=N` | **Yes** (capped by `SKIP_BUDGET`) |

### 2.2 Reference Coverage Snapshot (Measured Pre-Refactor)

> Coverage percentages depend directly on which test suite is executed:

| Scope | Statements | Branches | Functions |
|---|---|---|---|
| Full unit suite | 91.25% | 81.54% | 81.64% |
| `verify:formal` alone | 64.48% | 74.55% | 19.95% |
| Single file (`cache-merge.test.mjs`) | 52.08% | 69.62% | 3.09% |

---

## 3. Layered Gate Architecture

```
Gate 0   Static gates & CI self-guard  gates / typecheck / contract / gates:ci / workspace-links
Gate 1   Build & execution census      npm run build + census (files / tests / fails / skips)
Gate 2   Unit, coverage & credibility  npm test + new-code-coverage (single-pass LCOV) + gates:mutation + self-proof
Gate 3   Formal invariants             verify:formal (fast-check) + invariant-map
Gate 4   Visual, i18n & performance    Theme / i18n / layout / test:perf budgets
Gate 5   Mutation effectiveness        PR Tier-0/1 capped Stryker + Nightly full-domain shards
```

Checks run cheapest-first: Gate 0/1 complete in seconds, while Gate 5 and L3/L4 E2E (Section 10) run in minutes.

---

## 4. Mechanism 1: Execution Census (Gate 1)

### 4.1 Verification Formula

Parsed from TAP summary lines (`{tests, pass, fail, cancelled, skipped, todo}`):

```
files >= registered minFiles
tests > 0
tests >= files
fail === 0 && cancelled === 0
skipped <= registered SKIP_BUDGET
```

### 4.2 Authoritative Test File Enumeration

`SUITES` in `scripts/gates/lib/test-targets.mjs` defines explicit roots and `minFiles` lower bounds. Rather than relying on shell glob expansion (where POSIX `bash` without `globstar` collapses `**` to `*` and silently skips root-level files), Node recursively enumerates files consistently across Linux, macOS, and Windows. `npm run gates:targets` validates enumeration before running tests.

### 4.3 `NODE_TEST_CONTEXT` Environment Isolation

Child processes spawned with `NODE_TEST_CONTEXT` inherited suppress TAP summary output. Any script spawning `node --test` must delete `env.NODE_TEST_CONTEXT` before spawning.

---

## 5. Mechanism 2: 90% Incremental Coverage (Gate 2)

### 5.1 Verification Flow

```
A. Added lines    git diff -U0 <base> ∪ untracked source files
B. Executed lines node --experimental-test-coverage -> lcov -> sourcemap-mapped src lines
C. Enforcement    Unmapped/unimported files -> FAIL; aggregate linePct < 90% or branchPct < 90% -> FAIL
```

### 5.2 Critical Implementation Details

1. **Sourcemap reversal (`dist/*.js` -> `src/*.ts`)**: Coverage instruments compiled outputs while diffs are in TypeScript sources. `new-code-coverage.mjs` uses `@jridgewell/trace-mapping` to resolve back to original source lines.
2. **Untracked files**: `git diff` omits newly created untracked files; they are collected separately and treated as 100% newly added lines.
3. **Pure-type exclusion**: TypeScript `interface` and `type`-only files are excluded from executable denominators.
4. **Distinguishing missing builds vs. missing tests**: Unbuilt modules vs. unimported modules produce separate actionable errors.

---

## 6. Mechanism 3: Formal Invariants Map (Gate 3)

`docs/invariants.json` is the single source of truth; `docs/invariants.md` is generated via `npm run invariants:render` and verified with `npm run gates:invariants`.

| Rule | Enforcement |
|---|---|
| `id` unique and matches `INV-<AREA>-<NN>` | FAIL on violation |
| `test` is a single existing file path | FAIL on violation |
| `test` file contains `fc.assert(` | FAIL on violation |
| `source` is an existing source file path | FAIL on violation |
| `source` + `symbol` pair is unique | FAIL on violation (disambiguate with `symbol#aspect`) |
| `docs/invariants.md` matches JSON render | FAIL on `--check` mismatch |

Areas explicitly tracked as not yet covered by formal invariants include `core/src/queue/` and `core/src/group/`.

---

## 7. Mechanism 4: Maintainability & Test Performance (Gate 0 / `testAware`)

### 7.1 Source File Line Limits

Production files are capped at **1,500 physical lines**. Legacy files above this limit are frozen in `KNOWN_OVERSIZE` (`scripts/gates/rules/maintainability.mjs`) and may only shrink.

### 7.2 Inline Allowance Budget

`scripts/gates/allow-budget.mjs` enforces a strict cap (`BUDGET`) across all `gate-*-allow` comments in source files. Documentation blocks (`* ...`) and string literals are excluded from the count.

### 7.3 Test Integrity Rules

- `test-integrity/c8-ignore`: Forbids `/* c8 ignore */` comments that hide uncovered lines from LCOV.
- `test-integrity/test-exit`: Forbids `process.exit(0)` in test files that could mask failures.

### 7.4 Test Execution Performance & Size Guard (`testAware`)

Because `@stryker-mutator/tap-runner` executes tests at file granularity, oversized or sleep-heavy unit tests multiply mutation test runtime across hundreds of mutants. `scripts/gates/run.mjs` scans all unit/formal tests and `unit/helpers/*.mjs` via `listAllTestAndHelperFiles()`:

- **Unit test file size cap**: 1,500 physical lines (legacy files frozen in `KNOWN_OVERSIZE`, shrink-only).
- **`test-perf/no-real-sleep`**: Blocks `timers/promises` imports and real `setTimeout(..., >=20ms)` delays (legacy counts frozen in `KNOWN_REAL_SLEEP_TESTS`; real-I/O integration tests listed in `REAL_IO_SLEEP_TESTS` are exempt from sleep checks while still bound by line limits).
- **`test-perf/mock-timers-cleanup`**: Requires matching `mock.timers.reset()` whenever `mock.timers.enable()` is used.
- **`test-perf/no-helper-dist-import` & `no-helper-global-patch`**: Prevents test helpers from coupling directly to `dist/` artifacts or mutating `globalThis`.

---

## 8. CI Orchestration & Cross-Platform Portability

### 8.1 Workflow Inventory & Triggers

The CI pipeline is split into dedicated workflows documented in the sole authoritative reference: [`docs/ci-architecture.md`](ci-architecture.md) (enforced by `ci/docs-inventory-sync`).

### 8.2 Cross-Platform Shell Portability (`gates:ci`)

The CI matrix executes on `ubuntu-latest` (`bash`), `windows-latest` (`pwsh`), and `macos-latest`. `scripts/gates/verify-ci-workflow.mjs` statically enforces portability and security across **all** `.github/workflows/*.{yml,yaml}` files (including `ci/no-prebuild-artifact-read`, `ci/no-bash-only-syntax`, `ci/no-masked-command`, `ci/require-timeout-minutes`, `ci/require-permissions`, `ci/no-pwn-request`, `ci/safe-concurrency`, `ci/no-duplicate-feat-push`, and `ci/docs-inventory-sync`).

Cross-platform logic belongs in Node scripts (`scripts/gates/*.mjs`) or separate single-command steps.

### 8.3 Known Scope Notes

- `test-integrity/*` rules are validated by unit tests and `gates:self-proof`, while the default `SCAN_ROOTS` covers `packages/*/src` and `scripts/gates` (whereas `testAware` covers `size` and `test-perf/*` across all test files).
- `test:cdp` GUI suites require local Chromium/Edge binaries and run separately from headless CI.

---

## 9. Limitations

1. **High coverage does not guarantee zero bugs**: Even >=90%–100% coverage proves execution, not assertion completeness.
2. **Automated metrics prevent regressions, not requirement errors**: Correctness of product behavior still requires human judgment.
3. **Missing test cases cannot be inferred mathematically**: Layered checks (unit + property + mutation + CDP) minimize blind spots while making explicitly skipped probes visible.

---

## 10. E2E Layering Standard (L2 vs L3 vs L4) & Headless UI Testing

### 10.1 Three-Step Classification Decision Tree

Every new feature test or bug regression must pass through this filter in order:

1. **Can an in-memory unit or component test (L2) prove the fix?** Yes -> **Stay in L2** (even for P0 algorithms, state reducers, or form edge cases).
2. **Does it require real browser/Electron rendering or real peer processes (`hermes-gateway`, Cloud/POP/Relay) AND cover a P0 user journey or cross-boundary regression?** Yes -> **Enter L3** (`e2e/l3/`, ephemeral local processes + deterministic mock LLM, cap 20–40 specs, runs headlessly in PR/CI). Otherwise keep in L2.
3. **Does it strictly require long-lived public infrastructure (real TLS domains, cross-region public POP RTT routing, public installer CDN, or live LLM connectivity)?** Yes -> **Enter L4** (canary smoke, cap 5–8 specs, local or scheduled/release CI only). Never duplicate L3 functional cases in L4.

### 10.2 Self-Contained Per-Repo Loop

Each repository closes its own L2 + L3 verification internally in CI without cross-repo coupling to client GUIs:
- `hermes-flux-relay-plugin`: Python `unittest` (L2 + loopback mock gateway/control-plane L3 lifecycle) + Rust `cargo test`.
- `flux-cloud-platform`: Control Plane HTTP API + SQLite WAL L2/L3 integration tests + `relay-pop` Rust `e2e_dataplane_l3`.
- `hermes-flux`: Monorepo Gates/Unit/Formal (`Gate 0–5`) + `.github/workflows/e2e-common.yml` running two headless jobs:
  - `playwright-l3` (`npm run test:e2e:l3`): Playwright headless Chromium suite against ephemeral protocol-faithful Gateway & Cloud harnesses for fast UI geometry, fault-injection, and multi-gateway isolation verification.
  - `real-hermes-gateway-l3` (`npm run test:e2e:l3:real`): Playwright headless Chromium driving a live `hermes-flux` client against an ephemeral upstream **`NousResearch/hermes-agent` (`nousresearch/hermes-agent:stable`)** Gateway process (`hermes serve`) backed by the deterministic local Mock OpenAI server (`e2e/l3/harness/mock-openai-server.mjs`).

### 10.3 Headless UI Testing Contract (`npm run test:e2e:l3`)

- **Viewports & Shell Modes**: Run both Desktop (`1280x800`, `/?reset=1`) and Mobile (`390x844`, `/?shell=mobile&reset=1`, since mobile workspace mode keys off `?shell=mobile` / bridge rather than width alone).
- **Selectors & Assertions**: Select via stable `data-testid`, ARIA roles (`role`, accessible names), or semantic state attributes (`data-phase`, `aria-checked`); avoid brittle utility CSS classes. Assert both visible UI state and side-effect invariants (zero `pageerror`, zero horizontal overflow `scrollWidth <= clientWidth`, and zero unintended outbound requests).
- **Failure Diagnostics**: Enable `trace: 'retain-on-failure'` and `screenshot: 'only-on-failure'` in `e2e/l3/playwright.config.mjs`, uploaded automatically as CI artifacts.
