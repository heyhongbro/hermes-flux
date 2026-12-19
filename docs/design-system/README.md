# Hermes Flux Design System & UI/UE Foundation

[Flux Design System 2.0 · P0–P6 组件与页面规范](./flux-2.md) · 双主题、双端密度、网关范围、会话过程与设置中心、会话和两侧栏规范。参见[逐页评审清单](./flux-2-review.md)。迁移页面前先读 2.0 的组件选用和验收顺序，并遵守下方契约。

> **Status**: Authoritative Architecture & Governance Spec (v1.2)
> **Scope**: `packages/ui`, `packages/desktop`, `packages/mobile`, `scripts/gates`
> **Aesthetic North Star**: Linear / macOS / iOS craft — calm tonal surfaces, hairline hierarchy, zero decorative box-in-box clutter, high scanability, and intuitive interaction affordances.

---

## 1. Why This Foundation Exists

Previously, Hermes Flux had **design tokens (`packages/ui/src/tokens/skins.ts`)** and **token-level lints (`scripts/gates/rules/visual.mjs`)**, yet still suffered from two systemic problems:
1. **Visual & IA Drift ("Everything Looks Like a Settings Page")**: Dense card-inside-card borders, multi-row filter/KPI headers inside narrow 380–410px docked panels, and mixed legacy HTML templates (`InspectionPod.ts`) alongside React islands.
2. **Widget Duplication Across Surfaces**: The same functional widget had 3–5 incompatible implementations (3 `Switch` styles, 2+ `GatewaySwitcher` styles, 3 `ModelSelector` implementations, 5 `BotSelector` implementations), causing inconsistent colors, heights, focus behavior, and mobile vs. desktop drift.

This document establishes:
- A **shared visual & interaction mental model** across Desktop and Mobile.
- A strict **two-layer reusable UI architecture** (`primitives/` → `patterns/`).
- A **4-layer mechanical governance system** so any future LLM or developer automatically complies without manual policing.

---

## 2. Visual & Interaction Principles (Linear / macOS / iOS Craft)

### 2.1 Tonal Surface Ladder (No Card-Inside-Card Borders)
Hierarchy is expressed primarily by **surface luminance step + spacing + typography**, with `1px` hairline borders (`--border-subtle`) reserved for structural boundaries (e.g., inset panel shell, row separators) rather than wrapping every item in nested boxes.

> **Skin Token Invariant**: Across all 5 registered skins in `packages/ui/src/tokens/skins.ts` (`obsidian-gold`, `ayu-dark`, `jade-white`, `warm-paper`, `ayu-light`), `--panel` equals `--background` on `ayu-dark` and `ayu-light`, whereas `--card` contrasts cleanly with `--background` on **all 5 skins**. Therefore, **L1 elevated/inset panels (`RightInspectorShell`, `Surface level="card"`) use `bg-card`**, while `bg-panel` is reserved for flush sub-headers/sticky toolbars inside L1 panels.

- `L0 Window Canvas` (`--background` / `--sidebar`): Shell chrome, left navigation rail, right vertical icon rail.
- `L1 Inset Panel` (`--card` via `RightInspectorShell` or `Surface`): Main stage and docked right inspector (`rounded-panel` = `8px`, `border-border-subtle`, `shadow-none`).
- `L2 Interactive Row / Raised Control` (`--card-hover`, `--card-active`, `--input`): Full-bleed hairline-divided list rows (`divide-y divide-border-subtle`), flat property tables, and focused inputs.
- `L3 Floating Overlay` (`--popover`): Menus, Dialogs, Bottom Sheets (`rounded-window` = `12px`, `shadow-window`).

