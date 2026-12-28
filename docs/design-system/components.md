# Flux 2.0 公共组件速查表

> 单一组件入口目录（实现位于 [packages/ui/src/components-react](../../packages/ui/src/components-react)）。核心原则见 [README.md](./README.md)。

## 场景 → 唯一组件入口

| 场景 | 唯一入口 | 关键变体 / 密度约定 |
| --- | --- | --- |
| 操作按钮 | `primitives/Button` | 见下方 7 变体与双端密度矩阵；`outline` 统一 `bg-card` + `border` |
| 单行/多行输入 | `primitives/Input`、`Textarea`、`patterns/SearchField` | 透传 `density`；无框搜索用 `Input variant="ghost"` |
| 下拉 / 开关 / 分段 | `primitives/Select`、`Switch`、`patterns/SegmentedControl` | 短互斥用 `SegmentedControl`（选中 `info` 描边+浅底）；移动端传 `density="mobile"` |
| 状态徽标 / 加载 / 空态 | `primitives/Badge`、`Skeleton`、`ActivityIndicator`、`patterns/EmptyState` | 在线/就绪状态用 `Badge size="status"`；禁止零内距文字模拟徽标 |
| 切页 / 筛选 / 批量操作 | `primitives/Tabs`、`patterns/FilterTabs`、`CollectionFilterBar`、`BatchActionBar` | 跨页列表筛选与批选统一复用，禁止单页手搓 |
| 弹窗与底部抽屉 | `patterns/ModalShell`（基于 `primitives/Dialog`）、`primitives/Menu`、`Tooltip` | 桌面一律走 `ModalShell`；移动抽屉走无标题卡片式或有标题表单式 |
| 多网关与不可用守卫 | `patterns/GatewaySwitcher`、`GatewayScopeGuard` | 单有效网关隐身；不显示 URL/地址；离线/停用/鉴权异常走 `GatewayScopeGuard` |
| BOT / 模型 / 语言 | `patterns/BotSelector`、`ModelSelector`、`LanguagePicker` | 17 语言统一 `LanguagePicker`（桌面 3 列弹框 / 移动底部抽屉，禁用裸关闭按钮） |
| 停靠检查器与设置骨架 | `patterns/RightInspectorShell`、`settings/SettingGroup`、`SettingRow`、`SettingsSectionHeading` | 停靠检查器 `bg-card` + 最多 40px/36px 双顶栏；仅 `settings/` 与 `mobile/` 桥接使用设置行 |
| 对话过程与代码 | `conversation/ConversationTrace`、`ToolOutput`、`patterns/CodeBlock`、`primitives/Surface` | 思考与工具组独立折叠，跨增量更新保留展开态 |

## Button 7 种语义变体

| `variant` | 语义场景 | 视觉角色 |
| --- | --- | --- |
| `default` | 提交、保存、安装、确认绑定（每区通常仅一个主动作） | 主操作实底（浅色中性深灰 / 深色 `--primary`） |
| `outline` | 刷新、新建入口、重连、添加、对话框次操作 | `card` 实底 + `1px border`（`card-hover`/`card-active` 反馈） |
| `secondary` | 输入辅助（如填入协议前缀） | `secondary` 底色与弱描边，不与常规工具混用 |
| `ghost` | 返回、关闭、行内编辑、弱化次操作 | 静止透明，交互显底色 |
| `link` | 说明旁辅助入口 | 透明底 + `info` 前景，跳转保留链接语义 |
| `destructive` | 删除、移除等最终危险确认 | 危险色浅底与描边，文案须指明对象 |
| `ghost-destructive` | 行内移除、解绑等待确认入口 | 透明底 + 危险色前景，配文字/图标不可仅靠颜色 |

## Button 双端尺寸与密度矩阵

| 场景 | 参数组合 | 验收基线（默认字号） |
| --- | --- | --- |
| 桌面常规文字操作 | `size="action"` | 32px 高，13px 字号，左右内距 12px |
| 桌面紧凑工具行 | `size="xs"` | 28px 高，12px 字号，左右内距 8px |
| 移动独占整行主按钮 | `density="mobile" size="action" fullWidth` | 单行可见 44px，14px 字号，左右内距 16px |
| 移动并排确认 / 靠右操作 | `density="mobile" size="action"` | 单行可见 32px，14px 字号，触控热区 ≥44×44px |
| 移动行内工具 / 恢复操作 | `density="mobile" size="sm"` | 单行可见 32px，12px 字号，触控热区 ≥44×44px |
| 纯图标按钮 | `icon` / `icon-sm` / `icon-xs` + 显式 `density` | 桌面热区 ≥28×28px，移动 ≥44×44px，必带 `aria-label` |

> 约束：禁止业务页向 `Button` 传颜色类或内联色值覆写；移动按钮换行纵向留 16px 防热区重叠；空间不足时优先按钮组整体换行。
