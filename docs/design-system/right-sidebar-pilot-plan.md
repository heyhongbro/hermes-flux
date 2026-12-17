# Right Sidebar Pilot & Design Foundation Execution Plan

> **Branch**: `feat/ui-design-system` (branched from `feat/relay`)
> **Worktree**: `d:\workspace\hermes-ecosystem\hermes-flux-ui-system`
> **Goal**: Establish the cross-platform UI foundation + mechanical gates, unify `Switch`, `Select`, `GatewaySwitcher`, `BotSelector`, and React `ModelSelector`, and renovate the **Right Sidebar** (Automation, Artifacts, Status + Mobile alignment) to Linear-grade clarity for visual acceptance.

---

## 1. Execution Scope & Order

### Phase A: Mechanical Gates & Governance (`AGENTS.md` + `scripts/gates/`)
1. Update `AGENTS.md` with a concise (<25 lines) **UI Design System Contract** pointing to `docs/design-system/README.md`.
2. Clean the 1 existing fractional spacing hit (`packages/ui/src/components-react/settings/AddProviderDialog.tsx:560`, `py-2.5` → `py-2`) and fix existing raw/override hits during Phase B/C so `.baseline.json` remains `entries: {}`.
3. Upgrade `scripts/gates/lib/changed.mjs`, `scripts/gates/run.mjs`, `scripts/gates/rules.mjs`, and `scripts/gates/rules/visual.mjs`:
   - Extend `CSS_SCAN_TARGETS` in `scripts/gates/run.mjs` to include `packages/ui/src/styles/automation.css`, `packages/ui/src/styles/mobile-shell.css`, and `packages/ui/src/styles/constellation.css`.
   - Add `readAddedLines({ stagedOnly, baseRef })` in `scripts/gates/lib/changed.mjs` supporting `--staged` (`git diff --cached -U0`), `--changed` (`git diff -U0 HEAD` + untracked files), and CI base-ref diff (`GITHUB_BASE_REF` / `PR_BASE_REF` merge-base vs `HEAD` when running `node scripts/gates/run.mjs` on a clean checkout) and pass `ctx.addedLines` to rules.
   - Add **zero-debt global blocking rules**:
     - `visual/no-raw-switch` (blocks JSX `role="switch"` / `role={'switch'}` and CSS `.m-toggle-switch` / `[role="switch"]` while ignoring `:not([role="switch"])`, exempting `primitives/Switch.tsx`)
     - `visual/no-raw-select` (blocks `<select` outside `primitives/Select.tsx`)
     - `visual/no-primitive-css-override` (blocks CSS targeting `.hf-apple-switch*`, `.m-toggle-switch*`, `.m-settings-scope-select`, `[data-atom="..."]`, or `[role="switch"]` outside `:not(...)`)
     - `visual/no-primitive-color-override` (blocks surface/color utilities including variant/important prefixes and inline `style={{ backgroundColor/color/borderColor }}` on `<Switch>`, `<Select>`, `<Button>`, `<Badge>`, `<Input>`, `<Surface>`, without false-firing on typography/alignment `text-*`, structural `border-0|t|b|l|r|x|y`, or nested `renderValue`/`renderOption` JSX callbacks)
     - `visual/no-arbitrary-value` & `visual/fractional-spacing` promoted from warning-only to blocking (updating `scripts/__tests__/gates-visual-rules.test.mjs` lines `75-94` and `333-339` cleanly)
     - `arch/no-cross-feature-settings-import` (blocks `automation/`, `conversation/`, `status/`, `inspector/`, `learning/` from importing `settings/`, and blocks `mobile/` from importing `SettingsGatewayScopeBar`, `SegmentedControl`, or `ModelPicker` from `settings/`)
   - Add **diff-incremental blocking rule**:
     - `visual/no-raw-input` (exempts `type="file|checkbox|radio|hidden"` and `primitives/{Input,Textarea}.tsx`; blocks newly added raw `<input>` elements in `ctx.addedLines`)
4. Add red-to-green unit tests in `scripts/__tests__/gate-ui-design-system.test.mjs` covering every new rule, bypass vectors, and false-positive guards, plus `readAddedLines` tests.

