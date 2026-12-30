/**
 * 3-version Hermes compatibility matrix CLI/env config & recursive secret redactor.
 * (scripts/e2e/compat-matrix/config.mjs)
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FLUX_ROOT = path.resolve(HERE, '../../..');

export const SUPPORTED_VERSIONS = Object.freeze(['v0.22.5', 'v1.0.7', 'v1.1.2']);

export const EXIT_CODES = Object.freeze({
  OK: 0,
  PROBE_FAIL: 1,
  CONFIG_ERROR: 2,
});

const VERSION_ENV_SUFFIX = Object.freeze({
  'v0.22.5': 'V0225',
  'v1.0.7': 'V107',
  'v1.1.2': 'V112',
});

const SENSITIVE_KEY_RE =
  /^(?:password|pass|passwd|cookie|set-cookie|setcookie|ticket|authorization|token|secret|privkey|privatekey|preauthkey|authkey)$/i;

export class MatrixConfigError extends Error {
  constructor(message, code = 'INVALID_CONFIG') {
    super(message);
    this.name = 'MatrixConfigError';
    this.code = code;
    this.exitCode = EXIT_CODES.CONFIG_ERROR;
  }
}

function parseRawArgs(argv) {
  const parsed = new Map();
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const raw = String(argv[i] ?? '').trim();
    if (!raw) continue;
    if (!raw.startsWith('--')) {
      throw new MatrixConfigError(`Unexpected positional argument: ${raw}`);
    }
    const eqIdx = raw.indexOf('=');
    if (eqIdx > 2) {
      const key = raw.slice(2, eqIdx);
      const val = raw.slice(eqIdx + 1);
      parsed.set(key, val);
      continue;
    }
    const key = raw.slice(2);
    if (key === 'require-1b' || key === 'help') {
      flags.add(key);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || String(next).startsWith('--')) {
      throw new MatrixConfigError(`Missing value for flag --${key}`);
    }
    parsed.set(key, String(next));
    i += 1;
  }
  return { parsed, flags };
}

const KNOWN_VALUE_FLAGS = new Set([
  'mode',
  'versions',
  'flux-root',
  'relay-mode',
  'plugin-dir',
  'sidecar-bin',
  'relay-pop-url',
  'report-out',
]);

function parseVersions(raw) {
  if (!raw) return [...SUPPORTED_VERSIONS];
  const seen = new Set();
  const out = [];
  for (const piece of String(raw).split(',')) {
    const v = piece.trim();
    if (!v) continue;
    if (!SUPPORTED_VERSIONS.includes(v)) {
      throw new MatrixConfigError(
        `Unsupported version "${v}". Supported versions: ${SUPPORTED_VERSIONS.join(', ')}`,
        'UNSUPPORTED_VERSION',
      );
    }
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  if (out.length === 0) {
    throw new MatrixConfigError('At least one version must be specified in --versions');
  }
  return out;
}

function trimEnv(env, key) {
  const val = env?.[key];
  return typeof val === 'string' ? val.trim() : '';
}

/**
 * Parse and fail-closed validate CLI arguments + environment variables.
 * Never defaults to real host IPs, credentials, or tokens.
 */
