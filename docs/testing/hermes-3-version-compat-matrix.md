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
| `DELETE /api/learning/node` (JSON object body) | `200` (manifest-only IDs; `404` unknown ID) | `200` | `200` | Stage 1A/1C Verified + Offline CI |
| `GET /api/model/options` (`normalizeModelCatalog`) | `200` | `200` | `200` | Stage 1A/1C Verified + Offline CI |
| `PUT /api/cron/jobs/:id` (`continuity` stripped, `no_agent` + `script`, paused) | `200` | `200` (`400` if `continuity` sent) | `200` (`400` if `continuity` sent) | Stage 1A/1C Verified + Offline CI |
| `POST /api/fs/rename` (`{ path, name }` basename, restored in `finally`) | `404` -> verified `legacy` fallback only | `200` / `409 TARGET_EXISTS` (`0` shell calls) | `200` / `409` / `501` (`denied`, `0` shell calls) | Stage 1B/1C Verified + Offline CI |
| `GET/POST /api/memory/pending` (`approve`/`discard` manifest IDs) | N/A (`404`) | N/A (`404`) | `200` (`404` on missing ID) | Stage 1C Verified + Offline CI |
| Revoked skill `PUT /api/skills/toggle` & `skills.sh` search | Legacy (`200`) | Legacy (`200`) | `409` revoked / `400` `skills.sh` / RPC `5031` | Stage 1B/1C Verified + Offline CI |
| `WS /api/ws` `gateway.ready` (`event` / direct envelope) | 4 keys (`change_events`, `heartbeat`, `replay_epoch`, `skin`) | 10 keys (+ `reply_surface`, `resumed_handshake`, `session_authority`) | 12 keys (+ boolean `hud_origin`, `replay_paging`) | Stage 1A/1B/1C Verified + Offline CI |
| `client.hello` RPC & reconnect `session.events.since` | `-32601` (unsupported) | `SessionResumedResult` (`4001` on `replay_budget_bytes`) | `SessionResumedResult` + fresh POP/WS ticket non-empty `seq` replay | Stage 1A/1B Verified + Offline CI |
| `/api/chat/file-upload` + `/api/files/ticket` + `/api/files/stream` (`Range` `206`/`416`) | N/A (`404`) | `.wav` `206`/`416`; `.bin` staged `200` -> stream `415`; `DELETE /api/files` JSON `{ path }` | `.wav` `206`/`416`; `.bin` staged `200` -> stream `415`; `DELETE /api/files` JSON `{ path }` | Offline CI Verified · Live Relay `VPS-1D-06` Pending Stage 1D-E |
| Combined 1B-over-1C Relay (`VPS-1D-01`..`VPS-1D-09`: route switch, version-only downgrade, streaming, `3xx -> 502`, `X-Hermes-Login-Id`) | Target matrix included | Target matrix included (`HERMES_GATEWAY_ADDR` unset) | Target matrix included (`HERMES_GATEWAY_ADDR` unset) | Pending Stage 1D-E Live VPS Run |

---

## 2. Known Limitations & Hard Boundaries

1. **Relay Plugin Isolation Mode**: `hermes-flux-relay-plugin` supports **`plugins.isolation: in_process` only**. Under `plugins.isolation: host`, upstream child-process isolation rejects `ctx.register_platform` (`PluginHostUnsupported`) and rewrites `Host: plugin-host` (`403 INVALID_HOST` on enroll).
2. **`HERMES_GATEWAY_ADDR` Discovery**: Optional on `v1.0.7` and `v1.1.2` (`in_process` plugin discovers verified loopback Webapp via local runtime proof without `HERMES_GATEWAY_ADDR`).
3. **Sidecar Tunnel Policy (`guard.rs` / `proxy.rs`)**:
   - Blocks `/api/plugins/hermes-flux-relay/enroll`, `/auth/native/*`, `/auth/logout`, raw `/api/../...` traversals, and all non-`/api/ws` WebSocket upgrades (including `/api/plugins/kanban/events`) with `403` and `0` gateway hits.
   - Converts upstream `3xx` redirects to `502 upstream redirect blocked` (`0` redirect follows) and intercepts `Set-Cookie` inside per-`remote_static` memory-only `CookieJarMap` (`0` raw `Set-Cookie` forwarded to clients).
4. **Streaming & Upload Boundary**:
   - Upstream `/api/chat/file-upload` stages arbitrary files (`200`), while media extension validation (`415` for `.bin`) is enforced on `GET /api/files/stream`. Upload valid `.wav` as multipart `Uint8Array` with an explicit matching `boundary` (not `FormData`, which drops bodies through `RelayTunnelClient`).
   - `/api/files/stream` optional query params (`profile`, `session_id`) must strictly match those passed to `/api/files/ticket` (when minted with `{"route":"stream","path"}` only, send only `path` and `ticket`). Uploaded files are deleted via `DELETE /api/files` with JSON body `{ "path": "..." }` (`ManagedFileDelete`) and verified absent.
   - 256 KiB live `.wav` streaming checks verify bounded streaming and `Range` `206`/`416` integrity (not constant upload memory for 16 MiB payloads, as Rust buffers uploads prior to forwarding).