### Phase B: Canonical Primitives Unification (`packages/ui/src/components-react/primitives/`)
1. **`Switch.tsx` Unification**:
   - Add `data-atom="switch"` on `SwitchPrimitive.Root`.
   - Standardize checked track to `data-[state=checked]:bg-foreground`, thumb to `data-[state=checked]:bg-background`, unchecked track to `bg-card-active ring-1 ring-inset ring-border`, thumb unchecked `bg-muted-foreground` (aligned with light-skin `btn-tint-primary` neutral polarity across all 5 skins).
   - Add `density?: 'desktop' | 'mobile'`: `'mobile'` adds an invisible `>= 44px` touch halo via `relative after:absolute after:-inset-4` directly on `SwitchPrimitive.Root` so `...props` (`data-testid`, `aria-checked`, `aria-label`) remain directly on `SwitchPrimitive.Root` without altering the `36x20` capsule.
   - Remove `.hf-gw-pane .hf-apple-switch*` and `.hf-apple-switch__thumb` overrides from `packages/ui/src/styles/conversation.css` (`:8228`, `:10517`, `:10522-10528`).
   - Remove `.m-toggle-switch*`, `.m-shell [role="switch"]`, and `.m-shell .m-settings-scope-select` rules from `packages/ui/src/styles/mobile-shell.css` (`:3727-3736`, `:3785-3796`, `:3871-3903`).
   - Migrate all 6 hand-written `role="switch"` toggles in `packages/ui/src/components-react/mobile/MobileSettingsPage.tsx` (`:346-430`, `:720-735`) to `<Switch density="mobile" ... />`. Update `packages/ui/__tests__/mobile-settings-polish.test.mjs` (`:108, 144, 148`) cleanly (using `shallowComponents: [Switch]` + `onCheckedChange` or passing a mock click event).
2. **`Select.tsx`, `Input.tsx`, `Button.tsx`, `Dialog` & `selectTrigger.ts` Unification**:
   - Add `@source "./lib/selectTrigger.ts";` in `packages/ui/src/tailwind-entry.css` so Tailwind v4 scans `selectTriggerVariants`.
   - Add `variant?: 'field' | 'ghost'` and `density?: 'desktop' | 'mobile'` (`min-h-11` on mobile) to `selectTriggerVariants` / `Select.tsx`, plus `presentation?: 'auto' | 'menu' | 'sheet'` (using `DialogContent mobileSheet` bottom sheet when `density="mobile"` and `presentation !== 'menu'`).
   - Fix `packages/ui/src/components-react/onboarding/GatewayOnboardingDirectForm.tsx:139` to use `<Select variant="ghost" ... />` (removing `bg-transparent`).
   - Add `variant?: 'field' | 'ghost'` and `density?: 'desktop' | 'mobile'` (`min-h-11` on mobile) to `Input.tsx`; add `density?: 'desktop' | 'mobile'` (`min-h-11` on mobile) to `Button.tsx`.
   - Update `.hf-dialog-sheet` bottom padding in `packages/ui/src/styles/conversation.css:10599` to `padding: 12px 18px calc(20px + var(--m-bottom-inset, env(safe-area-inset-bottom, 0px)));` so bottom sheets clear `--keyboard-height`.
   - Export `Select` and `Textarea` in `packages/ui/src/components-react/primitives/index.ts` (while keeping all internal `components-react/` imports pointing to `../primitives/<Name>.js`).

