/**
 * 3-version Hermes compatibility matrix CLI/env config, strict upfront manifest/URL validation,
 * and recursive output/error redactor (free-text credentials, base64, userinfo URLs, upstream detail).
 * (scripts/e2e/compat-matrix/config.mjs)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FLUX_ROOT = path.resolve(HERE, '../../..');
export const SUPPORTED_VERSIONS = Object.freeze(['v0.22.5', 'v1.0.7', 'v1.1.2']);
export const EXIT_CODES = Object.freeze({ OK: 0, PROBE_FAIL: 1, CONFIG_ERROR: 2 });

const VERSION_ENV_SUFFIX = Object.freeze({ 'v0.22.5': 'V0225', 'v1.0.7': 'V107', 'v1.1.2': 'V112' });
const SENSITIVE_KEY_RE = /(?:password|passwd|cookie|ticket|authorization|token|secret|privkey|private_?key|authkey)/i;
const KNOWN_VALUE_FLAGS = new Set([
  'mode', 'versions', 'flux-root', 'relay-mode', 'plugin-dir', 'sidecar-bin',
  'relay-pop-url', 'relay-session-file', 'fixtures-file', 'report-out',
]);

export class MatrixConfigError extends Error {
  constructor(message, code = 'INVALID_CONFIG') {
    super(sanitizeErrorText(message)); this.name = 'MatrixConfigError'; this.code = code; this.exitCode = EXIT_CODES.CONFIG_ERROR;
  }
}

export function collectKnownSecrets(config) {
  const secrets = new Set();
  const add = (val) => { if (typeof val === 'string' && val.trim().length >= 4) secrets.add(val.trim()); };
  for (const target of Object.values(config?.targets ?? {})) add(target?.password);
  for (const entry of Object.values(config?.relay?.sessions ?? {})) {
    if (!entry || typeof entry !== 'object') continue;
    for (const k of ['clientPrivKeyHex', 'clientPrivKey', 'popTicketBase64', 'popTicketHex', 'popTicket', 'reconnectPopTicket']) add(entry[k]);
    if (Array.isArray(entry.popTickets)) for (const t of entry.popTickets) add(t);
  }
  return [...secrets];
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function sanitizeErrorText(input, knownSecrets = []) {
  let out = String(input ?? '');
  for (const raw of knownSecrets) {
    if (typeof raw !== 'string' || raw.length < 4) continue;
    for (const form of new Set([raw, encodeURIComponent(raw), Buffer.from(raw, 'utf8').toString('base64'), Buffer.from(raw, 'utf8').toString('base64url')])) {
      if (form.length >= 4) out = out.replace(new RegExp(escapeRegExp(form), 'g'), '<REDACTED>');
    }
  }
  out = out.replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '<REDACTED_PEM>');
  out = out.replace(/\b((?:https?|wss?|ftp):\/\/)[^/\s:@]+(?::[^/\s@]+)?@/gi, '$1<REDACTED>@');
  out = out.replace(/\bhf_pre_[A-Za-z0-9_-]+/g, '<REDACTED>');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <REDACTED>');
  out = out.replace(/("(?:password|passwd|secret|token|ticket|popTicket|wsTicket|clientPrivKey|private_?key|authorization|cookie)"\s*:\s*")[^"]*(")/gi, '$1<REDACTED>$2');
  out = out.replace(/([?&](?:ticket|popticket|wsticket|token|password|pass|secret|key|auth)=)[^&\s"'<>]+/gi, '$1<REDACTED>');
  out = out.replace(/(set-cookie|cookie|authorization)\s*:\s*[^\r\n]+/gi, '$1: <REDACTED>');
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?\b/g, '<REDACTED_JWT>');
  out = out.replace(/\b[0-9a-f]{64,}\b/gi, '<REDACTED_HEX>');
  out = out.replace(/(?<![A-Za-z0-9+/_.-])[A-Za-z0-9+/]{24,}={1,2}(?![A-Za-z0-9+/=])/g, '<REDACTED_B64>');
  out = out.replace(/(?<![A-Za-z0-9+/_.-])(?=[A-Za-z0-9+/]{40,}(?![A-Za-z0-9+/=]))(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])[A-Za-z0-9+/]{40,}(?![A-Za-z0-9+/=])/g, '<REDACTED_B64>');
  out = out.replace(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d{1,5})?\b/g, (match, ip) =>
    ip === '127.0.0.1' || ip === '0.0.0.0' ? match : '<REDACTED_HOST>',
  );
  return out;
}

export function sanitizeMatrixReport(value, knownSecrets = []) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeErrorText(value, knownSecrets);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeMatrixReport(item, knownSecrets));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE_KEY_RE.test(k) ? '<REDACTED>' : sanitizeMatrixReport(v, knownSecrets);
  return out;
}

export function summarizeExternalError(phase, err, fallbackCode = 'PROBE_ERROR') {
  const rawMsg = err instanceof Error ? err.message : String(err ?? '');
  const httpMatch = /\bHTTP\s+(\d{3})\b/i.exec(rawMsg);
  const status = typeof err?.status === 'number' ? err.status : httpMatch ? Number(httpMatch[1]) : null;
  let code = fallbackCode;
  if (typeof err?.code === 'string' && /^[A-Z0-9_]{2,48}$/.test(err.code)) code = err.code;
  else if (status !== null) code = `HTTP_${status}`;
  else if (/timed?\s*out|aborted|TimeoutError/i.test(rawMsg)) code = 'TIMEOUT';
  else if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed|disconnected/i.test(rawMsg)) code = 'NETWORK_ERROR';
  else if (/cleanup/i.test(rawMsg)) code = 'CLEANUP_FAILED';
  else if (/manifest|fixture/i.test(rawMsg)) code = 'FIXTURE_MISMATCH';
  else if (err?.name === 'AssertionError') code = 'ASSERTION_FAILED';
  return { phase, status, code, summary: status !== null && code !== `HTTP_${status}` ? `${phase}:${code}:HTTP_${status}` : `${phase}:${code}` };
}

export function validateStrictUrl(rawUrl, allowedProtocols, fieldLabel, code) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw new MatrixConfigError(`Invalid URL format for ${fieldLabel}`, code); }
  if (!allowedProtocols.includes(parsed.protocol)) throw new MatrixConfigError(`Unsupported URL protocol for ${fieldLabel} (expected ${allowedProtocols.join(' or ')})`, code);
  if (parsed.username || parsed.password) throw new MatrixConfigError(`URL with embedded credentials is not permitted for ${fieldLabel}`, 'URL_CREDENTIALS_FORBIDDEN');
  return parsed.toString().replace(/\/+$/, '');
}

/** Fail-closed upfront schema validation for per-version fixture manifest (zero writes before pass). */
const hasUnsafePathChars = (s) => /[\r\n\0]/.test(s) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(s);
const isInsidePosixDir = (dir, target) => target.startsWith(`${dir}/`) && target.length > dir.length + 1;