5. **Low-RAM VPS Sequential Execution**: On 1 GiB RAM hosts (`<SLC-VPS-HOST>`), run strictly **1 active compat gateway at a time** via `~/flux-compat-matrix/manage.sh` and always cross-compile the static `x86_64-unknown-linux-musl` sidecar off-host (never compile Rust on the VPS).

---

## 3. Operator Runbook

### 3.1 Deterministic Offline CI Verification (Zero VPS / Zero Network)

```bash
npm run build
node --test scripts/__tests__/compat-matrix-3ver.test.mjs
node scripts/e2e/compat-matrix-runner.mjs --mode=offline
```

- Automatically executed in GitHub Actions on **`ubuntu-latest`** (`SUITES.unit`) and **`windows-latest`** (`SUITES.windowsOs`) via `scripts/gates/lib/test-targets.mjs`.
- Local pre-PR gate sequence:
  ```bash
  npm run build && npm run gates:changed && node scripts/verify/test-quality-diff.mjs --base=origin/main && node scripts/gates/census-targets.mjs && npm run gates:commit-msg
  ```

### 3.2 Live Fixture Manifest, Execution & Guaranteed Cleanup

1. **Prepare an explicit isolated fixture manifest (`--fixtures-file` or `COMPAT_MATRIX_FIXTURES_JSON`, REQUIRED in live mode)**:
   - The runner **never** guesses or mutates the first records in lists. Before any write, it verifies every declared ID/path exists on the target gateway and fails closed (`0` writes) on any mismatch.
   - Per-version manifest schema:
     - `learning`: `{ desktopNodeId, mobileNodeId }` (two distinct disposable IDs)
     - `cron`: `{ scriptsDir, noAgentScript, noAgentScriptPath? }` (`scriptsDir` is required as a non-empty POSIX-absolute non-root path in live manifests, defaulting to `/scripts` only in offline mode; both `noAgentScript` and optional `noAgentScriptPath` resolve strictly inside `scriptsDir` and must match exactly before `/api/fs/stat` positive regular-file verification)
     - `rename` (`v1.0.7` / `v1.1.2`): `{ sourcePath, targetName, conflictName }` (renamed back to original path and verified in `finally`)
     - `memoryPending` (`v1.1.2`): `{ approveId, discardId }` (two distinct disposable pending IDs)
     - `revokedSkillName` (`v1.1.2`, pre-seeded in `skills/.hub/lock.json` **before** booting `v1.1.2` Webapp)
     - `resume` (`v1.1.2`): `{ sessionId, gapEventsUrl }` (awaitable local harness endpoint emitting known gap events while disconnected; empty `[]` or missing seq fails)
   - All cron jobs and uploaded files (`.wav` and `.bin`) are deleted via `DELETE /api/cron/jobs/:id` and `DELETE /api/files` (`{ path }` JSON body) and verified absent in `finally` (via `/api/cron/jobs` array/object read-back, extension-agnostic `GET /api/fs/stat` returning `404`, and parent-scoped `GET /api/fs/list?path=<parent>` confirming renamed files restored).
   - Live mode mutates **only** manifest targets (unknown-ID negative writes are offline-only), validates all manifest fields, script regular-file existence, and distinct `v1.1.2` POP tickets (`ticketMintUrl` or two distinct tickets) upfront before any write, and skips Relay on **any** direct probe failure (`FIXTURE_MISMATCH`, `HTTP_500`, `TIMEOUT`, etc.).
2. **Invoke the runner with explicit env vars (never commit secrets or embed URL userinfo)**:
   ```bash
   COMPAT_MATRIX_URL_V112=http://127.0.0.1.nip.io:18712 \
   COMPAT_MATRIX_PASS_V112="<REDACTED>" \
   node scripts/e2e/compat-matrix-runner.mjs \
     --mode=live \
     --versions=v1.1.2 \
     --flux-root=/path/to/hermes-flux \
     --require-1b \
     --relay-mode=direct-and-relay \
     --plugin-dir=/path/to/hermes-flux-relay-plugin \
     --sidecar-bin=/path/to/hermes-flux-relay-sidecar \
     --relay-pop-url=ws://127.0.0.1:<pop-port> \
     --relay-session-file=/path/to/relay-session.json \
     --fixtures-file=/path/to/fixtures-manifest.json \
     --report-out=/path/to/redacted-report.json
   ```
   - URLs with embedded userinfo (`user:pass@`), non-`http(s)` gateway URLs, non-`ws(s)` POP URLs, missing `--fixtures-file`, or missing `--relay-session-file` exit `2` without echoing raw values.
   - Tunnel failure or reconnect resume failure exits `1` and never falls back to direct.
3. **Post-run hygiene & complete redaction checklist**:
   - Restore `skills/.hub/lock.json`, stop all compat gateways (`~/flux-compat-matrix/manage.sh stop all`), verify `Active compat listeners: 0`, and confirm all 5 pre-existing production services (`hermes-gateway`, `hermes-serve`, `hermes-relay-pop`, `nginx`, `cliproxyapi`) kept identical PIDs and start timestamps.
   - External/upstream error details are replaced by allowlisted `{ phase, status, code }` summaries, and all outputs (report JSON, return value, stdout summary, stderr) are redacted by `sanitizeMatrixReport` / `sanitizeErrorText` (zero raw non-loopback `IPv4[:port]`, passwords, base64 tokens, userinfo URLs, cookies, tickets, or private keys).
