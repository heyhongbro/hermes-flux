# Contributing to Hermes Flux

Thank you for your interest in **Hermes Flux**!

## Policy: Issues Only (No External Pull Requests)

**We do not accept direct Pull Requests from external contributors.** Only project collaborators can open and merge PRs.

### Why?

1. **Multi-layer quality & mutation gates**: Every change in `hermes-flux` must pass L0 static gates, L1 execution census, L2 unit/integration tests, L3 formal invariants & Playwright E2E, `>= 90%` incremental coverage, and Stryker mutation testing.
2. **Cross-repo protocol & security boundaries**: Hermes Flux coordinates across `hermes-flux`, `hermes-flux-relay-plugin`, and `flux-cloud-platform`, with strict desktop/mobile signing and zero-secret rules.
3. **AI-assisted internal pipeline**: Rather than spending maintainer bandwidth reviewing unverified external diffs, we channel all community input through **Issues** and land verified implementations through our internal pipeline.

## How to Contribute

Please open a **GitHub Issue** for any of the following:

- **Bug reports**: Include your OS/platform, app version, reproduction steps, and logs/screenshots.
- **Feature requests / UX feedback**: Describe the use case and expected behavior.
- **Proposed fixes (optional fork reference)**: If you have already prototyped a fix on your own fork, please open an Issue explaining the problem and link your fork branch or compare URL (e.g., `https://github.com/<your-user>/hermes-flux/compare/main...<your-branch>`).
  - If our team adopts your fix, we will re-verify and land it through our internal quality gates and credit you with `Co-authored-by:` in the commit.

---

# 贡献指南（仅接受 Issue，不接受外部 PR）

感谢关注 **Hermes Flux**！

本仓库**不直接接受外部 Pull Request**（仅限项目 Collaborator 创建与合并 PR），所有问题反馈与建议统一通过 **GitHub Issue** 提交：

1. **Bug 反馈**：请提供平台/系统版本、应用版本号、复现步骤与相关日志/截图。
2. **功能建议**：请描述具体使用场景与预期交互。
3. **如果你已在个人 Fork 中写好修复**：请先提交 **Issue** 说明问题，并在 Issue 中附上你的 Fork 分支对比链接。若方案被采纳，我们将通过内部全套质量门禁（L0–L4 与变异测试）验证后合入，并在 Commit 中通过 `Co-authored-by:` 保留你的署名。
