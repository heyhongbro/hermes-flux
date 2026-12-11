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
- **Gate status**: `logged` | `promoted to AGENTS.md` | `automated in scripts/gates/`
```

---

## Active Lessons

### 2026-12-11 — Cross-Platform Release Version & Native Fallback Discipline
- **Area**: `packages/mobile/android/app/build.gradle`, `packages/mobile/ios/App/App.xcodeproj/project.pbxproj`, `scripts/release/release-manifests.mjs`
- **What went wrong**: Version mismatches across monorepo manifests and silent `'0.1.0'` fallbacks in native Android builds caused release artifacts to drift.
- **Root cause**: Native build files resolved relative paths differently from Node scripts without failing fast.
- **Prevention rule**: Always run `node scripts/release/release-manifests.mjs --verify-version-only --tag=vX.Y.Z` before tagging, and fail loudly (`GradleException`) instead of using silent version fallbacks.
- **Gate status**: `promoted to AGENTS.md`
