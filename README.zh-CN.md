<p align="center">
  <img src="packages/ui/src/icons/brand/hermes-flux-badge.svg" alt="Hermes Flux" width="88" />
</p>

<h1 align="center">Hermes Flux</h1>

<p align="center">
  面向 Hermes Agent 的跨平台原生桌面与移动 GUI 客户端（Windows · macOS · Linux · iOS · Android）
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT 协议" /></a>
  <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20iOS%20%7C%20Android-lightgrey.svg" alt="支持平台" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.18.0-339933.svg" alt="Node.js >= 22.18.0" />
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong> · <a href="https://github.com/heyhongbro/hermes-flux/releases">GitHub Releases</a>
</p>

> 本地优先的 **Hermes 桌面与移动客户端（Hermes Desktop / Android / iOS）**，直连你的本地或远程 **Hermes Agent Gateway** —— 无云端中转，敏感凭据仅内存直传、不写日志不落盘。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/zh-CN/hero-composite-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="assets/readme/zh-CN/hero-composite-light.webp" />
  <img src="assets/readme/zh-CN/hero-composite-dark.webp" alt="Hermes Flux 桌面端与移动端工作台主图，展示多 Agent 会话列表、对话内成果物及移动端伴侣" width="100%" />
</picture>

---

## 为什么选择 Hermes Flux

- **Diff 审批与零落盘凭据**：原生支持命令执行与文件编辑审批卡片（含 diff 预览与`仅本次 / 本会话 / 工作区 / 永久 / 拒绝`范围），输入区提供`手动 / 智能 / 免审批`三档策略；支持多题澄清表单、仅内存直传（不写日志不落盘）的密钥 / `sudo` / 二次验证提示、带安全扫描状态的外部 OAuth 授权，以及一键跳转待处理会话的后台提醒条。
- **运行中实时可控**：实时查看子 Agent 衍生树、执行流与终端输出，支持向运行中的子 Agent 发送实时纠偏指令（Live Steer）、手动终止或一键引用摘要回主对话；支持只读隔离的 `/btw` 旁路咨询（不污染主上下文）；支持消息回滚、会话分支（Fork）、运行中排队发送、随时中断、多智能体群聊、提问目录导航、搜索、置顶/重命名/归档/完成状态、项目与文件夹分组及 Markdown 导出。
- **成果物工作台与多格式预览**：右侧实时浏览工作区文件树（过滤、刷新、收起）与当前会话成果物清单；对话内直接渲染图片/图表网格、图片灯箱与视频流式播放；多标签页支持源码/Markdown 富渲染切换、文件内搜索（`Ctrl+F`）、行号与全屏预览；一键保存下载到本地、用默认应用打开、复制路径/全文，并对二进制文件及超过 1 MB 的大文件提供安全防卡顿下载引导（支持远程网关工作区拉取）。
- **原生跨平台与离线可用**：基于 Electron 34（Windows / macOS / Linux）与 Capacitor 8（iOS / Android）构建，共用同一套 `@hermes-flux/core` 与 `@hermes-flux/ui`；支持通过局域网、Tailscale 或 HTTPS 直连本地或远程网关，自带启动快照缓存秒开与离线回看、WebSocket 断线重连、前台同步、系统托盘与休眠唤醒感知。
- **上下文透明、认知记忆与扩展管理**：实时展示输入/输出/推理/缓存命中 Token、生成速率（TPS）、上下文水位与注入文件构成拆解，支持手动与阈值自动压缩；桌面端与移动端均内置交互式**认知记忆与技能星图**；输入区支持模型收藏/最近使用与思考深度调节（`关闭 / 低 / 高 / 最高`）、`@` / `/` 补全及拖拽/剪贴板附件；应用内管理模型提供商与 OpenAI 兼容自定义端点、MCP 服务器（内联 OAuth 与热重载）、Skills 安装重载、5 套明暗主题（`obsidian-gold`、`ayu-dark`、`ayu-light`、`warm-paper`、`jade-white`）及 17 种内置语言与五端系统语言自动匹配。

---

## 界面预览

### 工作区成果物与多格式预览

