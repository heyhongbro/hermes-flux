# Flux Design System 2.0

桌面、手机和浏览器预览共用这一套规范。先找现成组件，缺少状态就扩展共享组件，最后接入真实页面。每项改动同时评审桌面和手机。

[查看设计评审与视觉稿归档](./previews/README.md)。下载整个目录后可离线打开 [预览首页](./previews/index.html)。

## 设计依据

按用户明确要求、Design 2.0 公共组件规范、页面设计稿的顺序处理冲突。页面设计稿决定具体流程、信息和布局。说明冲突和取舍，缺少依据时复用最接近的现有模式。

操作与状态先查[按钮与状态规范](./buttons.md)。普通描边按钮使用主题卡片底色。手机文字按钮仅在独占整行时使用 44px 高度，非全宽按钮单行高 32px，两者触控范围均至少 44×44px。

## 选组件

代码从 [packages/ui/src/components-react](../../packages/ui/src/components-react) 开始找。内部按文件导入，例如 `../primitives/Button.js`。业务模块不跨目录引用设置页私有组件。跨页面模式放在 `patterns/`，平台只处理导航、数据和设备能力。

| 场景 | 复用入口 |
| --- | --- |
| 操作、输入、开关 | Button、Input、Textarea、Select、Switch。短互斥选项用 SegmentedControl |
| 布局、列表、状态 | Surface、ListRow、Toolbar、Badge、Skeleton、EmptyState、ActivityIndicator |
| 切页、过滤、批量操作 | Tabs、FilterTabs、CollectionFilterBar、BatchActionBar |
| 弹层、菜单、提示 | Dialog、ModalShell、Menu、Tooltip。保证键盘可达、关闭后恢复焦点 |
| 设置 | SettingGroup、SettingRow、SettingsSectionHeading、SettingInset。关于页每项一行 |
| 网关、BOT、模型 | GatewayScope、GatewayResources、GatewaySwitcher、BotSelector、ModelSelector |
| 对话与检查器 | TurnSurface、TurnTrace、ThoughtBlock、ToolCallGroup、ToolOutput、RightInspectorShell |

## 视觉

- 仅深色和浅色。跟随系统只决定选哪一套。颜色改 [skins.ts](../../packages/ui/src/tokens/skins.ts)，执行 `node --experimental-strip-types scripts/design-audit/emit-skins.mjs`。首屏、页面、预览及 Portal 用相同颜色。旧偏好只在读取时转换。
- 宿主用 [fluxSurface](../../packages/ui/src/tokens/flux.ts)。背景按 background、sidebar、panel、card、popover 分层，正文用 foreground、secondary-foreground、muted-foreground。交互用 card-hover、card-active、ring，状态用 info、success、warning、destructive 并配文字或图标。
- 4px 网格，圆角用 inner、card、panel、window。字号用语义档位，正文桌面 13px、手机 15px。动效 120ms 或 180ms，遵守减少动态效果偏好。禁止写死主题颜色、私改原语外观、任意值和分数间距。
- 桌面常规操作高 32px。停靠检查器用 bg-card，顶部最多 40px 标题加 36px 工具栏。独立状态栏高 22px。手机传 `density="mobile"`，热区至少 44px，底部面板留出 `var(--m-bottom-inset)`。

## 多语言

用户可见文字、空态、错误、辅助名称和提示都用 `t(key, params)`，在 [对应词典](../../packages/ui/src/i18n/messages) 同时补齐简体中文和英文。用命名参数表达整句，保留用户输入、品牌、代码和远端原始诊断。切换语言后更新已挂载内容，保留输入、展开和滚动状态。允许长文案换行，截断内容须可查看全文。

## 提交前

1. 对照[页面规则](./flux-2.md)和[逐页清单](./flux-2-review.md)检查窄屏、明暗、中英文、键盘、触控、加载、空态与错误态。记录实际页面结果。
2. 按仓库工作流先写失败用例。运行 `npm run build:ui`、`node --test packages/ui/__tests__/flux-cutover.test.mjs`、`npm run gates:changed`，再按影响范围执行类型、覆盖率和真实网关测试。
3. 视觉修改运行 `npm run verify:flux-gallery`，共享组件修改还需运行 `npm run verify:gallery`。为变更场景补充实际渲染与交互断言。逐页对照设计稿检查截图，交付时列明证据位置和未验证项。
