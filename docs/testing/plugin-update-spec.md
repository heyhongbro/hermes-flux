# 测试设计与反假绿校验规范：客户端插件版本提醒与原生网关更新（v2）

> 对应功能树：[`docs/feature-trees/plugin-update.md`](../feature-trees/plugin-update.md)。
> 执行规则：`flux-cloud-platform/.agents/rules/dev-rules.md`（先红后绿、最小粒度实测、全内容交叉评审）与 `hermes-flux/AGENTS.md`（零 `setTimeout` 盲等、零静默跳过、`>= 90%` 新代码覆盖率）。

---

## 一、测试分层与真实中间件矩阵

| 层级 | 测试文件 | 覆盖目标（Feature Tree 叶子） | 真实中间件 / 关键防假绿校验 |
| :--- | :--- | :--- | :--- |
| L2 Core | `packages/core/__tests__/gateway/plugin-update.test.mjs` | `FT-PU-DISC-01..05`, `FT-PU-EXEC-05` | 纯函数覆盖 SemVer/40-SHA 无 `v` 前缀格式化、`git`/`catalog`/`manual`/`self_cloned`/`pinned`/`needs_fixing`/`min_hermes`/`legacy` 全来源推导、CLI 迁移命令、混合 Direct+Relay 汇总、`latest.json` 兜底及 `LONG_RUNNING_METHOD_TIMEOUT_MS['plugins.manage'] === 120_000` |
| L2 Desktop Service & IPC | `packages/desktop/__tests__/unit/plugin-update-service.test.mjs` | `FT-PU-DISC-01..06`, `FT-PU-EXEC-01..06` | Fake-timer + 受控 RPC/REST 桩验证：无插件直连**零次**调 `check`、30m TTL 单飞锁、`consent_required`/`scan_caution`/`scan_blocked`、Relay 断线重连 120s 等候、Direct 不等 WS 断开直接多路轮询重启状态、`401` 优雅降级 `restart_manual_required`、`ipc.ts` 非幂等 `POST`/`noRetry: true` 零重放、`GET` 允许重试、资源销毁清理定时器 |
| L2 Mobile Bridge | `packages/mobile/__tests__/unit/plugin-update-mobile-bridge.test.mjs` | `FT-PU-EXEC-05` | 校验 `capacitor-bridge.ts` `httpProxy` 对 `POST`/`noRetry: true` **禁止重放**、`GET` 仍重连重试，并校验非 2xx JSON `{ detail }` 提取与 Desktop 一致 |
| L2 UI & Design System | `packages/ui/__tests__/plugin-update-ui.test.mjs` | `FT-PU-UI-01..05` | 断言 **`GatewayPluginUpdateCard.tsx` 不存在**；验证 `GatewayManageSubpage` 仅通过 `SettingSection` + `SettingsSectionHeading` + `SettingRow` + `InlineStrip` + `ModalShell` + `Button size="xs"`（无 `density="mobile"`）+ `Badge` 渲染；Direct+Relay 均触发更新区与 `SettingsModal.jumpToEntry`；断言 `mobile-shell.css` 使用 `::after { inset: -6px }` 与 `.flux-floating-toast` L3 令牌规则 |
| L3 Playwright Desktop | `e2e/l3/18-desktop-plugin-update.spec.mjs` | `FT-PU-DISC-01,04,05,06`, `FT-PU-EXEC-01..06`, `FT-PU-UI-01..04` | 真实浏览器渲染 Desktop 壳 + Mock Hermes Gateway (`plugins.manage` + `/api/gateway/restart` + `/api/actions/gateway-restart/status` + `/api/status`)：校验直连与中继双链路提醒、一键更新->条件重启->版本刷新、`consent_required`/`manual` 分支、按钮实际高度 `<= 32px`、`plugins.manage` 原生零 Control Plane 调用、`.flux-floating-toast` `borderRadius === '12px'` 且宽 `> 200px` |
| L3 Playwright Mobile | `e2e/l3/18b-mobile-plugin-update.spec.mjs` | `FT-PU-DISC-01,05,06`, `FT-PU-EXEC-01..06`, `FT-PU-UI-01..04` | `390×844` 真浏览器视口 (`?shell=mobile`)：校验 Home 齿轮 dot、Settings 网关行徽标、列表/详情更新交互、按钮视觉高度 `<= 36px`（`32px`）且 `getComputedStyle(btn, '::after')` 触控热区等效 `>= 44px`、`.flux-floating-toast` 圆角 `12px`、宽度 `> 200px`、多行左对齐无溢出 |
| L3 Real Docker Hermes | `docker run ... nousresearch/hermes-agent:stable` | `FT-PU-EXEC-01,05,06` | 真实 Hermes Gateway 进程 + Bare Git origin 升级 (`hermes-flux-relay`)：验证真实 `plugins.manage { action: "list" | "check" | "update" }` + `POST /api/gateway/restart` + `GET /api/actions/gateway-restart/status` + `/api/status` 收敛为 `connected` |

---

## 二、反假绿与防退化守门条款

1. **禁止 Control Plane 越权路径**：测试必须显式断言在触发 `updateGatewayPlugin` 期间，Control Plane（`/v1/*`）请求增量严格为 `0`。
2. **禁止直连无插件噪声探测**：Direct 网关 `list` 不含 `hermes-flux-relay` 时，`plugins.manage check` 与 `latest.json` 请求计数必须为 `0`。
3. **禁止非幂等 POST 重放**：当 `POST /api/gateway/restart` 遇到 Relay 断线/4011/4012 时，`fetch` 调用次数严格为 `1`（绝不重放第二次），防止网关被二次重启。
4. **禁止样式假大空回归**：Playwright 实测断言按钮实际渲染矩形与 `::after` 伪元素扩展、`borderRadius`、`.flux-floating-toast` 宽高与文本换行对齐，零 `test.skip()`，CI `FLUX_L3_MAX_SKIPPED=0`。