### 2.2 Typography, Spacing, and Color Restraint
- **7-tier semantic type scale** (`--fs-hero` 20px, `--fs-title` 16px, `--fs-section` 14px, `--fs-body` 13px, `--fs-aux` 12px, `--fs-caption` 11px, `--fs-micro` 10px). Default UI labels use `font-ui`; tabular numbers/paths/cron specs use `font-code` sparingly (only where alignment or technical disambiguation helps).
- **4px spatial grid**: All padding, gap, and sizing utilities must be integer multiples of `4px` (`gap-1`, `gap-2`, `gap-3`, `p-3`, `p-4`). Fractional spacing (`p-1.5`, `gap-2.5`) and arbitrary Tailwind classes (`w-[212px]`) are prohibited.
- **Restrained focal accent & neutral light polarity**: `--primary` is used for selection indicators and dark-mode primary CTAs, while light skins converge primary toggles/CTAs (`btn-tint-primary`, `Switch` checked track) to high-contrast neutral ink (`--foreground` / `--background`) so light skins stay calm and cohesive without clashing emerald/terracotta blocks. Status dots use `--success` / `--warning` / `--destructive`.

### 2.3 Information Density Budgets (Anti-"Settings-Page" Redlines)
Every docked narrow pane (`~348px–450px` desktop right inspector) must obey:
1. **Strict 2-bar header budget**: **1 locked `40px` shell header** (`h-10`) + **at most 1 `36px` utility/filter bar** (`h-9`). Never stack 3–5 horizontal rows of KPI grids, standalone gateway scope bars, search inputs, avatar chip strips, and filter pills above list content.
   - Multi-gateway switching in docked inspectors lives inside the `40px` header as a compact `GatewaySwitcher variant="toolbar"` trigger (no extra horizontal bar).
   - Search and filters in the `36px` bar must fit comfortably at `348px` width (e.g., compact underline tabs + collapsible search icon/compact input + icon-compact filter select, or clean horizontal scroll on mobile).
2. **No 4-column KPI walls in narrow panels**: Replace multi-card KPI rows with a quiet inline status summary inside the `40px` header (e.g., `3 active · next 18m`). Multi-column metrics belong only in fullscreen views if needed.
3. **List row budget & error priority**: Maximum **2 visual lines** per list item (Line 1: status dot + title + trailing primary control; Line 2: priority-ordered metadata — **errors/paused reasons first**, otherwise human-readable schedule + next-fire countdown). Secondary metadata (raw cron syntax, model/skill tags, full prompts, delivery targets) belongs in the **docked detail view**.
4. **Progressive disclosure without hiding active state**: On Desktop, idle secondary row actions (e.g., idle Run Now, Download) reveal on hover/focus (`opacity-0 group-hover:opacity-100 group-focus-within:opacity-100`), whereas **active/running indicators (`isRunningNow` spinner) and mobile controls MUST stay permanently visible (`opacity-100`)**.

---

## 3. Cross-Platform Contract: Desktop vs. Mobile

Desktop (mouse + keyboard, Linear/macOS precision) and Mobile (touch + single-hand ergonomics, iOS/Android clarity) **share the same core truth** and **adapt only ergonomics and container chrome**.

### 3.1 Strictly Shared (Zero Divergence Allowed)
- **44 Semantic Skin Tokens** (`packages/ui/src/tokens/skins.ts`) & font preferences (`tokens/fontPreferences.ts`).
- **Domain ViewModels & Reducers** (`@hermes-flux/core`, `lib/*Model.ts`, `lib/settingsModel.ts`, `lib/botPanelLogic.ts`).
- **Canonical Primitives & Patterns**: Both Desktop and Mobile MUST render `<Switch>`, `<Button>`, `<Input>`, `<Select>`, `<Badge>`, `<Tabs>`, `<GatewaySwitcher>`, `<BotSelector>`, `<ModelSelector>`, `<FilterTabs>`, `<CollectionFilterBar>`, `<BatchActionBar>`, and `<EmptyState>`.
- **UI 组件复用铁律（禁止重复造轮子）**: 凡 `packages/ui/src/components-react/primitives/` 与 `patterns/` 已有通用组件，各页面必须直接复用并通过 `variant`/`density`/`placement` 适配，禁止按页面重造相似 UI。若多个页面出现相同的交互结构（筛选、多选、批量操作等），先抽象为可复用模式组件并收敛全部消费端，再接入新页面。
- **Banned pattern**: Never duplicate a widget into `.m-toggle-switch` or mobile-only CSS color rules (`mobile-shell.css` may only tune layout/spacing/safe-areas, never invent a second visual style for Switch/Badge/Button/Tabs).