export function parseMatrixConfig(
  argv = process.argv.slice(2),
  env = process.env,
  defaultFluxRoot = DEFAULT_FLUX_ROOT,
) {
  const { parsed, flags } = parseRawArgs(argv);
  for (const key of parsed.keys()) {
    if (!KNOWN_VALUE_FLAGS.has(key)) {
      throw new MatrixConfigError(`Unknown flag --${key}`);
    }
  }

  const mode = (parsed.get('mode') ?? 'offline').trim().toLowerCase();
  if (mode !== 'offline' && mode !== 'live') {
    throw new MatrixConfigError(`Invalid --mode "${mode}". Expected offline or live`);
  }

  const relayMode = (parsed.get('relay-mode') ?? 'none').trim().toLowerCase();
  if (relayMode !== 'none' && relayMode !== 'direct-and-relay') {
    throw new MatrixConfigError(`Invalid --relay-mode "${relayMode}". Expected none or direct-and-relay`);
  }

  const versions = parseVersions(parsed.get('versions'));
  const fluxRoot = path.resolve(parsed.get('flux-root') || defaultFluxRoot);
  const require1b = flags.has('require-1b');
  const help = flags.has('help');
  const reportOutRaw = parsed.get('report-out') || '';
  const reportOut = reportOutRaw ? path.resolve(reportOutRaw) : null;

  const username = trimEnv(env, 'COMPAT_MATRIX_USER') || 'admin';
  const pluginDir = (parsed.get('plugin-dir') || trimEnv(env, 'COMPAT_MATRIX_PLUGIN_PY_DIR')).trim();
  const sidecarBin = (parsed.get('sidecar-bin') || trimEnv(env, 'COMPAT_MATRIX_SIDECAR_BIN')).trim();
  const relayPopUrl = (parsed.get('relay-pop-url') || trimEnv(env, 'COMPAT_MATRIX_RELAY_POP_URL')).trim();

  const targets = {};
  if (mode === 'live' && !help) {
    for (const ver of versions) {
      const suffix = VERSION_ENV_SUFFIX[ver];
      const url = trimEnv(env, `COMPAT_MATRIX_URL_${suffix}`);
      const password = trimEnv(env, `COMPAT_MATRIX_PASS_${suffix}`);
      if (!url) {
        throw new MatrixConfigError(
          `Missing required env COMPAT_MATRIX_URL_${suffix} for live ${ver} run`,
          'MISSING_LIVE_URL',
        );
      }
      if (!password) {
        throw new MatrixConfigError(
          `Missing required env COMPAT_MATRIX_PASS_${suffix} for live ${ver} run`,
          'MISSING_LIVE_PASSWORD',
        );
      }
      let normalizedUrl;
      try {
        normalizedUrl = new URL(url).toString().replace(/\/+$/, '');
      } catch {
        throw new MatrixConfigError(
          `Invalid URL in COMPAT_MATRIX_URL_${suffix}`,
          'INVALID_LIVE_URL',
        );
      }
      targets[ver] = { url: normalizedUrl, username, password };
    }
  }

  if (relayMode === 'direct-and-relay' && !help) {
    const missing = [];
    if (!pluginDir) missing.push('--plugin-dir / COMPAT_MATRIX_PLUGIN_PY_DIR');
    if (!sidecarBin) missing.push('--sidecar-bin / COMPAT_MATRIX_SIDECAR_BIN');
    if (!relayPopUrl) missing.push('--relay-pop-url / COMPAT_MATRIX_RELAY_POP_URL');
    if (missing.length > 0) {
      throw new MatrixConfigError(
        `Missing required Relay inputs for --relay-mode=direct-and-relay: ${missing.join(', ')}`,
        'MISSING_RELAY_CONFIG',
      );
    }
  }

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
    relay: {
      pluginDir: pluginDir ? path.resolve(pluginDir) : null,
      sidecarBin: sidecarBin ? path.resolve(sidecarBin) : null,
      relayPopUrl: relayPopUrl || null,
    },
  };
}

function redactString(input) {
  let out = String(input);
  out = out.replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '<REDACTED_PEM>');
  out = out.replace(/\bhf_pre_[A-Za-z0-9_-]+/g, '<REDACTED>');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <REDACTED>');
  out = out.replace(/([?&](?:ticket|token|password|pass)=)[^&\s"'<>]+/gi, '$1<REDACTED>');
  out = out.replace(/(set-cookie|cookie)\s*:\s*[^\r\n]+/gi, '$1: <REDACTED>');
  out = out.replace(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g, (match) => {
    if (match === '127.0.0.1' || match === '0.0.0.0') return match;
    return '<REDACTED_HOST>';
  });
  return out;
}

/**
 * Recursively redact credentials, cookies, tickets, bearer tokens, and non-loopback IPv4 literals.
 */
export function sanitizeMatrixReport(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeMatrixReport(item));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '<REDACTED>';
    } else {
      out[k] = sanitizeMatrixReport(v);
    }
  }
  return out;
}
