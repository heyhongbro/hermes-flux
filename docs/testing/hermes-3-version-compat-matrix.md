# Hermes Agent 3-Version Compatibility Matrix & E2E Runbook

> **Supported Upstream Matrix**: `NousResearch/hermes-agent` **`v0.22.5`**, **`v1.0.7`**, **`v1.1.2`**  
> **Scope**: Cross-repo compatibility contract for `hermes-flux` (Core, Desktop, Mobile) + `hermes-flux-relay-plugin` (Python plugin + Rust sidecar).  
> **Security Policy**: Redacted public documentation — zero real host IPs, SSH ports, credentials, cookies, tickets, or private keys.

---

## 1. Verified 3-Version Compatibility Matrix

| Capability / Contract | `v0.22.5` (`hermes serve`) | `v1.0.7` (`gateway` Webapp) | `v1.1.2` (`gateway` Webapp) | Verification Status |
| :--- | :--- | :--- | :--- | :--- |
| Unauth `GET /api/status` (loopback `Host`) | 31 keys (`install_id` present) | 11 keys (`install_id` omitted) | 12 keys (`peer_access: 0`, `install_id` omitted) | Stage 1A/1B/1C Verified + Offline CI |
| Post-login Auth `GET /api/status` | 31 keys (`install_id` present) | 41 keys (`install_id`, `fs_rename`, `config_unset`) | 42 keys (+ `profile_import`) | Stage 1A/1B/1C Verified + Offline CI |
| `DELETE /api/learning/node` (JSON object body) | `200` (single JSON encode) | `200` | `200` | Stage 1A/1C Verified + Offline CI |
| `GET /api/model/options` (`normalizeModelCatalog`) | `200` | `200` | `200` | Stage 1A/1C Verified + Offline CI |
| `PUT /api/cron/jobs/:id` (`continuity` stripped) & `/trigger` | `200` | `200` (`continuity` triggers `400` if sent) | `200` (`continuity` triggers `400` if sent) | Stage 1A/1C Verified + Offline CI |
| `POST /api/fs/rename` (native vs legacy fallback) | `404` -> verified `legacy` fallback only | `200` / `409 TARGET_EXISTS` (`0` shell calls) | `200` / `409` / `501` (`denied`, `0` shell calls) | Stage 1B/1C Verified + Offline CI |
| `GET/POST /api/memory/pending` (`approve`/`discard`) | N/A (`404`) | N/A (`404`) | `200` (`404` on missing ID) | Stage 1C Verified + Offline CI |
| Revoked skill `PUT /api/skills/toggle` & `skills.sh` search | Legacy (`200`, no revocation lock) | Legacy (`200`) | `409` revoked / `400` `skills.sh` / RPC `5031` | Stage 1B/1C Verified + Offline CI |
| `WS /api/ws` `gateway.ready` payload keys | 4 keys (`change_events`, `heartbeat`, `replay_epoch`, `skin`) | 10 keys (+ `reply_surface`, `resumed_handshake`, `session_authority`) | 12 keys (+ `hud_origin`, `replay_paging`) | Stage 1A/1B/1C Verified + Offline CI |
| `client.hello` RPC | `-32601` (unsupported) | `SessionResumedResult` (`4001` on `replay_budget_bytes`) | `SessionResumedResult` (accepts `replay_budget_bytes`) | Stage 1A/1B Verified + Offline CI |
| `/api/chat/file-upload` (`.wav`) + `/api/files/ticket` + `/api/files/stream` (`Range` `206`/`416`) | N/A (`404`) | Supported (`415` on `.bin`) | Supported (`415` on `.bin`) | Offline CI Verified · Live Relay `VPS-1D-06` Pending Stage 1D-E |
| Combined 1B-over-1C Relay (`VPS-1D-01`..`VPS-1D-09`: route switch, version-only downgrade, streaming, `3xx -> 502`, `X-Hermes-Login-Id`) | Target matrix included | Target matrix included (`HERMES_GATEWAY_ADDR` unset) | Target matrix included (`HERMES_GATEWAY_ADDR` unset) | Pending Stage 1D-E Live VPS Run |

---

## 2. Known Limitations & Hard Boundaries

