# Hermes Flux — Gateway Canonical (`hermes-gateway-v1`) Dual-Protocol Roadmap

## 1. Background

Hermes Agent gateways currently operate across two distinct JSON-RPC protocol generations over `/api/ws`:

- **Classic (`RpcMethods`)**: Traditional `tui_gateway` / standalone serve protocol (`session_authority !== true`, `info.desktop_protocol !== 'hermes-gateway-v1'`). Uses single-slot `queued?: { user }` on `session.resume`, has no `admission_id` lifecycle, and does not expose `prompt.cancel` / `prompt.steer_queued` / `prompt.replace_queued` / `session.mutate` / `runtime.describe`.
- **Canonical (`CanonicalRpcMethods`, `hermes-gateway-v1`)**: Single-writer Session Authority architecture (introduced across Hermes v0.22.x and solidified in v0.23.0). Adds durable FIFO admissions (`admission_id`, `controls`, `authority_epoch`, `execution_generation`), revision-fenced `session.mutate`, `session.transcript`, `runtime.describe`, and strict Pydantic validation (`extra='forbid'`).

Because both protocols coexist in production, Hermes Flux **must** auto-detect the backend protocol on a single connection (Canonical-first when `session_authority === true` or `desktop_protocol === 'hermes-gateway-v1'`, zero-retry fallback to Classic otherwise) and route session control operations through protocol-isolated adapters in `packages/core`.

---

## 2. Current Dual-Protocol Support Matrix

| Domain | Classic (`RpcMethods`) | Canonical (`hermes-gateway-v1`) | Status |
| --- | --- | --- | --- |
| Connection & Replay (`session.events.since`) | `last_seen` cursor | `last_sequence` + `replay_epoch` | ✅ Supported (`gatewayProtocol.ts`) |
| Interactive Prompts (`approval` / `clarify` / `groups.approve`) | Classic params & choices | `execution_generation` + `prompt_id` + `once \| deny` | ✅ Supported (`interactiveCoordinator.ts`, `replyRouter.ts`) |
| Subagent Transcript (`session.transcript`) | `-32601` fallback to REST / `subagent.tail` | `session.transcript` paginated cursor | ✅ Supported (`subagentStore.ts`) |
| **Prompt Queue & Follow-up** | Configurable `Steer` (default, direct `session.steer`) / `Queue` (session-scoped client local queue + interrupt-and-send) | `prompt.submit({ queued: true })` + `prompt.cancel` / `prompt.steer_queued` + `pending[]` sync | ✅ Supported |
| Capability Discovery (`runtime.describe`) | Not available | `capabilities`, `authority_epoch`, `session_create` | ⏳ Phase 1 |
| Session Mutations (`session.mutate`) | `config.set`, `session.archive`, `session.branch`, etc. | Revision-fenced `session.mutate` | ⏳ Phase 3 |
| In-Flight Steering (`session.steer` / `session.redirect`) | `{ session_id, text, profile }` | Requires `execution_generation` | ⏳ Phase 3 |

---

## 3. Evolution Phases

### Phase 1: Single-Connection Handshake & Capability Cache
- Read `gateway.ready.session_authority` on connect (`HermesGatewayClient.getSessionAuthority()`).
- When `session_authority === true`, asynchronously call `runtime.describe` once per connection to cache `capabilities`, `authority_epoch`, and `session_create` descriptors.
- When `session_authority !== true`, immediately classify the gateway as Classic without speculative Canonical RPC probes (eliminating `-32601` noise).

### Phase 2: Per-Session Authority State Tracking
- Track `authority_epoch`, `execution_generation`, and `revision` per scoped `(gatewayId, sessionId)` from `session.resume` / `session.create` / `CanonicalReplayEvent` frames.
- Surface `prompt.resolve_unknown` recovery UI when an owner restart leaves an admission in `'unknown'` status.

### Phase 3: Remaining Session Control Adapters (`core`)
- **`session.mutate` adapter**: Route model selection, reasoning effort, rename, archive, branch, rewind, and compress through `session.mutate` on Canonical gateways while preserving Classic RPCs (`config.set`, `session.archive`, `session.branch`, etc.) on Classic gateways.
- **`execution_generation`-fenced steering**: Pass `execution_generation` on `session.steer` and `session.redirect` when targeting Canonical sessions.
- **Queue enhancements**: Optionally support in-place `prompt.replace_queued` (when `controls` includes `'replace'`) and `prompt.receipt` reconciliation on reconnect.

### Phase 4: Configurable Follow-Up UX Preference (Steer vs Queue) — ✅ Shipped
- Inspired by OpenChamber's follow-up behavior setting (`追问处理行为`: **实时引导 (Steer)** vs **排队入列 (Queue)**):
  - **Default (`steer`)**: Enter/submit during an active turn injects directly into the running turn via `session.steer`.
  - **Queue (`queue`)**: Enter/submit during an active turn enters the session's queue (Classic local queue with interrupt-and-send `⚡`, or Canonical server FIFO queue).

### Phase 5: Contract-Level Protocol Tagging & CI Gates
- Annotate each entry in `contractTable.generated.ts` with `protocol: 'classic' | 'canonical' | 'both'` during `scripts/contract/sync.mjs`.
- Add static/runtime assertions ensuring Classic code paths cannot call Canonical-only RPCs, and run dual-protocol mock + live probe suites in CI.