### 3.2 Explicitly Adapted by Platform (`density` & `presentation`)
| Dimension | Desktop (`density="desktop"`) | Mobile (`density="mobile"`) |
| --- | --- | --- |
| **Min Touch / Click Target** | `>= 28px` (`h-7` / `size-7`) for compact toolbar controls; `32px–36px` for form controls | `>= 44px` (`min-h-11` / `h-11` / `size-11`, or `after:-inset-4` / `after:-inset-y-1` touch halo) on all interactive controls & list rows |
| **Overlay Presentation** | Centered `Dialog` (`portal={false}` where required) / anchored `Popover` / docked `RightInspectorShell` | Bottom `Sheet` (`mobileSheet` in `DialogContent`, padding-bottom `var(--m-bottom-inset)` clearing `--keyboard-height`) / full-screen subpage with `MobileFloatingBackBar` |
| **Secondary Actions** | Hover + keyboard focus reveal for idle actions (`isRunningNow` always visible) | Always visible touch target or exposed inside tap-to-open detail sheet (never hover-gated) |
| **Scroll & Gestures** | Thin scrollbars (`scrollbar-thin`), resize handles | Touch inertia scroll + `data-gesture-ignore="pan-x"` / `.m-no-swipe` on horizontal strips and code/diff viewports |
| **Navigation Chrome** | `40px` `RightInspectorShell` header + right vertical icon rail | `MobileFloatingBackBar` + `h-9` underline tabs (`align="equal"`, `indicator="label"`, `hairline`) |

---

## 4. Two-Layer Reusable Component Architecture

All React UI lives under `packages/ui/src/components-react/` with strict one-way layering:
```
tokens/skins.ts  ──▶  primitives/ (L1 Atoms)  ──▶  patterns/ (L2 Domain Widgets)  ──▶  Feature Views
```
**Cross-feature import rule**: Non-settings feature directories (`automation/`, `conversation/`, `status/`, `inspector/`, `learning/`) MUST NEVER import from `settings/`. Shared domain models (`settingsModel`, `botPanelLogic`) live in `lib/` (or `@hermes-flux/core`), and shared UI components (`GatewaySwitcher`, `BotSelector`, `ModelSelector`, `SegmentedControl`, `SkillMarkdownView`, `CollectionFilterBar`, `BatchActionBar`) live in `patterns/`. Mobile settings screens (`MobileSettingsPage`, `MobileBotHubScreen`, `MobileBotSubpage`) may delegate settings subpages to `settings/` panels, but must consume shared widgets (`GatewaySwitcher`, `BotSelector`, `ModelSelector`, `Switch`) from `primitives/` and `patterns/`.

> **Internal Import Convention**: Internal files inside `packages/ui/src/components-react/` MUST import primitives from `../primitives/<Name>.js` (not `../primitives/index.js`) to satisfy `primitives-consumption.test.mjs` static tracking.

### 4.1 L1: `packages/ui/src/components-react/primitives/` (Atoms)
Primitives own their geometry, focus ring, disabled/checked states, and token colors. **External CSS overrides and business-side color overrides on primitives are forbidden.**

