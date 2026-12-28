# DESIGN.md — Flux Design System 2.0

桌面、移动、浏览器预览共用。用户明确要求 > 本文与 `@hermes-flux/ui` 公共契约 > [页面稿](./docs/design-system/previews/README.md)。偏离须在评审中记录依据。
[包导出](./packages/ui/src/index.ts) · [原语](./packages/ui/src/components-react/primitives/index.ts) · [模式](./packages/ui/src/components-react/patterns/index.ts) · [Button](./packages/ui/src/components-react/primitives/Button.tsx)
[皮肤](./packages/ui/src/tokens/skins.ts) · [度量与 fluxSurface](./packages/ui/src/tokens/flux.ts) · [样式映射](./packages/ui/src/tailwind-entry.css) · [文案](./packages/ui/src/i18n/messages)

## 1. 组件与主题
- 业务交互只用 primitives，跨页结构只用 patterns。禁裸 `<button>`、`<input>`、`<select>`、`<textarea>` 及手写 `role="switch|dialog|menu"`。
- `components-react/` 内按文件导入（如 `../primitives/Button.js`），禁 barrel、跨业务域引用 `settings/`。缺能力扩展公共组件，禁私抄或只供 Gallery/测试使用。
- 仅深浅两套皮肤，系统偏好二选一，旧 ID 只在读取时归一。宿主、Portal、预览共用 `fluxSurface`，改色后运行 `node --experimental-strip-types scripts/design-audit/emit-skins.mjs` 同步首屏。
- 业务只用语义色、字阶、圆角、阴影与公共动效。禁覆写原语颜色或表面、硬编码视觉值、任意值工具类和小数间距。

## 2. 位置与动作
- 克制输出，每个元素与文字上屏前先问是否必须；每屏只留一个任务焦点，低频配置与诊断下钻，删掉非必要说明与装饰。返回、标题、工具区位置固定，加载、切页签和悬停不得挤动相邻操作。
- 每操作区至多一个主动作。常规主动作用 `default`，工具与次操作用 `outline`，横排按阅读方向次→主，竖排主在上、取消在下，RTL 镜像。
- 可逆低风险操作提供撤销或回退。高危、破坏性或不可逆操作入口与常用项分组隔开，二次确认写明动作及对象，用 `destructive`，禁止默认聚焦或回车误触。
- 桌面正文 13px，常规 `size="action"` 32px，紧凑 `xs` 28px。停靠 `RightInspectorShell` 用 `bg-card`，顶部最多 40px 标题栏 + 36px 工具栏，无独立状态栏。
- 移动传 `density="mobile"`，正文默认 15px。交互热区 ≥44×44px 且互不重叠，关键操作禁止只在 hover 出现。
- 移动文字按钮仅整行主操作用 `fullWidth`，单行可见高 44px，行内或并排 32px，换行可增高。底部操作留 `var(--m-bottom-inset)`，软键盘弹起仍可达。

## 3. 对齐、留白与排版
- 同列标题、正文、列表文本共起线，同排文字共基线，图标可见轮廓对齐文字行垂直中心。宽屏单列长文设具名最大宽度，单列流程用 `max-w-flow`。
- 留足留白与呼吸感，宁可舒展不拥挤；走 4px 网格，同轴内容内距 < 项间距 < 区间距，控件内部与热区沿用原语。禁靠重复分隔线或套卡分组。
- 紧贴且等距的内外圆角按外半径 = 内半径 + 边沿间距配对（如 `rounded-panel` 包 `rounded-inner` 留一格）；无匹配档时移除多余框层。
- 每屏内容区最多标题、正文、辅助三层。按语义取字号与行高，中英文混排、放大及换行后不碰行、不裁字。
- 界面用 `font-ui`，仅代码、ID、路径用 `font-code`。动态计数、时间戳和指标用 `tabular-nums`，按展示上限预留列宽，数列末端对齐。
- 17 语种界面文案与可访问名称走 `t()`，整句用命名参数。保留用户输入、品牌、代码和远端原始诊断。关键语义不截断，摘要可展开看全文。

## 4. 色彩与层次
- 用 `foreground`、`secondary-foreground`、`muted-foreground` 区分主次与辅助。遵循 90/9/1 的主次关系（中性面、次层、重点），按用途验收，强调只标主动作、焦点、选中、链接或语义状态，禁装饰性强调。
- 平铺无投影，浮层用公共阴影。暗色用表面亮度差，浅色同色浮层用边线与阴影分层。装饰发丝线和 `faint` 不独担信息。
- 深浅主题按实际合成色验收。按 WCAG AA，常规文字 ≥4.5∶1，大字及识别控件、状态和焦点所需的图形线索 ≥3∶1。状态另有文字或可区分图标及可访问名称。

## 5. 反馈与连续性
- 操作后 ≤100ms 开始反馈。悬停、按下、键盘焦点可分辨，焦点环无遮挡。提交中防重复，长耗时与流式任务显示进度并提供取消或中断入口。
- 微交互用 120–180ms 公共节奏（`--duration-fast` / `--duration-normal`）。抽屉沿底边、弹框守原位，退场沿原路。减少动效时取消非必要运动。
- `Skeleton` 对齐加载后布局，图标、读数、忙碌态预留空间。加载完成、数字进位、状态切换不得造成非预期位移。
- 空态用 `EmptyState` 指向下一步。校验就地提示，单项故障局部降级，用业务语言说明原因与恢复动作，禁只报错误码。
- 切换语言即时更新已挂载视图。同一上下文切页返回、换语言、切筛选或提交失败后保留输入、展开项和滚动位置。切换网关时按目标隔离草稿。

## 6. 弹层与作用域
- 桌面弹框只用 `ModalShell`，最多一层子确认。焦点限于当前层，Esc 仅退一层，关闭后归还触发点。
- 移动底部抽屉只准以下两态，严禁抽屉套抽屉。复杂流程进全屏子页，系统返回逐层退出。
  1. 选单用顶部抓手、无可见标题、无 ×、分组圆角卡片和统一选中标记，保留读屏名称。适用于模型、审批、网关与操作选单。
  2. 输入、筛选、二次确认用顶部抓手、可见标题与底部安全区主次操作。由选单进入时先关闭选单。
- 多网关只用 `GatewaySwitcher` + `GatewayScopeGuard`，替代 `GatewayScope` / `GatewayResources`。单一有效网关隐藏切换器，不可用目标由守卫拦截。
- 切换器触发区、选项及提示禁露地址、主机或 URL。桌面常规入口 ≥32px（至少 `sm`），选项上下留足间距（≥8px），移动选项高 ≥44px。
- 选中目标可辨，模型复用 `ModelSelector`。写入显式绑定 `gatewayId`，异步读写捕获发起目标，丢弃过期回写。

## 7. 交付裁决
- 提交前通过 `npm run build:ui`、`node --test packages/ui/__tests__/flux-cutover.test.mjs`、`npm run gates`（静态规则见 [quality-gates.md](./docs/quality-gates.md)）、`npm run verify:flux-gallery`，改共享组件加跑 `npm run verify:gallery`。
- 代码 Review 通过后、交付用户前，必须由独立只读子 Agent 对照本文与 `@hermes-flux/ui` 实时导出执行代码 + 渲染双视角盲审，不采信作者自评。
- 覆盖变更主屏、页签、详情与弹层，检查深浅色、窄屏、中英长文案、放大和加载空错态。交互与时序查运行证据。逐项给 PASS/FAIL 并附源码行、截图或记录，缺证或任一 FAIL 不交付。