export function validateVersionManifest(version, fixtures, { allowCallbackGapProducer = false, mode = 'live' } = {}) {
  if (!fixtures || typeof fixtures !== 'object' || Array.isArray(fixtures)) throw new MatrixConfigError(`Missing fixture manifest for ${version}`, 'MISSING_FIXTURES_MANIFEST');
  const profile = typeof fixtures.profile === 'string' && fixtures.profile.trim() ? fixtures.profile.trim() : 'default';
  const desktopNodeId = typeof fixtures.learning?.desktopNodeId === 'string' ? fixtures.learning.desktopNodeId.trim() : '';
  const mobileNodeId = typeof fixtures.learning?.mobileNodeId === 'string' ? fixtures.learning.mobileNodeId.trim() : '';
  if (!desktopNodeId || !mobileNodeId || desktopNodeId === mobileNodeId) throw new MatrixConfigError(`Manifest for ${version} requires distinct learning.desktopNodeId and learning.mobileNodeId`, 'INVALID_FIXTURE_MANIFEST');
  const noAgentScript = typeof fixtures.cron?.noAgentScript === 'string' ? fixtures.cron.noAgentScript.trim() : '';
  if (!noAgentScript || hasUnsafePathChars(noAgentScript)) throw new MatrixConfigError(`Manifest for ${version} requires a valid single-line cron.noAgentScript`, 'INVALID_FIXTURE_MANIFEST');
  const rawScriptsDir = typeof fixtures.cron?.scriptsDir === 'string' ? fixtures.cron.scriptsDir.trim() : '';
  const noAgentScriptPath = typeof fixtures.cron?.noAgentScriptPath === 'string' ? fixtures.cron.noAgentScriptPath.trim() : '';
  if (rawScriptsDir && (hasUnsafePathChars(rawScriptsDir) || !rawScriptsDir.startsWith('/'))) throw new MatrixConfigError(`Manifest for ${version} requires absolute POSIX cron.scriptsDir`, 'INVALID_FIXTURE_MANIFEST');
  if (noAgentScriptPath && hasUnsafePathChars(noAgentScriptPath)) throw new MatrixConfigError(`Manifest for ${version} has invalid cron.noAgentScriptPath`, 'INVALID_FIXTURE_MANIFEST');
  const scriptsDir = rawScriptsDir ? path.posix.normalize(rawScriptsDir.replace(/\\/g, '/')).replace(/\/+$/, '') : (mode === 'offline' ? '/scripts' : '');
  if (scriptsDir === '/' || (noAgentScriptPath && !scriptsDir)) throw new MatrixConfigError(`Manifest for ${version} requires explicit cron.scriptsDir when cron.noAgentScriptPath is set`, 'INVALID_FIXTURE_MANIFEST');
  let resolvedScript = noAgentScript;
  if (scriptsDir) {
    resolvedScript = path.posix.resolve(scriptsDir, noAgentScript.replace(/\\/g, '/'));
    if (!isInsidePosixDir(scriptsDir, resolvedScript)) throw new MatrixConfigError(`Manifest for ${version} cron.noAgentScript must stay strictly inside cron.scriptsDir`, 'INVALID_FIXTURE_MANIFEST');
    if (noAgentScriptPath) {
      const resolvedOverride = path.posix.resolve(scriptsDir, noAgentScriptPath.replace(/\\/g, '/'));
      if (!isInsidePosixDir(scriptsDir, resolvedOverride) || resolvedOverride !== resolvedScript) throw new MatrixConfigError(`Manifest for ${version} cron.noAgentScriptPath must exactly match resolved cron.noAgentScript`, 'INVALID_FIXTURE_MANIFEST');
    }
  }
  let rename = null;
  if (version !== 'v0.22.5') {
    const sourcePath = typeof fixtures.rename?.sourcePath === 'string' ? fixtures.rename.sourcePath.trim() : '';
    const targetName = typeof fixtures.rename?.targetName === 'string' ? fixtures.rename.targetName.trim() : '';
    const conflictName = typeof fixtures.rename?.conflictName === 'string' ? fixtures.rename.conflictName.trim() : '';
    if (!sourcePath || !targetName || !conflictName || targetName === conflictName || /[\\/]/.test(targetName) || /[\\/]/.test(conflictName)) throw new MatrixConfigError(`Manifest for ${version} requires valid rename { sourcePath, targetName, conflictName }`, 'INVALID_FIXTURE_MANIFEST');
    rename = { sourcePath, targetName, conflictName };
  }
  let memoryPending = null;
  let revokedSkillName = null;
  let resume = null;
  if (version === 'v1.1.2') {
    const approveId = typeof fixtures.memoryPending?.approveId === 'string' ? fixtures.memoryPending.approveId.trim() : '';
    const discardId = typeof fixtures.memoryPending?.discardId === 'string' ? fixtures.memoryPending.discardId.trim() : '';
    if (!approveId || !discardId || approveId === discardId) throw new MatrixConfigError('Manifest for v1.1.2 requires distinct memoryPending.approveId and memoryPending.discardId', 'INVALID_FIXTURE_MANIFEST');
    memoryPending = { approveId, discardId };
    revokedSkillName = typeof fixtures.revokedSkillName === 'string' ? fixtures.revokedSkillName.trim() : '';
    if (!revokedSkillName) throw new MatrixConfigError('Manifest for v1.1.2 requires explicit revokedSkillName', 'INVALID_FIXTURE_MANIFEST');
    const sessionId = typeof fixtures.resume?.sessionId === 'string' ? fixtures.resume.sessionId.trim() : '';
    const gapEventsUrlRaw = typeof fixtures.resume?.gapEventsUrl === 'string' ? fixtures.resume.gapEventsUrl.trim() : '';
    if (!sessionId) throw new MatrixConfigError('Manifest for v1.1.2 requires resume.sessionId', 'INVALID_FIXTURE_MANIFEST');
    if (!gapEventsUrlRaw && !allowCallbackGapProducer) throw new MatrixConfigError('Manifest for v1.1.2 requires resume.gapEventsUrl', 'INVALID_FIXTURE_MANIFEST');
    resume = { sessionId, gapEventsUrl: gapEventsUrlRaw ? validateStrictUrl(gapEventsUrlRaw, ['http:', 'https:'], 'fixtures.v1.1.2.resume.gapEventsUrl', 'INVALID_FIXTURE_URL') : '' };
  }
  return { profile, learning: { desktopNodeId, mobileNodeId }, cron: { noAgentScript, resolvedScript, ...(scriptsDir ? { scriptsDir } : {}) }, rename, memoryPending, revokedSkillName, resume };
}