| Component | Canonical Role | Key Variants / Notes |
| --- | --- | --- |
| `Button` | All clickable actions (text or icon) | `variant`: `default \| secondary \| outline \| ghost \| destructive`; `size`: `default \| sm \| xs \| lg \| icon \| icon-sm \| icon-xs`; `density`: `desktop \| mobile` (`min-h-11` on mobile) |
| `Switch` | All boolean on/off toggles | **Single source of truth** (Radix Switch, `data-atom="switch"`). Neutral high-contrast track (`bg-foreground` checked, `bg-card-active` unchecked), `density="desktop" \| "mobile"` (`after:absolute after:-inset-4` `66x50` hit halo without stretching `36x20` capsule). |
| `Select` | Single-value dropdown selection | `variant`: `field` \| `subtle` \| `ghost` \| `tinted`; `size`: `default \| sm \| xs`; `fit`: `full \| auto`; `touchHalo?: boolean`; `density`: `desktop \| mobile` (`presentation="auto" \| "menu" \| "sheet"`). Portal `z-menu`. |
| `Tabs` | Radix tablist, trigger & gliding underline | `@radix-ui/react-tabs`: `variant="underline" \| "segmented"`, `align="start" \| "equal"`, `indicator="label" \| "cell"`, `hairline?: boolean`, `density="desktop" \| "mobile"` (`h-9` + `after:-inset-y-1` touch halo on mobile underline, `min-h-11` on mobile segmented). |
| `Input` / `Textarea` | Text & search fields | `variant`: `field \| ghost` (`ghost` for borderless inline search boxes); `density`: `desktop \| mobile` (`min-h-11` on mobile). |
| `Badge` | Compact status/kind metadata | Semantic tones only; avoid stacking >2 badges in list rows. |
| `Dialog` | Modals & Mobile bottom sheets | `mobileSheet` prop for mobile bottom sheet (`var(--m-bottom-inset)` keyboard-safe padding); `portal={false}` option for settings SSR/scope trees. |
| `Menu` / `Surface` / `ListRow` / `Toolbar` / `Stat` / `Skeleton` / `Tooltip` / `ActivityIndicator` / `ReasoningDepthBar` | Menus, surfaces, layout, feedback | `Toolbar` locks `h-9` (36px) hairline bar; `Surface` uses `bg-card` / `bg-panel` / `bg-popover` / `bg-transparent`. |

### 4.2 L2: `packages/ui/src/components-react/patterns/` (Domain Widgets)
One problem = one canonical Pattern component used across Desktop & Mobile:

