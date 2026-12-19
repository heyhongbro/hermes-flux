# Flux Design System 2.0 · P0–P6

2.0 的主题只有深色和浅色。组件的唯一实现继续放在 packages/ui，预览入口只负责样例和操作，不挂载正式页面。老版本的主题偏好、网关选择、历史会话和移动端跟随系统行为保持原状。

## 预览

先完成仓库依赖和核心包构建，安装 Playwright Chromium 后运行 `npm run verify:flux-gallery`。生成的 `artifacts/gallery/Flux-DS2-Gallery.html` 可离线打开。此命令使用实际 Tailwind 入口和 React 源码，附带浏览器断言。原有 `npm run verify:gallery` 保留现有组件回归用途。

- 在「多网关」依次点两个同名 BOT，检查资源键和当前会话，再切换定时任务。确认模型、定时任务和已打开会话互不影响。下拉中 Studio 离线，Dev 连接中，Edge 认证失败，Home 已停用。
- 在「对话过程」展开思考和失败调用，查看参数、输出和退出码。点「单次调用」后展开读取，再点「追加调用」「调换顺序」。原调用继续展开。换步骤、轮次、会话或来源应清除相应展开状态。
- 在「基础组件」切明暗、输入无匹配关键词、清空、切开关和选字体。右上角切换平台密度。窄窗口默认移动端，移动端选择器在当前浏览器视口底部打开。
- 预览使用本地数据，错误及运行状态可重复展示，不触发真实命令、网关连接、登录或写入。

## P0 · 组件清单与收口点

| 现有实现 | 2.0 公共入口 | 迁移安排 |
| --- | --- | --- |
| skins.ts、各宿主的视觉变量 | tokens/flux.ts 的 FLUX_THEMES、fluxMetrics | 以原有槽位名映射两套色值。宿主迁移时按旧皮肤的 variant 选择明暗，保留已存 ID。 |
| React 基础组件 | primitives/ 下的 Button、Badge、Switch、Input、Select、Textarea、Tabs、Dialog、Menu、Tooltip、Surface、ListRow、Toolbar、Skeleton、Stat、ActivityIndicator、ReasoningDepthBar | 复用现有实现。新增预览重点覆盖表单和列表，其他沿用原 Gallery 和专项用例。 |
| 移动端与桌面端管理入口 | patterns/GatewayScope、GatewaySwitcher、SegmentedControl、GatewayResources | 汇总与单网关分开，切换目标和连接启停是两个动作。旧 GatewayScopeGuard 保留原有重连和重新授权流程。 |
| 列表与检查面板 | BotSelector、ModelSelector、FilterTabs、EmptyState、RightInspectorShell、CollectionFilterBar、BatchActionBar、ModalShell | 接入时仅传置入位置、密度和业务数据。继续限制 40px 标题与 36px 工具条。 |
| StreamRow、ToolCapsule、ToolOutput、CompactTraceCapsule | ConversationTrace、ThoughtBlock、ToolCallGroup，复用分类、输出解析和 StreamRow | 组件预览使用快照。正式对话接入 TurnTrace 和 TurnSurface，保留原有流式 DOM 锚点。 |
| 设置项与手机子页 | SettingGroup、SettingRow 及通用表单原语 | P3.1 已统一四个会话偏好和标签热区。保留桌面导航与移动返回栈。 |

## P1 · 视觉契约

- 在最外层主题宿主同时应用 FLUX_THEMES[appearance] 的 CSS 变量和 fluxMetrics(density)，跳过 badge-palette 元数据。弹层的 Portal 必须继承同一个根，避免在局部面板只换一半颜色。字族来自现有字体偏好。
- 基础面、侧栏、内容、交互、弹层使用 background、sidebar、card、card-hover / card-active、popover。文字按 foreground、secondary-foreground、muted-foreground 分级。info 表示当前位置或执行中，success、warning、destructive 表达业务状态。状态需附带文字或图标。
- 4px 网格，内圆角 4px、控件 6px、面板 8px、弹窗 12px。正文桌面 13px、移动 15px，标准控件 32px 与 44px。小型开关和分段控件扩大热区，不能遮挡旁边的按钮。动效采用 120ms 和 180ms 两档，预览尊重减少动态效果的系统偏好。

## P2 · 网关选择规则

