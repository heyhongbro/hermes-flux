## Summary

<!-- Describe what changed and why. -->

## 1. Feature Change Enumeration & Feature Tree Update

- [ ] Enumerated all added, modified, and transitively impacted features before coding
- [ ] Updated `docs/feature-trees/` recursively down to leaf controls/states (Desktop + Mobile)
- Feature tree doc(s) updated: <!-- e.g. docs/feature-trees/composer-and-approvals.md -->

## 2. Dual Sub-Agent Test Case Review (Pre-Implementation)

- [ ] **Reviewer 1 (Exhaustiveness & Coverage)**: Confirmed Feature Tree is exhausted and 100% covered with zero omissions
- [ ] **Reviewer 2 (Anti-False-Green & Real Middleware)**: Confirmed every test fails on real breakage, uses real Gateway/middleware where applicable, and has zero silent skips

## 3. Red-to-Green Proof & CI Solidification

<!-- Show the real test/reproduction that failed BEFORE implementation/fix and passes AFTER, plus the GitHub Action job enforcing it. -->

- Before (Red):
- After (Green):
- Solidified in GitHub Action(s):

## 4. Dual Sub-Agent Code & Alignment Review (Post-Implementation)

- [ ] **Reviewer 1 (Code Quality & Architecture)**: Confirmed layering, typing, design system, error handling, and zero dead/redundant code
- [ ] **Reviewer 2 (Requirement & Feature Tree Alignment)**: Confirmed 100% match with requirements, zero omissions, zero redundant behavior, zero logic errors

## 5. Verification & All GitHub Actions Green

- [ ] `npm run gates:changed` & `npm run gates:ci`
- [ ] `npm run typecheck` & `npm run build` & `npm run build:mobile:assets`
- [ ] Targeted `node --test ...` / `npm run coverage:new`
- [ ] Real E2E verified (`playwright-l3`, `real-hermes-gateway-l3`, OS shells)
- [ ] All GitHub Actions green