| Pattern | Replaces / Unifies | Variants & Platform Support |
| --- | --- | --- |
| `RightInspectorShell` | Divergent shells across Automation, Artifacts, Status, SubagentDetailView | `bg-card`, `rounded-panel` (`8px`), `1px border-border-subtle`, `box-border`. Props: `bordered?: boolean`, `height?: 'full' \| 'auto'`, `headerMode?: 'default' \| 'custom' \| 'none'`, locked `40px` (`h-10`) header, optional `36px` (`h-9`) `utilityBar`, optional `footer`. |
| `FilterTabs` | Hand-coded `.inspector-artifact-chip`, `cron-filter-*` pills, `.m-inspector__seg-btn` | Built on `primitives/Tabs`: `variant="underline" \| "segmented"`; `align="start" \| "equal"`; `indicator="label" \| "cell"`; `hairline?: boolean`; `density="desktop" \| "mobile"`. Optional `trailing` slot. |
| `CollectionFilterBar` | Mobile/list category chip strips & duplicate filter toolbars | Wraps `Select` (`fit="auto"`, `presentation="menu" \| "sheet" \| "auto"`) + auto-tinted active state + `×` reset chip + `trailing` slot. Zero second `role="tablist"`. |
| `BatchActionBar` | Duplicate select/check/download/share bars across `MobileInspectorScreen`, `ArtifactsPane`, `TurnDeliverables` | Exports `SelectionModeToggle`, `SelectionCheckBadge`, `BatchActionBar` (`placement="sticky-bottom" \| "inline" \| "footer"`), and `MediaActionButtons` (built-in `e.stopPropagation()`). |
| `EmptyState` | Scattered empty & error divs across inspector, automation, artifacts | Unified icon frame, title, description, optional `actions` slot (`size="compact" \| "default"`). |
| `GatewaySwitcher` | Replaces deleted `SettingsGatewayScopeBar`, `AutomationDashboard` cross-import, and Mobile gateway selectors | `variant="toolbar" \| "bar" \| "sheet"`; `density="desktop" \| "mobile"`. Shows live status dot, compact ghost trigger in toolbars, structured status menu (or bottom sheet on mobile), and shared `GatewayScopeGuard` offline/disabled recovery card. |
| `BotSelector` | `flux-auto-profile-chip`, `CronJobCreateDialog` `<Select>`, `BlueprintLaunchDialog` `<Select>`, `MobileAutomationScreen` chips, `MobileBotSubpage` raw `<select>`, `NewChatDialog`/`MobileNewChatSheet` convergence | `mode="filter" \| "single" \| "multi"`; `variant="chips" \| "select" \| "list"`; `density="desktop" \| "mobile"`. Includes Bot avatar, count badge, and `"all"` filter option. |
| `ModelSelector` | Unifies `ModelVendorIcon`, `ProviderVendorIcon`, `ModelOptionRow`, `settings/ModelPicker` (`GroupedModelSelect`), `MobileMorphingComposer` (`MobileModelPickerSheet`), and `MobileBotSubpage` model selection | `presentation="menu" \| "sheet"`; `density="desktop" \| "mobile"`. Uses `primitives/Input` (`variant="ghost"`) for search and shared `selectTriggerVariants`. Desktop `InputDock` (persistent React island) consumes `ModelVendorIcon` / `ProviderVendorIcon` / `VendorIcon` and `primitives/Input`. |
| `ModalShell` | All settings dialogs, confirmation prompts, and mobile bottom sheets (`CreateProjectDialog`, `AddProviderDialog`, `McpAddDialog`, `McpRemoveConfirmDialog`, `SkillInstallDialog`, `SkillDetailDialog`, `SwitchDefaultProviderDialog`, `ModelPickerDialog`, Gateway dialogs, `MobileBotWizardSheet`) | Unified header (`title`, `description`/`srDescription`, `leading`, `titleMeta`, `headerExtra`, `showClose`), optional `subHeader`, scrollable/static body with hairline boundaries, `footerNotice`/`footerLeft`/`footer`, `size` & `maxHeight` tokens, `mobileSheet` |
| `SegmentedControl` | Moved from `settings/` to `patterns/` | Used cleanly by `learning/`, `mobile/`, and `settings/` without cross-feature violations; supports `density="desktop" \| "mobile"`, `fullWidth`, `roleMode="group" \| "radiogroup"`. |

---

## 5. 4-Layer Governance: Guaranteeing Future LLM Compliance

### Layer 1: Point-of-Entry Context (`AGENTS.md` + `docs/design-system/README.md`)
- `AGENTS.md` carries a concise **UI Design System Contract** with the UI component reuse rule, mandatory lookup table, and pointer to this spec.

### Layer 2: Mechanical Gates (`scripts/gates/` + `.githooks/pre-commit.mjs`)
All gate rules strictly preserve the repo invariant: **never expand `scripts/gates/.baseline.json` (`entries: {}`)**.
- **Closed CSS scan blind spots**: Extend `CSS_SCAN_TARGETS` in `scripts/gates/run.mjs` to include `packages/ui/src/styles/mobile-shell.css`, `packages/ui/src/styles/automation.css`, and `packages/ui/src/styles/constellation.css`.
- **Zero-debt global rules** (cleaned to **0** codebase-wide violations so they block unconditionally in `--staged`, `--changed`, AND CI full scans):
  1. `visual/no-raw-switch`: Forbids `role="switch"` / `role={'switch'}` in JSX/TSX and `.m-toggle-switch` / `[role="switch"]` selectors outside `:not([role="switch"])` and `primitives/Switch.tsx`.
  2. `visual/no-raw-select`: Forbids `<select` outside `primitives/Select.tsx`.
  3. `visual/no-primitive-css-override`: Forbids CSS rules targeting `.hf-apple-switch*`, `.m-toggle-switch*`, `.m-settings-scope-select`, `[data-atom="..."]`, `[role="switch"|"tablist"|"tab"]`, or `[data-tabs-glider]` (excluding `:not(...)`) outside canonical primitive definitions.
  4. `visual/no-primitive-color-override`: Full-scans `Switch`/`Select`/`Tabs*`/`CollectionFilterBar`/`BatchActionBar` suite globally and gates `Button`/`Badge`/`Input`/`Surface` on `addedLines` against passing surface/color utilities (`!?(?:[\w-]+:)*(?:bg|text|border)-...` limited to colors/surfaces — excluding typography/alignment and structural border-direction classes — and avoiding nested JSX callbacks like `renderValue`) or inline `style={{ backgroundColor/color/borderColor }}`.
  5. `visual/no-arbitrary-value` & `visual/fractional-spacing`: Promoted to **zero-debt blocking rules** on React/TSX class regions (`getClassRegions`, after fixing the sole existing `AddProviderDialog.tsx:560` hit).
  6. `arch/no-cross-feature-settings-import`: Zero-debt rule forbidding `components-react/{automation,conversation,status,inspector,learning}/` from importing `components-react/settings/` (matched across relative and alias paths), and forbidding `mobile/` from importing `SettingsGatewayScopeBar`, `SegmentedControl`, `ModelPicker`, or `SkillMarkdownView` from `settings/`.
  7. `visual/no-raw-input`: Zero-debt rule forbidding raw `<input` elements outside canonical `primitives/Input.tsx` (non-text `<input type="file|checkbox|radio|hidden">` remain exempt; `scripts/gates/.baseline.json` remains `{}`).