| 业务要求 | 调用方式 | 数据责任 |
| --- | --- | --- |
| 本机通用、语言、主题 | 无网关组件 | 不监听当前网关 |
| 所有智能体、会话搜索、项目索引 | GatewayResources | 传入已排序的 resources 和 gateways。id 为网关内稳定资源键，必要时包含 profile、channel 等维度。onOpen 收到原始对象，使用 gatewayId 和 id 一起定位。 |
| 新建操作、自动化、项目管理、模型与 BOT 配置 | GatewayScope mode="selected" | 父层按页面保存 selectedGatewayId，onSelectGateway 接收目标 ID。children 只接收已连接且启用的明确目标。异步读写捕获该 ID，旧请求不得覆盖新网关。 |
| 已绑定会话的工具与审批操作 | GatewayScope mode="bound" | 由会话提供 selectedGatewayId，只读显示来源。历史正文留在可操作区域以外，断线仍能查看缓存。 |

只有一个有效网关且已明确选择时隐藏切换。两项短名可使用 presentation="segments"，其余由桌面菜单或移动抽屉选择。失效选择需显式重选。同名的临时编号按网关 ID 排序生成，只是展示辅助，不能持久化为业务键。无效、重复的 ID 不参与选择，不影响其他健康来源。连接恢复由原有连接管理入口负责。

## P2 · 会话过程契约

按顺序传入 steps。身份使用 gatewayId、sessionId、turnId、step.id、tool.id，步骤和调用 ID 在各自作用域内唯一。新数据使用不可变快照，不能用数组下标代替 ID。steps 可包含多段思考、混合状态工具、纯工具或空步骤。只显示后端明确供用户查看的思考摘要，调用方在传入前完成敏感信息处理。

折叠态显示运行数与失败数，非零退出码计入失败。标记 redacted 的原始参数、输出和发现项不渲染。展开内容沿用 ToolOutput 处理文本、差异、文件、搜索结果、字段和错误。移动端目标和状态下沉到第二行。切换主题或重排不重置已展开的调用。

## P3.1 · 设置中心共用规范

「设置 → 通用」是首个接入 2.0 的正式页面。各页共享间距、标题与分组组件，同时评审桌面和移动端。组件预览用于查状态，最终以客户端页面为准。

### 组件选用

- 先检查 [通用面板](../../packages/ui/src/components-react/settings/GeneralSettingsPanel.tsx) 和 [设置行](../../packages/ui/src/components-react/settings/SettingRow.tsx)。同一偏好由一个面板读取快照并处理操作，宿主只负责导航、数据和平台能力。通过 `density` 选择桌面或移动布局。
- 相关设置行放在 `SettingGroup` 内，共用 `SettingsSectionHeading` 和 `SettingInset`。单项使用 `SettingRow`，标签、说明、右侧控件各有固定位置。标题右侧带操作时用 `SettingSection` 和标题的 `action`。已有分组负责留白，行内不再叠加首尾内距、背景或分割线。
- 布尔项用 `Switch`，互斥的少量短选项用 `SegmentedControl`，长列表用 `Select`。标签和开关触发同一个回调，每次只写当前字段。只读状态同步禁用两处入口。移动端保留 44px 热区、返回栈和底部安全区。
- 设置项保留稳定的 `data-settings-anchor`。搜索结果、控件可访问名称和页面标题使用同一翻译键，改名后用 `aliasKey` 保留旧搜索词。无权限或不可用的项目与搜索结果保持一致。
- 通过 `fluxSurface(theme, density)` 为已迁移区域提供明暗色与尺寸。视觉修正优先在共享组件和令牌中完成，禁止在业务页覆盖原语颜色或复制一套移动控件。连接范围按上方 P2 表格选择。

### 桌面间距

窗口高度与宽度独立计算。纵向间距按视口高度选择，表中行距为相邻设置行之间的净留白。

| 窗口高度 | 分组间 | 标题到首行 | 相邻行间 |
| --- | ---: | ---: | ---: |
| 低于 860px | 24px | 12px | 16px |
| 860–999px | 32px | 16px | 20px |
| 1000px 及以上 | 40px | 16px | 24px |

内容区左右内距默认 24px，宽度达到 1280px 时为 32px，达到 1536px 时为 40px。标题和正文左缘对齐。保留弹窗自适应尺寸，小窗口允许正文滚动，末行和键盘焦点应完整可见。桌面高度分档不应用于手机。

### 下一页的验收顺序

1. 先记录旧版入口、能力差异、搜索锚点、读写范围及缺省状态，更新[功能树](../feature-trees/flux-design-system.md)。新增公共能力时同步维护组件清单和测试。
2. 用同一组数据分别检查明暗、中文与英文。桌面覆盖 1280×800、1440×900、1600×1000，另用 1024×720 检查滚动，1536×800 检查宽矮窗口。移动端覆盖 390px 与 320px，验证触控、返回和长文换行。
3. 验证搜索跳转、标签点击、键盘操作、保存后重新进入及受影响的业务页面。检查相邻分类的间距与配色。运行相关 UI 单测、构建和增量门禁，共享组件变更再运行 `npm run verify:flux-gallery`。
4. 交付同尺寸前后对照和可操作的本地构建，记录用户确认的调整。评审后再进入下一个页面。