在多标签工作台中并排查看生成的图表、回放视频、代码 Diff 与工作区文件，不必再从终端里翻找和复制原始路径。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/zh-CN/desktop-deliverables-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="assets/readme/zh-CN/desktop-deliverables-light.webp" />
  <img src="assets/readme/zh-CN/desktop-deliverables-dark.webp" alt="Hermes Flux 桌面端成果物工作台，展示对话内 2x2 图表网格、工作区文件树与多格式预览" width="100%" />
</picture>

### 原生移动端伴侣（Hermes Android &amp; iOS）

通过局域网、Tailscale 或 HTTPS 直连你的网关，随时在手机上巡检会话状态、查看成果物交付、浏览记忆星图并响应审批。

<img src="assets/readme/zh-CN/mobile-home-pair.webp" alt="Hermes Flux 移动端伴侣，展示深色首页双行会话列表与浅色对话舞台" width="100%" />

---

## 快速开始

### 环境与前提

- 需要先准备一个可连接的 **Hermes Agent Gateway**。
- 预编译安装包后续将发布在 [GitHub Releases](https://github.com/heyhongbro/hermes-flux/releases)。
- 从源码构建需要：**Node.js** `>= 22.18.0` 与 **npm**（`package-lock.json` 为唯一锁文件）。

### 安装、构建与启动桌面端

```bash
npm ci
npm run build
npm --workspace=@hermes-flux/desktop run start
```

### 连接网关

在应用内的 **设置 -> 连接** 中填写本地或远程 Hermes Gateway 地址与凭据（桌面端与移动端均支持通过局域网、Tailscale 或 HTTPS 直连）。如需本地开发或连接真实网关跑联调测试，可复制根目录的 [`.env.example`](.env.example) 为 `.env` 后填入配置（`.env` 已被 `.gitignore` 忽略，严禁提交到仓库）。

---

## 架构、打包与验证

### 仓库结构

`Hermes Gateway ⇄ @hermes-flux/core → @hermes-flux/ui → @hermes-flux/desktop & @hermes-flux/mobile`

```text
hermes-flux/
├── packages/
│   ├── core/       # 纯 TypeScript 无界面核心（JSON-RPC、WS 状态机、流式节流、本地缓存与领域模型）
│   ├── ui/         # 共享 React 19 组件库、设计令牌、样式表与 17 语种词典
│   ├── desktop/    # Electron 34 桌面端宿主（Windows / macOS / Linux）
│   └── mobile/     # Capacitor 8 移动端宿主（iOS / Android）
├── scripts/        # 自动化质量门禁、网关契约校验与视觉检查脚本
└── docs/           # 质量门禁规范、形式化不变量映射表、发布签名指南与网关契约文档
```

<details>
<summary>全平台打包与发布签名</summary>

| 平台 | 运行时 | 打包产物 | 构建命令 |
| --- | --- | --- | --- |
| Windows (`x64`) | Electron 34 | NSIS 安装包、便携版、zip | `npm run package:desktop:win` |
| macOS (`arm64` / `x64`) | Electron 34 | `.dmg`、`.zip`（Hardened Runtime） | `npm run package:desktop:mac` |
| Linux (`x64`) | Electron 34 | `AppImage`、`tar.gz` | `npm --workspace=@hermes-flux/desktop run package:linux` |
| Android | Capacitor 8 | APK / AAB | `npm run package:mobile:android` |
| iOS | Capacitor 8 | Xcode 归档 / IPA | `npm run package:mobile:ios` |

可执行 `npm run signing:check` 进行跨平台发布签名预检；详细签名配置与严格发布参数见[跨平台发布签名指南](docs/testing/cross-platform-release-signing.md)。

</details>

### 验证与文档

运行全量门禁、形式化不变量校验、网关契约校验、类型检查、单元测试、形式化验证与性能基准：

```bash
npm run verify
```

`docs/` 下的工程文档统一使用英文维护：

- [质量门禁参考（英文）](docs/quality-gates.md)
- [测试策略与门禁体系（英文）](docs/testing-strategy.md)
- [形式化不变量映射表（英文）](docs/invariants.md)
- [网关 RPC 契约索引（英文）](docs/gateway/README.md)
- [双协议演进路线图（英文）](docs/roadmap.md)
- [跨平台发布签名指南（英文）](docs/testing/cross-platform-release-signing.md)

### 参与贡献与开源协议

欢迎提交 Issue 与 Pull Request。提交 PR 前请确认本地已通过 `npm run verify`。

本项目基于 [MIT 协议](LICENSE) 开源。