function parseRawArgs(argv) {
  const parsed = new Map(), flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const raw = String(argv[i] ?? '').trim();
    if (!raw) continue;
    if (!raw.startsWith('--')) throw new MatrixConfigError('Unexpected positional argument', 'UNEXPECTED_ARG');
    const eqIdx = raw.indexOf('=');
    if (eqIdx > 2) { parsed.set(raw.slice(2, eqIdx), raw.slice(eqIdx + 1)); continue; }
    const key = raw.slice(2);
    if (key === 'require-1b' || key === 'help') { flags.add(key); continue; }
    const next = argv[i + 1];
    if (next === undefined || String(next).startsWith('--')) throw new MatrixConfigError(`Missing value for flag --${key}`, 'MISSING_FLAG_VALUE');
    parsed.set(key, String(next)); i += 1;
  }
  return { parsed, flags };
}

function parseVersions(raw) {
  if (!raw) return [...SUPPORTED_VERSIONS];
  const seen = new Set(), out = [];
  for (const piece of String(raw).split(',')) {
    const v = piece.trim();
    if (!v) continue;
    if (!SUPPORTED_VERSIONS.includes(v)) throw new MatrixConfigError(`Unsupported version in --versions (supported: ${SUPPORTED_VERSIONS.join(', ')})`, 'UNSUPPORTED_VERSION');
    if (!seen.has(v)) { seen.add(v); out.push(v); }
  }
  if (out.length === 0) throw new MatrixConfigError('At least one version must be specified in --versions', 'EMPTY_VERSIONS');
  return out;
}

