<p align="center">
  <img src="packages/ui/src/icons/brand/hermes-flux-badge.svg" alt="Hermes Flux" width="88" />
</p>

<h1 align="center">Hermes Flux</h1>

<p align="center">
  Cross-platform desktop &amp; mobile GUI client for Hermes Agent (Windows, macOS, Linux, iOS, Android)
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20iOS%20%7C%20Android-lightgrey.svg" alt="Platforms" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.18.0-339933.svg" alt="Node.js >= 22.18.0" />
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a> · <a href="https://github.com/heyhongbro/hermes-flux/releases">GitHub Releases</a>
</p>

> Local-first **Hermes desktop &amp; mobile client** for your local or remote **Hermes Agent Gateway** — direct connection, zero cloud middleman, and memory-only secrets.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/en-US/hero-composite-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="assets/readme/en-US/hero-composite-light.webp" />
  <img src="assets/readme/en-US/hero-composite-dark.webp" alt="Hermes Flux desktop and mobile workbench showing multi-agent sessions, inline deliverables, and native mobile companion" width="100%" />
</picture>

---

## Why Hermes Flux

- **Diff Approvals & Zero-Disk Secrets**: Native command and file-edit approval cards with diff preview (`Once / Session / Workspace / Always / Deny`) and `Manual / Smart / Off` modes; multi-question clarification forms; memory-only `sudo`, secret, and 2FA/vault prompts (never written to disk or logs); external OAuth/connector authorization with security scan status; and background waiting banners that jump straight to blocked sessions.
- **Mid-Flight Agent Control**: Real-time subagent spawn tree, execution stream, and live mid-flight steering (plus manual interruption and one-click summary quoting); isolated `/btw` side consultations (no main-context pollution); turn rollback, session forking, prompt queueing while running, multi-agent group rooms, prompt timeline, search, pin/rename/archive/done states, project & folder grouping, and Markdown export.
- **Workspace & Deliverables Workbench**: Live workspace file tree (filter, refresh, collapse) and session deliverables list; inline image/chart grids, image lightbox, and streaming video playback; multi-tab code and Raw/Rendered Markdown preview (`Ctrl+F`, line numbers, fullscreen); one-click local save, open in default app, copy path/content, plus binary and >1 MB safe-download guards (including remote gateway workspaces).
- **Native Cross-Platform & Offline-Resilient**: Electron 34 (Windows, macOS, Linux) and Capacitor 8 (iOS, Android) shells sharing `@hermes-flux/core` and `@hermes-flux/ui`; connect to local or remote Gateways (LAN, Tailscale, or HTTPS) with startup snapshot cache for instant launch and offline reading, resilient WebSocket reconnection, system tray, and sleep/wake awareness.
- **Context Telemetry, Memory & Extensions**: Real-time input/output/reasoning/cache-hit tokens, generation throughput (TPS), context window gauge with injected-file breakdown, and manual/threshold compaction; interactive **Cognitive Memory & Skill Constellation** on desktop and mobile; model picker with favorites/recents and reasoning effort (`Off / Low / High / Max`), `@` / `/` autocomplete, and drag-and-drop/clipboard attachments; in-app model providers, OpenAI-compatible custom endpoints, MCP servers (inline OAuth & hot-reload), Skills, 5 built-in dark/light themes (`obsidian-gold`, `ayu-dark`, `ayu-light`, `warm-paper`, `jade-white`), and 17 built-in languages with automatic OS language matching.

---

## Workspace Preview

### Workspace Deliverables & Multi-Format Preview

Inspect generated charts, replay videos, diffs, and source files side by side in a multi-tab workbench instead of copying raw paths out of a terminal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/en-US/desktop-deliverables-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="assets/readme/en-US/desktop-deliverables-light.webp" />
  <img src="assets/readme/en-US/desktop-deliverables-dark.webp" alt="Hermes Flux desktop deliverables workbench with 2x2 inline charts, file tree, and multi-format preview" width="100%" />
</picture>

### Native Mobile Companion (Hermes Android &amp; iOS)

Triage active sessions, inspect inline deliverables, browse the memory constellation, and respond to approvals from anywhere over LAN, Tailscale, or HTTPS.

<img src="assets/readme/en-US/mobile-home-pair.webp" alt="Hermes Flux mobile companion showing dark session list and light conversation stage" width="100%" />

---

## Quick Start

### Prerequisites

- A running **Hermes Agent Gateway**.
- Prebuilt binaries will be published on [GitHub Releases](https://github.com/heyhongbro/hermes-flux/releases).
- For building from source: **Node.js** `>= 22.18.0` and **npm** (`package-lock.json` is the single authoritative lockfile).

### Install, Build & Run Desktop

```bash
npm ci
npm run build
npm --workspace=@hermes-flux/desktop run start
```

### Connect to a Gateway

Open **Settings → Connection** and enter your local or remote Hermes Gateway URL and credentials (both desktop and mobile connect over LAN, Tailscale, or HTTPS). For local development and live gateway testing, copy [`.env.example`](.env.example) to `.env` (`.env` is gitignored and must never be committed).

---

## Architecture, Packaging & Verification

### Monorepo Structure

`Hermes Gateway ⇄ @hermes-flux/core → @hermes-flux/ui → @hermes-flux/desktop & @hermes-flux/mobile`

```text
hermes-flux/
├── packages/
│   ├── core/       # Pure TypeScript headless core (JSON-RPC, WS FSM, token coalescer, cache, domain models)
│   ├── ui/         # Shared React 19 UI components, design tokens, styles, and 17-language dictionaries
│   ├── desktop/    # Electron 34 desktop host (Windows / macOS / Linux)
│   └── mobile/     # Capacitor 8 mobile host (iOS / Android)
├── scripts/        # Automated quality gates, gateway contract verification, and visual checks
└── docs/           # Quality gates guide, formal invariants map, release signing guide, and gateway contract docs
```

<details>
<summary>Platform Support, Packaging &amp; Release Signing</summary>

| Platform | Runtime | Package Targets | Command |
| --- | --- | --- | --- |
| Windows (`x64`) | Electron 34 | NSIS setup, portable, zip | `npm run package:desktop:win` |
| macOS (`arm64` / `x64`) | Electron 34 | `.dmg`, `.zip` (Hardened Runtime) | `npm run package:desktop:mac` |
| Linux (`x64`) | Electron 34 | `AppImage`, `tar.gz` | `npm --workspace=@hermes-flux/desktop run package:linux` |
| Android | Capacitor 8 | APK / AAB | `npm run package:mobile:android` |
| iOS | Capacitor 8 | Xcode archive / IPA | `npm run package:mobile:ios` |

Run `npm run signing:check` for cross-platform release signing preflight checks. See the [Cross-Platform Release Signing Guide](docs/testing/cross-platform-release-signing.md) for signing configuration and strict release flags.

</details>

### Verification & Documentation

Run the full quality gates, invariant checks, gateway contract verification, typecheck, test suite, formal checks, and performance benchmark with:

```bash
npm run verify
```

Engineering documentation under `docs/`:

- [Quality Gates Reference](docs/quality-gates.md)
- [Testing Strategy & Gate Architecture](docs/testing-strategy.md)
- [Formal Invariants Map](docs/invariants.md)
- [Gateway RPC Contract Index](docs/gateway/README.md)
- [Canonical Dual-Protocol Roadmap](docs/roadmap.md)
- [Cross-Platform Release Signing Guide](docs/testing/cross-platform-release-signing.md)

### Contributing & License

Issues and pull requests are welcome. Please ensure `npm run verify` passes before opening a pull request.

Licensed under the [MIT License](LICENSE).