1. **Relay Plugin Isolation Mode**: `hermes-flux-relay-plugin` supports **`plugins.isolation: in_process` only**. Under `plugins.isolation: host`, upstream child-process isolation rejects `ctx.register_platform` (`PluginHostUnsupported`) and rewrites `Host: plugin-host` (`403 INVALID_HOST` on enroll).
2. **`HERMES_GATEWAY_ADDR` Discovery**: Optional on `v1.0.7` and `v1.1.2` (`in_process` plugin discovers verified loopback Webapp via local runtime proof without `HERMES_GATEWAY_ADDR`). Explicit `HERMES_GATEWAY_ADDR` remains supported for non-standard or isolated deployments.
3. **Sidecar Tunnel Policy (`guard.rs` / `proxy.rs`)**:
   - Blocks `/api/plugins/hermes-flux-relay/enroll`, `/auth/native/*`, `/auth/logout`, path traversals (`/api/../...`), and all non-`/api/ws` WebSocket upgrades (including `/api/plugins/kanban/events`) with `403` and `0` gateway hits.
   - Blocks all upstream `3xx` redirects (`502 upstream redirect blocked`) and intercepts `Set-Cookie` inside per-`remote_static` memory-only `CookieJarMap` (zero raw `Set-Cookie` forwarded to clients).
4. **Streaming & Upload Boundary**:
   - `/api/chat/file-upload` rejects generic `.bin` (`415`); use valid media extensions (e.g., `.wav`) sent as multipart `Uint8Array` with an explicit matching `boundary` (not `FormData`, which drops bodies through `RelayTunnelClient`).
   - `/api/files/stream` query parameters (`profile`, `session_id`) are optional and must match the exact fields supplied when minting `/api/files/ticket`.
   - 256 KiB live `.wav` streaming checks verify bounded streaming and `Range` `206`/`416` integrity (not constant upload memory for 16 MiB payloads, because Rust buffers uploads prior to forwarding).
5. **Low-RAM VPS Sequential Execution**: On 1 GiB RAM hosts (`<SLC-VPS-HOST>`), run strictly **1 active compat gateway at a time** via `~/flux-compat-matrix/manage.sh` and always cross-compile the static `x86_64-unknown-linux-musl` sidecar off-host (never compile Rust on the VPS).

---

## 3. Operator Runbook

### 3.1 Deterministic Offline CI Verification (Zero VPS / Zero Network)

```bash
npm run build
node --test scripts/__tests__/compat-matrix-3ver.test.mjs
node scripts/e2e/compat-matrix-runner.mjs --mode=offline
```

- Automatically executed in GitHub Actions on both **`ubuntu-latest`** (`SUITES.unit`) and **`windows-latest`** (`SUITES.windowsOs`) via `scripts/gates/lib/test-targets.mjs`.
- Local pre-PR gate sequence:
  ```bash
  npm run build && npm run gates:changed && node scripts/verify/test-quality-diff.mjs && node scripts/gates/census-targets.mjs && npm run gates:commit-msg
  ```

### 3.2 Re-Running Live 3-Version Matrix on Future Hermes Upgrades

1. **Prepare isolated gateways** (sequential, loopback-only `127.0.0.1`, ephemeral test passwords outside git):
   - Start only one version at a time (e.g., `~/flux-compat-matrix/manage.sh start v1.1.2`) and forward the loopback port locally (`ssh -L 127.0.0.1:<port>:127.0.0.1:<port> <SLC-VPS-HOST>`).
   - For `v1.1.2` revoked-skill verification, back up and pre-seed `skills/.hub/lock.json` **before** starting the `v1.1.2` Webapp, and restore it in `finally`.
2. **Invoke the runner with explicit env vars (never commit secrets)**:
   ```bash
   COMPAT_MATRIX_URL_V0225=http://127.0.0.1:18725 \
   COMPAT_MATRIX_PASS_V0225="<REDACTED>" \
   COMPAT_MATRIX_URL_V107=http://127.0.0.1.nip.io:18707 \
   COMPAT_MATRIX_PASS_V107="<REDACTED>" \
   COMPAT_MATRIX_URL_V112=http://127.0.0.1.nip.io:18712 \
   COMPAT_MATRIX_PASS_V112="<REDACTED>" \
   node scripts/e2e/compat-matrix-runner.mjs \
     --mode=live \
     --versions=v1.1.2 \
     --flux-root=/path/to/hermes-flux \
     --report-out=/path/to/redacted-report.json
   ```
   - Add `--require-1b` to fail closed (exit `2`) if Stage 1B capability exports are missing.
   - Add `--relay-mode=direct-and-relay --plugin-dir=<dir> --sidecar-bin=<bin> --relay-pop-url=<url>` when verifying combined Relay plugin runs (missing args exit `2`; tunnel failure exits `1`, never falling back to direct).
3. **Post-run hygiene & redaction checklist**:
   - Stop all compat gateways (`~/flux-compat-matrix/manage.sh stop all`) and verify `Active compat listeners: 0`.
   - Confirm pre-existing production services (`hermes-gateway`, `hermes-serve`, `hermes-relay-pop`, `nginx`, `cliproxyapi`) kept identical PIDs and start timestamps.
   - Confirm emitted report contains `redacted: true` and zero raw non-loopback IPv4 literals, SSH ports, passwords, cookies, tickets, or private keys.