### Layer 3: Living Component Showcase (`Gallery.tsx`)
`packages/ui/src/components-react/gallery/Gallery.tsx` showcases `primitives/` + `patterns/` across dark/light themes and desktop/mobile densities.

### Layer 4: Automated Visual Preview (`scripts/preview/record-pr-preview.mjs`)
PR UI preview recordings cover Desktop Right Inspector (Automation, Artifacts, Status) and Mobile Automation/Settings, paired with automated DOM geometry assertions.

---

## 6. Component Lookup Table (For Quick Reference)

| UI Need | Mandatory Import | Forbidden Workaround |
| --- | --- | --- |
| On/Off Switch | `primitives/Switch` | `<button role="switch">`, `.m-toggle-switch`, CSS color overrides |
| Single Select Dropdown | `primitives/Select` (`variant="field" \| "ghost" \| "tinted"`) | Native `<select>`, raw class color overrides |
| Top/Category Tabs | `primitives/Tabs` / `patterns/FilterTabs` | `.m-inspector__seg-btn`, hand-coded pill/underline tab strips |
| Collection Filter + Reset | `patterns/CollectionFilterBar` | Second stacked `FilterTabs` / `.m-artifacts-chips` |
| Multi-Select & Batch Actions | `patterns/BatchActionBar` (`SelectionModeToggle`, `SelectionCheckBadge`, `BatchActionBar`, `MediaActionButtons`) | Per-screen `.m-artifacts-batch-*`, ad-hoc checkbox spans or unguarded download buttons |
| Text / Search Input | `primitives/Input` (`variant="field" \| "ghost"`) / `primitives/Textarea` | Raw text/search `<input>` / `<textarea>` |
| Action / Icon Button | `primitives/Button` (`density="desktop" \| "mobile"`) | Raw `<button>` for standard UI actions, `< 44px` mobile buttons |
| Right Sidebar Container | `patterns/RightInspectorShell` | Custom `40px`/`45px` headers, `rounded-card` outer shells, double borders |
| Empty / Error State | `patterns/EmptyState` | Ad-hoc centered `<div>` blocks |
| Multi-Gateway Switcher | `patterns/GatewaySwitcher` | Importing `SettingsGatewayScopeBar` outside `settings/` or raw `<Select>` |
| Bot / Profile Picker | `patterns/BotSelector` | `.flux-auto-profile-chip`, ad-hoc avatar pill loops, raw `<Select>` |
| Model Selector | `patterns/ModelSelector` | Hand-coded provider/model dropdowns or raw `<input>` search boxes |
| Modal / Bottom Sheet | `patterns/ModalShell` | Hand-rolled `<DialogContent>` header/body/footer padding or `.m-sheet-backdrop` |
