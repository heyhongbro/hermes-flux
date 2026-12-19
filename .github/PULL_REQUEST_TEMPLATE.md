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
- [ ] Relevant CI / E2E green

## Rule Proof (`dev-rules.md`)

- **1. Talk is cheap. Prove it works. (`T0`–`T2` required / `T3` N/A)**:
  - Before (Red) / Minimal Proof:
  - After (Green):
  <!-- Flux P3.1 spacing · General group and shared gutter assertions 94/96 → 96/96. Chromium 1440×900 group gap 20 → 32px, row spacing 8 → 20px. -->
  <!-- Flux P3.1 · general-settings-shared.test.mjs 1/8 → 8/8. Dialog surface default and opt-in 8/9 → 9/9. Search by visible headings 9/10 → 10/10. -->
  <!-- Flux P0–P2 · flux-design-system.test.mjs 0/6 → 6/6. Chromium 390px tool action truncated → 1360/390/320px PASS via npm run verify:flux-gallery. -->
- **2. Avoid bug again. (`T0`–`T1` required / `T2` as needed / `T3` N/A)**: <!-- Unit / E2E / CI action solidified -->
- **3. Cross review (`T0`–`T1` required / `T2`–`T3` N/A)**: <!-- Dual full-context review completed -->
- **Feature Tree (`T0` full / `T1` incremental / `T2`–`T3` N/A)**: <!-- docs/feature-trees/... -->