### Phase C: Shared Patterns & Cross-Feature Decoupling (`packages/ui/src/components-react/patterns/`)
Move shared models/types (`SettingsGatewayItem` alias / `GatewaySwitcherItem`, `SegmentedControl`, `SkillMarkdownView`) out of `settings/` into `lib/` and `patterns/` so non-settings feature directories have **0** `settings/` imports:
1. **`RightInspectorShell.tsx`**:
   - Uses `bg-card`, `rounded-panel` (`8px`), `1px border-border-subtle`, `box-border`, `data-pattern="right-inspector-shell"`.
   - Props: `bordered?: boolean` (`false` when embedded inside `.inspector-floating-window`), `height?: 'full' | 'auto'` (`auto` preserves `SessionStatusPanel`'s `height: auto; max-height: 100%`), `headerMode?: 'default' | 'custom' | 'none'`, `customHeader?: React.ReactNode`, locked `40px` (`h-10`) header (`leadingIcon`, `title`, `summary`, optional `backAction`, `actions`), optional `36px` (`h-9`) `utilityBar` (`overflow-x-auto`), optional `footer` batch bar.
2. **`FilterTabs.tsx`**:
   - Linear underline tabs (`variant="underline"`) and segmented tabs (`variant="segmented"`), `density="desktop" | "mobile"` (`min-h-11` touch targets on mobile), optional `trailing` slot inside the `36px` bar.
3. **`EmptyState.tsx`**:
   - Unified icon frame, title, description, optional `actions`, `size="compact" | "default"`.
4. **`GatewaySwitcher.tsx`** (and `GatewayScopeGuard`):
   - `variant="toolbar" | "bar" | "sheet"`, `density="desktop" | "mobile"`, live status dot, compact ghost trigger for `40px` headers (`variant="toolbar"`), structured menu / mobile bottom sheet, plus shared offline/disabled `GatewayScopeGuard`.
   - Keep `SettingsGatewayScopeBar.tsx` as a thin wrapper delegating to `GatewaySwitcher` (preserving `m-settings-scope-bar` & updating `settings-flat-layout.test.mjs` / `mobile-settings-polish.test.mjs`), AND migrate `AutomationDashboard.tsx`, `MobileSettingsPage.tsx`, and `MobileBotHubScreen.tsx` to `GatewaySwitcher` directly.
5. **`BotSelector.tsx`**:
   - `mode="filter" | "single" | "multi"`, `variant="chips" | "select" | "list"`, `density="desktop" | "mobile"`.
   - Replaces `.flux-auto-profile-chip` hand-rolled `<button>` loops in `AutomationDashboard.tsx` & `MobileAutomationScreen.tsx`, raw `<Select>` bot pickers in `CronJobCreateDialog.tsx` & `BlueprintLaunchDialog.tsx`, and the sole raw `<select>` in `MobileBotSubpage.tsx:962` (`cloneFrom`).
6. **`ModelSelector.tsx` & `SegmentedControl.tsx` & `SkillMarkdownView.tsx`**:
   - Move `SegmentedControl.tsx` and `SkillMarkdownView.tsx` to `patterns/` (re-export from `settings/` if needed for backward compatibility).
   - Extract `ModelVendorIcon`, `ProviderVendorIcon`, `ModelOptionRow`, and unified `ModelSelector` (supporting `presentation="menu" | "dialog" | "sheet"`, `density="desktop" | "mobile"`, using `Input variant="ghost"` for search — eliminating raw `<input>` in `ModelPicker.tsx:352,575,962`) into `patterns/ModelSelector.tsx`, consumed by `settings/ModelPicker.tsx`, `MobileMorphingComposer.tsx`, and `MobileBotSubpage.tsx`.
7. **Update `packages/ui/src/index.ts`, `Gallery.tsx`, and `primitives-consumption.test.mjs`**:
   - Export all `patterns/` from `packages/ui/src/index.ts`.
   - Showcase `Switch`, `Select` (`field`/`ghost`), `GatewaySwitcher`, `BotSelector`, `ModelSelector`, `FilterTabs`, `EmptyState`, and `RightInspectorShell` in `Gallery.tsx`.
   - Synchronize `packages/ui/__tests__/primitives-consumption.test.mjs` (`CONSUMPTION` map: add `patterns/*`, `inspector/ArtifactsPane`, `MobileSettingsPage.tsx` -> `Switch`, etc., and remove any `automation/` / `settings/` files that delegate primitive usage to `patterns/`).

### Phase D: Right Sidebar Pilot Renovation (Desktop + Mobile Alignment)

#### D.1 Desktop & Mobile Automation
- **Desktop `AutomationDashboard.tsx`**:
  - Wrapped in `RightInspectorShell` (`mode={isFullscreen ? 'fullscreen' : 'docked'}`):
    - `40px` header: icon + title + quiet inline summary (`N active · next Xm` when docked; subtitle in fullscreen) + compact `GatewaySwitcher variant="toolbar"` (when `gateways.length >= 2`, keeping 0 extra header rows!) + Refresh / New Job / Fullscreen / Close buttons.
    - Single `36px` utility bar (`FilterTabs variant="underline"` for `Jobs (N)` / `Blueprints (M)` + compact collapsible/inline `Input variant="ghost"` search + compact `Select variant="ghost" size="xs"` status/category filter) — guaranteed to fit `348px–410px` without horizontal overflow.
    - Remove 4-column KPI cards in docked mode (retain compact summary strip only in fullscreen mode); keep `gatewayRunning === false` scheduler-paused warning; integrate `BotSelector mode="filter" variant="chips"` inside the scrollable list header as a single-line `overflow-x-auto` strip only when `profiles.length > 1` (preserving `automation-profile-filter-strip` & `automation-profile-chip-*` testids without multi-row wrapping at 348–380px).
    - Docked detail mode uses `RightInspectorShell` `backAction` (`data-testid="automation-docked-back-btn"`).
- **`CronJobCard.tsx` & `MobileAutomationScreen.tsx` unification**:
  - Redesign `CronJobCard` into a full-bleed hairline row (`border-b border-border-subtle`, `hover:bg-card-hover`, `density?: 'desktop' | 'mobile'`):
    - Line 1: status dot + title + trailing controls (`Run Now` `Button` — **permanently visible when `isRunningNow` or on mobile**, hover/focus-revealed only when idle on desktop — + unified `<Switch density={density}>`).
    - Line 2: **error/paused reason prioritized first** (`lastError || lastFireError || lastDeliveryError`), otherwise human schedule + next-fire countdown + optional compact bot pill (`data-testid="cron-job-profile-pill"` / `"mobile-cron-profile-pill"`).
  - Unify `MobileAutomationScreen.tsx` to render `<CronJobCard density="mobile">`, `<GatewaySwitcher density="mobile">`, `<BotSelector density="mobile">`, `<FilterTabs density="mobile">`, and `<Input>` (replacing raw `<input type="search">` at line 232), removing the 2x2 KPI wall clutter in favor of a concise inline summary.
  - Ensure `CronJobCreateDialog.tsx` and `BlueprintLaunchDialog.tsx` use `min-h-11` (`density="mobile"`) on mobile preset chips and controls.
- **`CronJobDetailPanel.tsx` & `BlueprintCard.tsx`**:
  - Flatten `CronJobDetailPanel` into a Linear key-value property table (`divide-y divide-border-subtle`) + prompt block + footer actions; flatten `BlueprintCard` into a hairline row/item.
  - Trim obsolete `.flux-auto-*` classes from `packages/ui/src/styles/automation.css` and `.m-auto-kpi*` / `.m-auto-chip` from `packages/ui/src/styles/mobile-shell.css`.

#### D.2 Desktop Artifacts (Persistent React Host + Seam-Merged Split)
- Create `packages/ui/src/components-react/inspector/ArtifactsPane.tsx` (using `RightInspectorShell`, `FilterTabs`, `EmptyState`, and visually unified with `TurnDeliverables.tsx`: crisp 2-col visual grid & 48px hairline list rows, hover-revealed download action, slim bottom batch bar) and export `mountArtifactsPane` from `packages/ui/src/index.ts`.
- Create `packages/desktop/src/renderer/services/artifactsMount.ts` (registered in `packages/desktop/scripts/build.mjs:438`) and hook `syncReactArtifacts` into `renderCoordinatorTypes.ts`, `renderCoordinator.ts:752`, and `desktop/src/renderer/index.ts`.
- **Persistent Sibling Host & Seam-Merged Frame (Zero DOM Wipe, Zero Double Border)**:
  - Keep `<div id="react-artifacts-host" data-flux-island=""></div>` **always** as a persistent direct child of `#flux-inspector-pod` (sibling to `#react-right-pod-host`, `#flux-inspector-files-host`, and `#react-automation-host`), **never** inside `#flux-inspector-files-host` (`filesHost.innerHTML`), so `syncInspectorFilesHost` never wipes or leaks the React root when files open, switch, load, or search.
  - Place a persistent artifacts resize handle (`data-inspector-tree-handle="true"`) between `#react-artifacts-host` and `#flux-inspector-files-host` (shown only when `activeTab === 'artifacts' && openFiles.length > 0 && !fileTreeCollapsed`), and update `appBootstrap.ts:297-312` (`bindInspectorTreeResizeHandle`) to bind visible `[data-inspector-tree-handle="true"]` handles and resolve max width via `handle.closest('.inspector-floating-window, #flux-inspector-pod')`.
  - When `activeTab === 'artifacts'` AND `openFiles.length === 0`: `inspectorDomHelper.ts:156` (`syncInspectorFilesHost`) clears `#flux-inspector-files-host`, `#flux-inspector-pod` hides `#flux-inspector-files-host:empty`, and `#react-artifacts-host` expands `flex: 1` with `RightInspectorShell` standalone border; sync `data-artifacts-empty="true"` on `#flux-inspector-pod` when `deliverables.length === 0 && openFiles.length === 0` to keep the `300px` narrow empty width (`status-pod.css`).
  - When `activeTab === 'artifacts'` AND `openFiles.length > 0`: `InspectionPod.ts:177-212` omits `renderInspectorFileTreePane` and `expandTreeBtnHtml`, rendering `.inspector-work-pane` inside `#flux-inspector-files-host` (`flex: 1 1 0%; min-width: 0; width: auto;`), while `#react-artifacts-host` takes `flex: 0 0 var(--inspector-tree-w, 280px); min-width: 200px; max-width: min(520px, 65%);` on the left. Merge the touching seam visually in `status-pod.css` / `styles.css` (strip right border & right radii on `#react-artifacts-host [data-pattern="right-inspector-shell"]`, strip left radii on `.inspector-floating-window`, and mirror `<= 768px` overlay behavior in `styles.css:2669`).
  - Remove imperative `.onclick` binding and `slot.innerHTML` thumbnail mutation from `artifactsPaneController.ts` & `fileViewerService.ts:1325-1339` (React owns thumbnail resolution via `resolveMediaUrl` prop and search input focus via `data-flux-island=""`), while keeping `filterDeliverableRows` and `matchesArtifactCategory` exported in `packages/ui/src/index.ts`.
  - Trim obsolete `.inspector-artifacts-*` and `.inspector-artifact-*` CSS (~450 lines) from `packages/desktop/src/renderer/styles.css` while preserving `.inspector-floating-window` hairline styling for `design-tokens-guardrails.test.mjs`.

#### D.3 Desktop Status (`SessionStatusPanel.tsx`, `SubagentDetailView.tsx`, `status-pod.css`)
- Wrap `SessionStatusPanel.tsx` in `RightInspectorShell` with `height="auto"`, `headerMode="custom"`, and `customHeader` rendering `status-agent-row` (preserving `status-open-constellation-btn` and `data-testid`s while keeping `status` mode auto-height `height: auto; max-height: 100%` and `RightPodRoot.tsx` `inert` transitions intact).
- Wrap `SubagentDetailView.tsx` in `RightInspectorShell` with `height="full"`, `headerMode="custom"`, preserving its subagent switcher, `P-029` capture-phase `Escape` handler, and migrating its raw `<input>` at line 395 to `primitives/Input`; ensure `.sp-stop-mini` (`status-pod.css:561`) is touch-accessible.
- Strip duplicate outer border/radius/background from `.status-pod-window` (`status-pod.css:99-110`), update `styles.css:1022-1032` (`.rail-resize-handle` highlight) and `styles.css:2661-2667` (`<= 768px` border stripping) to target `[data-pattern="right-inspector-shell"]`, and trim redundant rules in `status-pod.css`.

---

## 2. Test & Verification Strategy
- **Updated tests** (keeping behavioral assertions intact while aligning with intentional Linear React migration):
  - `scripts/__tests__/gates-visual-rules.test.mjs` (updated for `visualRules` additions + blocking promotion)
  - `packages/ui/__tests__/primitives-consumption.test.mjs` (bidirectional `CONSUMPTION` updates)
  - `packages/ui/__tests__/mobile-settings-polish.test.mjs` (`Switch` shallow hook test + `SettingsGatewayScopeBar`/`GatewaySwitcher`)
  - `packages/ui/__tests__/settings-flat-layout.test.mjs`
  - `packages/ui/__tests__/automation-dashboard.test.mjs` & `packages/ui/__tests__/automation-ui-mutation.test.mjs`
  - `packages/ui/__tests__/inspector-file-tree.test.mjs` & `packages/desktop/__tests__/unit/artifacts-pane-controller.test.mjs`
  - `packages/ui/__tests__/status-pod.test.mjs`
- **New unit tests**:
  - `scripts/__tests__/gate-ui-design-system.test.mjs`
  - `packages/ui/__tests__/patterns-components.test.mjs`
  - `packages/ui/__tests__/artifacts-pane.test.mjs`

---

## 3. Review Log

### Round 1 (All 3 Reviewers: `REQUEST_CHANGES` -> Addressed in v1.1)
1. **Design & UX Critic** raised 7 findings: docked 380–410px header overcrowding, `ayu-dark`/`ayu-light` `--panel === --background` collapse, light-skin `Switch` vs `btn-tint-primary` clash, missing `density="mobile"` (`44px`) & `.hf-dialog-sheet` keyboard inset, `GatewaySwitcher` variant mismatch, incomplete `BotSelector` / missing `ModelSelector` scope, and `RightInspectorShell` embedding/status/running-state visibility. **Resolved**: Switched L1 panel surface to `bg-card`, aligned `Switch` neutral polarity (`bg-foreground`), locked 2-bar header at 348–410px, added `density="mobile"` + `after:-inset-4` + `var(--m-bottom-inset)`, unified `GatewaySwitcher`/`BotSelector`/`ModelSelector` specs, and added `bordered`/`height`/`headerMode` to `RightInspectorShell`.
2. **AI Governance & Gates Auditor** raised 5 findings: CI full-scan diff blind spot, 30+ `settings/` cross-imports across 13 files, unaddressed `GatewayOnboardingDirectForm` / `SettingsGatewayScopeBar` / `conversation.css` / `mobile-shell.css` hits, `gates-visual-rules.test.mjs` & `primitives-consumption.test.mjs` assertions, and predicate false positives/bypasses. **Resolved**: Added CI base-diff `readAddedLines` for `no-raw-input`, cleaned `MobileBotSubpage:962` & `AddProviderDialog:560` so `no-raw-select`/`no-arbitrary-value`/`fractional-spacing` are zero-debt global rules, decoupled shared models/patterns out of `settings/`, listed every CSS/TSX cleanup explicitly, and hardened rule predicates.
3. **Architecture & Migration Reviewer** raised 4 findings: Phase D.2 `#react-artifacts-host` vs `.inspector-floating-window` double border & `status-pod.css` width/resize conflicts + `artifactsPaneController` DOM mutation conflict, `tailwind-entry.css` `@source` blind spot for `selectTrigger.ts` + `build.mjs` + `primitives-consumption.test.mjs` import path invariant, `SessionStatusPanel` auto-height & `.rail-resize-handle` selectors, and `MobileSettingsPage` `Switch` test + `automation-ui-mutation.test.mjs:800`. **Resolved**: Adopted persistent sibling `#react-artifacts-host` with seam-merged split & `appBootstrap.ts` resize update, added `@source "./lib/selectTrigger.ts"` & `build.mjs` entry, added `height="auto"` & `[data-pattern="right-inspector-shell"]` CSS hooks, and reconciled all test contracts.

### Round 2 & Round 3 (All 3 Reviewers: `VERDICT: APPROVE`)
- **Design & UX Critic**: `VERDICT: APPROVE` (non-blocking note: keep multi-bot `BotSelector variant="chips"` single-line `overflow-x-auto` — added to Phase D.1).
- **AI Governance & Gates Auditor**: `VERDICT: APPROVE`.
- **Architecture & Migration Reviewer**: Raised 1 lifecycle finding in Phase D.2 (`#react-artifacts-host` inside `filesHost.innerHTML` would get wiped/leaked on file updates). **Resolved** in v1.2 by switching to persistent sibling `#react-artifacts-host` with seam-border merge (Option A), and confirmed `VERDICT: APPROVE` in Round 3.
