## Summary

<!-- Describe what changed and why. -->

## Change Tier (`dev-rules.md`)

- [ ] `T0` (核心/高危：安全权限、核心主链路/状态机、数据一致性、公共协议契约、计费敏感、大型重构、P0/P1 故障)
- [ ] `T1` (重要/跨模块：跨模块或跨端中等新功能/增强、核心交互缺陷、对外接口/公共能力变更)
- [ ] `T2` (轻量/局部：单模块/局部组件小功能、独立工具函数、非核心常规缺陷、局部重构)
- [ ] `T3` (微改/非功能：文档、注释、文案/i18n、纯样式微调、配置/模板整理、typo)
- Tier rationale: <!-- One-line reason -->

## Verification

- [ ] `npm run gates:changed` (and `typecheck` / `build` / targeted tests as applicable)
- [ ] `npm run coverage:new` (when executable TS lines changed)
- [ ] **UI Review** *(when touching UI/styles/i18n)*: `npm run ui:preview -- --changed` green + independent read-only subagent blind review `PASS` (DS2 compliance, no wheel reinvention, L1–L4 screenshots & code-vs-render parity)
- [ ] Relevant CI / E2E green

## Rule Proof (`dev-rules.md`)

- **1. Talk is cheap. Prove it works. (`T0`–`T2` required / `T3` N/A)**:
  - Before (Red) / Minimal Proof:
  - After (Green):
  <!-- Flux mobile-responsive (null settings on first render) and settings-flat-layout (missing provider hover) failed in the scoped gate. Null-safe gateway comparison and interactive Surface restored both contracts, 14/14 passed. -->
  <!-- Gateway mobile V2 · Missing address page and pairing commands 5/7. Three late-result and merged-identity cases failed before the fix, then all 17 targeted controller/layout cases passed. L3 06 reproduced scroll interception of Back and verifies address → details → list. -->
  <!-- Flux native shell · Electron and Android expected retired locale copy. Both locale assertions pass on the built zh/en previews. Repacked mobile CDP failed the retired empty-state selector and missing wizard card. Restored the shared form surface and exercised real list taps, detail identity and return. npm run test:mobile:cdp passed 1/1. -->
  <!-- Desktop About · update-panel 6/7 and desktop 11A failed with protocol sharing the platform row. Shared SettingInset → 7/7 and 11A passed, including row alignment and reachable updates at 1440×900 and 1024×600. -->
  <!-- Mobile geometry · 390px create-project form measured at x=32..394 during its 18px entrance. Wait for the real element animation to finish before the same overflow assertions. Five consecutive passes without retry. -->
  <!-- Flux Relay workspace · A registered offline Relay rendered the direct form. Added initial mount, transition, no owner and disabled peer cases, red → 29/29 renderer tests. L3 02/09B/10B failed 4/9 with only the focused-slot fix. After handling pool-before-selection and filtering disabled slots, 9/9 passed without retries. -->
  <!-- Android OS locale · CI timed out waiting for retired .m-settings-lang-pills. The shared language selector in WebView exposes two options with English active. Verified the explicit zh action and zh-CN document locale in mobile Chromium. Native restart checks retained. -->
  <!-- Flux 2.0 L3 · Mobile plugin update 18bA failed the old ≤36px pseudo-element assumption. The mobile Button renders at 44px. Edge hit-testing, width and complete update flow passed (1/1). -->
  <!-- Flux 2.0 L3 · 11A and 19bA timed out querying removed skins and labels → 2/2 passed with the exact two-theme count, selected theme ID, live reading size and accessible radio names. -->
  <!-- Flux 2.0 L3 · 01-onboarding-and-ui still expected the legacy dark CTA RGB pair. Chromium matched both 2.0 primary tokens. Exact RGB and shared-button parity verified on rerun of 01 + 06 (5 passed, 2 platform skips). -->
  <!-- Flux P3.4–P6 · 7 initial workspace failures plus 2 and 3 follow-up regressions → targeted checks green. Streaming disclosure 6/7 → 7/7. Cross-row desktop and phone merge 2 failing CDP scenarios → both passing. Mobile BOT chat 32px → 44px. Desktop 1024px chat with both rails 245px → 320px. Desktop and mobile CDP 13 passed, 0 skipped. -->
  <!-- Flux P3.2 · appearance-settings-shared 0/7 → 7/7, keyboard + system font localization 8/9 → 9/9. Font writes 0/2 → 2/2 with partial storage failure. Desktop and mobile CDP 2/2. -->
  <!-- Flux P3.3 · gateway-settings-layout 0/4 → 4/4, mobile password controls and long endpoints 4/6 → 6/6. Settings / onboarding 238 passed. Desktop settings and mobile bridge CDP 2/2. -->
  <!-- Flux P3.1 spacing · General group and shared gutter assertions 94/96 → 96/96. Chromium 1440×900 group gap 20 → 32px, row spacing 8 → 20px. -->
  <!-- Flux P3.1 · general-settings-shared.test.mjs 1/8 → 8/8. Dialog surface default and opt-in 8/9 → 9/9. Search by visible headings 9/10 → 10/10. -->
  <!-- Flux 2.0 language CDP · Linux reported Search instead of the assumed Chinese startup label (82/83). With the browser preference checked first, the local settings suite passed 1/1, including zh → en → zh on the same search field. -->
  <!-- Flux settings journeys · Seven initial UI failures in flux-settings-journeys and desktop-bot-studio, plus four focused failures for switching while saving, stale probe results, model navigation and SOUL preview. Two follow-up cases reproduced deferred chat navigation and a missing wizard confirmation. See desktop-bot-studio and multi-gateway-stage2-settings for the regression checks. Two independent reviews covered gateway scope, stale responses and both platforms. -->
  <!-- Flux 2.0 cutover · 6 initial failures (palette, CSS, legacy form and i18n) → passing. Locale-only stream updates, gateway feedback, retired exports, shared controls, gauge, mobile login density, highlighter and image failures reproduced separately. Initial theme before styles 0/1 → 1/1. Stale task handler removed, renderer submission verified via composer. See flux-cutover, gateway-onboarding-flow, conversationPush, interactive-stage-ui and imagePreprocessor tests. -->
  <!-- Flux P0–P2 · flux-design-system.test.mjs 0/6 → 6/6. Chromium 390px tool action truncated → 1360/390/320px PASS via npm run verify:flux-gallery. -->
- **2. Avoid bug again. (`T0`–`T1` required / `T2` as needed / `T3` N/A)**: <!-- Unit / E2E / CI action solidified -->
- **3. Cross review (`T0`–`T1` required / `T2`–`T3` N/A)**: <!-- Dual full-context review completed -->
- **Feature Tree (`T0` full / `T1` incremental / `T2`–`T3` N/A)**: <!-- docs/feature-trees/... -->
