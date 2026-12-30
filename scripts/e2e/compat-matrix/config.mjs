/**
 * 3-version Hermes compatibility matrix CLI/env config & recursive output/error redactor.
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
    super(sanitizeErrorText(message));
    this.name = 'MatrixConfigError';
    this.code = code;
    this.exitCode = EXIT_CODES.CONFIG_ERROR;
  }
}

export function sanitizeErrorText(input) {
  let out = String(input ?? '');
  out = out.replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '<REDACTED_PEM>');
  out = out.replace(/\bhf_pre_[A-Za-z0-9_-]+/g, '<REDACTED>');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <REDACTED>');
  out = out.replace(/([?&](?:ticket|popticket|wsticket|token|password|pass|secret|key|auth)=)[^&\s"'<>]+/gi, '$1<REDACTED>');
  out = out.replace(/(set-cookie|cookie|authorization)\s*:\s*[^\r\n]+/gi, '$1: <REDACTED>');
  out = out.replace(/\b[0-9a-f]{64,}\b/gi, '<REDACTED_HEX>');
  out = out.replace(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d{1,5})?\b/g, (match, ip) =>
    ip === '127.0.0.1' || ip === '0.0.0.0' ? match : '<REDACTED_HOST>',
  );
  return out;
}

/** Recursively redact secrets, keys, cookies, tickets, bearer tokens, and non-loopback IPv4[:port]. */
export function sanitizeMatrixReport(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeErrorText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeMatrixReport(item));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY_RE.test(k) ? '<REDACTED>' : sanitizeMatrixReport(v);
  }
  return out;
}

function parseRawArgs(argv) {
  const parsed = new Map();
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const raw = String(argv[i] ?? '').trim();
    if (!raw) continue;
    if (!raw.startsWith('--')) throw new MatrixConfigError('Unexpected positional argument', 'UNEXPECTED_ARG');
    const eqIdx = raw.indexOf('=');
    if (eqIdx > 2) {
      parsed.set(raw.slice(2, eqIdx), raw.slice(eqIdx + 1));
      continue;
    }
    const key = raw.slice(2);
    if (key === 'require-1b' || key === 'help') {
      flags.add(key);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || String(next).startsWith('--')) {
      throw new MatrixConfigError(`Missing value for flag --${key}`, 'MISSING_FLAG_VALUE');
    }
    parsed.set(key, String(next));
    i += 1;
  }
  return { parsed, flags };
}

function parseVersions(raw) {
  if (!raw) return [...SUPPORTED_VERSIONS];
  const seen = new Set();
  const out = [];
  for (const piece of String(raw).split(',')) {
    const v = piece.trim();
    if (!v) continue;
    if (!SUPPORTED_VERSIONS.includes(v)) {
      throw new MatrixConfigError(`Unsupported version in --versions (supported: ${SUPPORTED_VERSIONS.join(', ')})`, 'UNSUPPORTED_VERSION');
    }
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  if (out.length === 0) throw new MatrixConfigError('At least one version must be specified in --versions', 'EMPTY_VERSIONS');
  return out;
}

const trimEnv = (env, key) => (typeof env?.[key] === 'string' ? env[key].trim() : '');

function validateUrlProtocol(rawUrl, allowedProtocols, fieldLabel, code) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new MatrixConfigError(`Invalid URL format for ${fieldLabel}`, code);
  }
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new MatrixConfigError(`Unsupported URL protocol for ${fieldLabel} (expected ${allowedProtocols.join(' or ')})`, code);
  }
  return parsed.toString().replace(/\/+$/, '');
}

function loadOptionalJsonObject(filePath, envJson, fieldLabel) {
  const sourceText = filePath
    ? (() => {
        const abs = path.resolve(filePath);
        if (!fs.existsSync(abs)) throw new MatrixConfigError(`Configured file missing for ${fieldLabel}`, 'MISSING_JSON_FILE');
        return fs.readFileSync(abs, 'utf8');
      })()
    : envJson || '';
  if (!sourceText) return null;
  try {
    const parsed = JSON.parse(sourceText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch {
    throw new MatrixConfigError(`Invalid JSON object in ${fieldLabel}`, filePath ? 'INVALID_JSON_FILE' : 'INVALID_JSON_ENV');
  }
}

/** Parse and fail-closed validate CLI arguments + env vars without echoing secret values. */
export function parseMatrixConfig(argv = process.argv.slice(2), env = process.env, defaultFluxRoot = DEFAULT_FLUX_ROOT) {
  const { parsed, flags } = parseRawArgs(argv);
  for (const key of parsed.keys()) {
    if (!KNOWN_VALUE_FLAGS.has(key)) throw new MatrixConfigError(`Unknown flag --${key}`, 'UNKNOWN_FLAG');
  }
  const mode = (parsed.get('mode') ?? 'offline').trim().toLowerCase();
  if (mode !== 'offline' && mode !== 'live') throw new MatrixConfigError('Invalid --mode (expected offline or live)', 'INVALID_MODE');
  const relayMode = (parsed.get('relay-mode') ?? 'none').trim().toLowerCase();
  if (relayMode !== 'none' && relayMode !== 'direct-and-relay') {
    throw new MatrixConfigError('Invalid --relay-mode (expected none or direct-and-relay)', 'INVALID_RELAY_MODE');
  }

  const versions = parseVersions(parsed.get('versions'));
  const fluxRoot = path.resolve(parsed.get('flux-root') || defaultFluxRoot);
  const require1b = flags.has('require-1b');
  const help = flags.has('help');
  const reportOut = parsed.get('report-out') ? path.resolve(parsed.get('report-out')) : null;
  const username = trimEnv(env, 'COMPAT_MATRIX_USER') || 'admin';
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
      targets[ver] = { url: validateUrlProtocol(rawUrl, ['http:', 'https:'], `COMPAT_MATRIX_URL_${suffix}`, 'INVALID_LIVE_URL'), username, password };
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
    relayPopUrl = validateUrlProtocol(relayPopUrlRaw, ['ws:', 'wss:'], '--relay-pop-url', 'INVALID_RELAY_POP_URL');
    relaySessions = loadOptionalJsonObject(
      (parsed.get('relay-session-file') || '').trim(),
      trimEnv(env, 'COMPAT_MATRIX_RELAY_SESSION_JSON'),
      '--relay-session-file / COMPAT_MATRIX_RELAY_SESSION_JSON',
    );
    if (!relaySessions) {
      throw new MatrixConfigError('Missing required Relay session provisioning (--relay-session-file or COMPAT_MATRIX_RELAY_SESSION_JSON)', 'MISSING_RELAY_SESSION');
    }
  }

  const fixtures = !help
    ? loadOptionalJsonObject((parsed.get('fixtures-file') || '').trim(), trimEnv(env, 'COMPAT_MATRIX_FIXTURES_JSON'), '--fixtures-file / COMPAT_MATRIX_FIXTURES_JSON')
    : null;

  return {
    help,
    mode,
    relayMode,
    versions,
    fluxRoot,
    require1b,
    reportOut,
    username,
    targets,
    fixtures: fixtures ?? {},
    relay: { pluginDir: pluginDir ? path.resolve(pluginDir) : null, sidecarBin: sidecarBin ? path.resolve(sidecarBin) : null, relayPopUrl, sessions: relaySessions },
  };
}