## P3.2 · 外观页

- 双端共用 [AppearanceSettingsPanel](../../packages/ui/src/components-react/settings/AppearanceSettingsPanel.tsx)。主题和动效都用带预览的单选组，选中项可通过 Tab 进入，用方向键和 Home、End 切换。缩略图使用实际主题色，动画直接复用 ActivityIndicator。
- 桌面只展示深色和浅色，主动选择后写入 obsidian-gold 或 jade-white。已有皮肤按明暗回显，打开设置不改写。手机的跟随系统是选择规则，仍使用相同两套色板。
- 字体和字号预览读取实际阅读区与代码字体令牌。字体下拉通过 menuTheme 让 Portal 菜单继承外观页主题。写入时保留另外两个字段，关闭和刷新后应能恢复。手机仅选择字号。
- 2.0 设置页复用 settingsStack、settingSectionGap 与 SettingGroup。宽窗口并排展示三种动画，窄窗口和手机改为纵向排列，保留名称、说明和选中标记。

## 退出条件

组件层可在本地验证。正式页面接入还需要真实网关隔离、审批、流式补丁与 React 交接、原生返回和软键盘测试。每批核对旧引用、更新组件消费登记和基线截图，移除无消费者的重复实现。验收树见 [功能树](../feature-trees/flux-design-system.md)。

## P3.3 · 网关页

- 网关管理页直接列出合并后的全部实例。标题旁显示实际数量，右侧放添加操作；云端账号排在列表与空态之前。搜索沿用 cloud-account 锚点。只有需要目标实例的页面才引入 GatewaySwitcher。
- 列表、添加和管理共用 settingsStack。SettingSection 和 SettingsSectionHeading 控制分区，settingRowsGap 只在桌面随高度增加间距。移动端网关行保留 16px 间距。
- 行主体打开管理，开关独立控制对应实例。无回调、连接中及切换过程中禁用。状态同时显示文案与颜色，手机保留管理箭头，多地址操作在地址下方。按钮、输入框、显隐按钮和分段选择在手机上保留至少 44px 热区。
- 验收包含同名不同 ID、合并的直连和 Relay、单实例与空列表、云端账号各状态，以及 320px 英文双地址表单。使用本地样例验证启停以外的页面跳转，启停和移除在隔离测试中验证。

## P3.4 · BOT、提供方与其余设置

- 桌面 SettingsModal 和手机 MobileSettingsPage 负责导航与返回，标题和区域间距由 SettingsSectionHeading、SettingGroup、SettingRow 与 settingsStack 统一。菜单可扁平展示，含输入框的编辑表单保留页面、卡片、输入三层对比。
- BotGalleryView 用容器宽度决定模型信息是否换行。主名称、标识、来源与模型分开显示。ProvidersAdminPanel 使用同一资源图标容器和 BotAvatarToggle。手机直接进入对话使用 Button 的 mobile 密度。
- 选择器只影响本页目标。跨网关列表必须携带真实来源与资源键，未加载的实例仅保留管理入口。

## P4–P5 · 页面框架和检查器

- 主题根由 renderCoordinator 按明暗和平台应用 fluxSurface，切换时同步 CSS 变量与 data-theme。新增页面消费语义令牌和密度，禁止重新定义局部调色板。
- GroupedLeftRail 和 MobileHomeScreen 共享字号、状态和信息优先级，移动端保留独立返回路径。桌面当前项需要颜色以外的形状标记。
- 停靠面板沿用 RightInspectorShell，标题和工具区分别为 40px 与 36px。定时任务通过 FilterTabs 切换任务与蓝图，操作区保留摘要。双栏同时打开时对整个检查器计算可用宽度，避免垂直工具栏额外侵占中栏。
- 列表和预览共用文件类型、状态、空态与动作入口。移动端按 mobile 密度与安全区排版，避免把桌面两栏压进一屏。

## P6 · 对话、输入和交接

- TurnTrace 组织桌面过程，CompactTraceCapsule 承载移动轨迹，底层复用 StreamRow 与 ToolCapsule。空的流式锚点必须留在 DOM，且不产生可见间距。
- 流式更新由 replaceToolMarkup 按调用 ID 恢复详情。收口前由 TurnSurface 在 React 变更节点前读取本轮状态，合并到其他消息后仍可恢复。不得跨回合缓存，也不能将自动开合误当作手动选择。
- 代码横向滚动限定在代码区，手机为复制按钮预留首行上方空间。输入区继续使用原有模型、附件、队列、审批与停止动作。

逐页操作见 [双端评审清单](./flux-2-review.md)。