const trimEnv = (env, key) => (typeof env?.[key] === 'string' ? env[key].trim() : '');

function loadOptionalJsonObject(filePath, envJson, fieldLabel) {
  let sourceText = envJson || '';
  if (filePath) {
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs)) throw new MatrixConfigError(`Configured file missing for ${fieldLabel}`, 'MISSING_JSON_FILE');
    sourceText = fs.readFileSync(abs, 'utf8');
  }
  if (!sourceText) return null;
  try { const parsed = JSON.parse(sourceText); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object'); return parsed; }
  catch { throw new MatrixConfigError(`Invalid JSON object in ${fieldLabel}`, filePath ? 'INVALID_JSON_FILE' : 'INVALID_JSON_ENV'); }
}

export function parseMatrixConfig(argv = process.argv.slice(2), env = process.env, defaultFluxRoot = DEFAULT_FLUX_ROOT) {
  const { parsed, flags } = parseRawArgs(argv);
  for (const key of parsed.keys()) if (!KNOWN_VALUE_FLAGS.has(key)) throw new MatrixConfigError(`Unknown flag --${key}`, 'UNKNOWN_FLAG');
  const mode = (parsed.get('mode') ?? 'offline').trim().toLowerCase();
  if (mode !== 'offline' && mode !== 'live') throw new MatrixConfigError('Invalid --mode (expected offline or live)', 'INVALID_MODE');
  const relayMode = (parsed.get('relay-mode') ?? 'none').trim().toLowerCase();
  if (relayMode !== 'none' && relayMode !== 'direct-and-relay') throw new MatrixConfigError('Invalid --relay-mode (expected none or direct-and-relay)', 'INVALID_RELAY_MODE');

  const versions = parseVersions(parsed.get('versions')), fluxRoot = path.resolve(parsed.get('flux-root') || defaultFluxRoot);
  const require1b = flags.has('require-1b'), help = flags.has('help');
  const reportOut = parsed.get('report-out') ? path.resolve(parsed.get('report-out')) : null, username = trimEnv(env, 'COMPAT_MATRIX_USER') || 'admin';
  const pluginDir = (parsed.get('plugin-dir') || trimEnv(env, 'COMPAT_MATRIX_PLUGIN_PY_DIR')).trim();
  const sidecarBin = (parsed.get('sidecar-bin') || trimEnv(env, 'COMPAT_MATRIX_SIDECAR_BIN')).trim();
  const relayPopUrlRaw = (parsed.get('relay-pop-url') || trimEnv(env, 'COMPAT_MATRIX_RELAY_POP_URL')).trim();

  const targets = {};
  if (mode === 'live' && !help) {
    for (const ver of versions) {
      const suffix = VERSION_ENV_SUFFIX[ver];
      const rawUrl = trimEnv(env, `COMPAT_MATRIX_URL_${suffix}`);
      const password = trimEnv(env, `COMPAT_MATRIX_PASS_${suffix}`);
      if (!rawUrl) throw new MatrixConfigError(`Missing required env COMPAT_MATRIX_URL_${suffix}`, 'MISSING_LIVE_URL');
      if (!password) throw new MatrixConfigError(`Missing required env COMPAT_MATRIX_PASS_${suffix}`, 'MISSING_LIVE_PASSWORD');
      targets[ver] = { url: validateStrictUrl(rawUrl, ['http:', 'https:'], `COMPAT_MATRIX_URL_${suffix}`, 'INVALID_LIVE_URL'), username, password };
    }
  }

  let relayPopUrl = null;
  let relaySessions = null;
  if (relayMode === 'direct-and-relay' && !help) {
    const missing = [];
    if (!pluginDir) missing.push('--plugin-dir / COMPAT_MATRIX_PLUGIN_PY_DIR');
    if (!sidecarBin) missing.push('--sidecar-bin / COMPAT_MATRIX_SIDECAR_BIN');
    if (!relayPopUrlRaw) missing.push('--relay-pop-url / COMPAT_MATRIX_RELAY_POP_URL');
    if (missing.length > 0) throw new MatrixConfigError(`Missing required Relay inputs: ${missing.join(', ')}`, 'MISSING_RELAY_CONFIG');
    relayPopUrl = validateStrictUrl(relayPopUrlRaw, ['ws:', 'wss:'], '--relay-pop-url', 'INVALID_RELAY_POP_URL');
    relaySessions = loadOptionalJsonObject((parsed.get('relay-session-file') || '').trim(), trimEnv(env, 'COMPAT_MATRIX_RELAY_SESSION_JSON'), '--relay-session-file / COMPAT_MATRIX_RELAY_SESSION_JSON');
    if (!relaySessions) throw new MatrixConfigError('Missing required Relay session provisioning (--relay-session-file or COMPAT_MATRIX_RELAY_SESSION_JSON)', 'MISSING_RELAY_SESSION');
  }

  const fixtures = !help
    ? loadOptionalJsonObject((parsed.get('fixtures-file') || '').trim(), trimEnv(env, 'COMPAT_MATRIX_FIXTURES_JSON'), '--fixtures-file / COMPAT_MATRIX_FIXTURES_JSON')
    : null;
  if (mode === 'live' && !help) {
    if (!fixtures) throw new MatrixConfigError('Missing required live fixture manifest (--fixtures-file or COMPAT_MATRIX_FIXTURES_JSON)', 'MISSING_FIXTURES_MANIFEST');
    for (const ver of versions) validateVersionManifest(ver, fixtures[ver], { allowCallbackGapProducer: false, mode });
  }
  return { help, mode, relayMode, versions, fluxRoot, require1b, reportOut, username, targets, fixtures: fixtures ?? {}, relay: { pluginDir: pluginDir ? path.resolve(pluginDir) : null, sidecarBin: sidecarBin ? path.resolve(sidecarBin) : null, relayPopUrl, sessions: relaySessions } };
}
