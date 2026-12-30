#!/usr/bin/env node
/**
 * Reusable 3-version Hermes Agent compatibility matrix runner (v0.22.5 / v1.0.7 / v1.1.2).
 * Supports deterministic zero-VPS offline mode (--mode=offline) and live direct/relay mode (--mode=live).
 * (scripts/e2e/compat-matrix-runner.mjs)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectKnownSecrets,
  EXIT_CODES,
  MatrixConfigError,
  parseMatrixConfig,
  sanitizeErrorText,
  sanitizeMatrixReport,
  summarizeExternalError,
} from './compat-matrix/config.mjs';
import { startMock3VerGateway, startMockProxyAndHitCounter } from './compat-matrix/mock-3ver-gateways.mjs';
import { loadClientModules, runProxyBoundaryProbes, runVersionProbes } from './compat-matrix/probes.mjs';
import {
  resolveRelaySessionForVersion,
  runCapabilityStoreChecks,
  runRelayPathProbe,
} from './compat-matrix/relay-session.mjs';

const USAGE = [
  'Usage: node scripts/e2e/compat-matrix-runner.mjs [options]',
  '  --mode=offline|live                    Execution mode (default: offline)',
  '  --versions=v0.22.5,v1.0.7,v1.1.2       Subset of versions to verify',
  '  --flux-root=<abs-path>                 Path to compiled hermes-flux checkout',
  '  --require-1b                           Fail closed (exit 2) if 1B exports are absent',
  '  --relay-mode=none|direct-and-relay     Relay verification mode (default: none)',
  '  --plugin-dir=<abs-path>                Relay plugin checkout (COMPAT_MATRIX_PLUGIN_PY_DIR)',
  '  --sidecar-bin=<abs-path>               Sidecar binary path (COMPAT_MATRIX_SIDECAR_BIN)',
  '  --relay-pop-url=<ws(s)://...>          Loopback POP WS URL (COMPAT_MATRIX_RELAY_POP_URL)',
  '  --relay-session-file=<abs-path>        Relay session JSON (or COMPAT_MATRIX_RELAY_SESSION_JSON)',
  '  --fixtures-file=<abs-path>             Per-version fixture manifest JSON (required in live mode)',
  '  --report-out=<abs-path>                Optional redacted JSON report path',
].join('\n');

function validateLiveRelayArtifacts(relay) {
  if (!relay.pluginDir || !fs.existsSync(relay.pluginDir)) {
    throw new MatrixConfigError('Configured --plugin-dir does not exist', 'MISSING_RELAY_PLUGIN');
  }
  if (!relay.sidecarBin || !fs.existsSync(relay.sidecarBin)) {
    throw new MatrixConfigError('Configured --sidecar-bin does not exist', 'MISSING_SIDECAR_BIN');
  }
}

export function formatSummaryTable(report, knownSecrets = []) {
  const safe = sanitizeMatrixReport(report, knownSecrets);
  const lines = [`Compat Matrix Runner [${safe.mode} | relay=${safe.relayMode}] -> ${safe.ok ? 'PASS' : 'FAIL'}`];
  for (const check of safe.checks ?? []) {
    lines.push(`  ${check.ok ? 'PASS' : 'FAIL'}  ${check.id}${check.error ? ` (${check.error})` : ''}`);
  }
  return lines.join('\n');
}

export async function runCompatMatrix(argv = process.argv.slice(2), env = process.env, runtimeOpts = {}) {
  let config;
  try {
    config = parseMatrixConfig(argv, env);
  } catch (err) {
    if (err instanceof MatrixConfigError) {
      const safeMsg = sanitizeErrorText(err.message);
      return {
        exitCode: EXIT_CODES.CONFIG_ERROR,
        error: safeMsg,
        report: sanitizeMatrixReport({
          schemaVersion: 1,
          redacted: true,
          ok: false,
          errorCode: err.code,
          error: safeMsg,
          checks: [],
        }),
      };
    }
    throw err;
  }

  if (config.help) return { exitCode: EXIT_CODES.OK, helpText: USAGE, report: null };
  const knownSecrets = collectKnownSecrets(config);

  let modules;
  const resolvedRelaySessions = new Map();
  try {
    if (config.relayMode === 'direct-and-relay') {
      validateLiveRelayArtifacts(config.relay);
      for (const ver of config.versions) {
        resolvedRelaySessions.set(ver, resolveRelaySessionForVersion(ver, config.relay));
      }
    }
    modules = await loadClientModules(config.fluxRoot, { require1b: config.require1b });
  } catch (err) {
    if (err instanceof MatrixConfigError) {
      const safeMsg = sanitizeErrorText(err.message, knownSecrets);
      return {
        exitCode: EXIT_CODES.CONFIG_ERROR,
        error: safeMsg,
        report: sanitizeMatrixReport(
          { schemaVersion: 1, redacted: true, ok: false, mode: config.mode, relayMode: config.relayMode, errorCode: err.code, error: safeMsg, checks: [] },
          knownSecrets,
        ),
      };
    }
    throw err;
  }

  const checks = [];
  const snapshotsByVersion = new Map();
  let allPassed = true;

  for (const version of config.versions) {
    let mockGw = null;
    try {
      const target =
        config.mode === 'offline'
          ? ((mockGw = await startMock3VerGateway(version)), { url: mockGw.url, username: mockGw.username, password: mockGw.password })
          : config.targets[version];
      const versionFixtures = config.mode === 'offline' ? mockGw.fixtures : (config.fixtures?.[version] ?? null);

      let directResult = null;
      let directErrInfo = null;
      try {
        directResult = await runVersionProbes({
          version,
          baseUrl: target.url,
          username: target.username,
          password: target.password,
          modules,
          mode: config.mode,
          fixtures: versionFixtures,
          ...(typeof runtimeOpts.deadlineMs === 'number' ? { deadlineMs: runtimeOpts.deadlineMs } : {}),
        });
        if (directResult?.statusSnapshot) snapshotsByVersion.set(version, directResult.statusSnapshot);
      } catch (err) {
        directErrInfo = summarizeExternalError(`direct:${version}`, err, 'DIRECT_PROBE_FAILED');
      }

      let relayResult = null;
      let relayErrInfo = null;
      if (config.relayMode === 'direct-and-relay') {
        if (!directResult?.ok || directErrInfo) {
          const skipCode = directErrInfo?.code === 'FIXTURE_MISMATCH' ? 'PREFLIGHT_ABORTED' : 'DIRECT_FAILED_SKIPPED';
          relayErrInfo = { phase: `relay:${version}`, status: null, code: skipCode, summary: `relay:${version}:${skipCode}` };
        } else {
          try {
            relayResult = await runRelayPathProbe({
              version,
              relaySession: resolvedRelaySessions.get(version),
              username: target.username,
              password: target.password,
              modules,
              fixtures: versionFixtures,
              ...(typeof runtimeOpts.deadlineMs === 'number' ? { deadlineMs: runtimeOpts.deadlineMs } : {}),
            });
          } catch (err) {
            relayErrInfo = summarizeExternalError(`relay:${version}`, err, 'RELAY_PROBE_FAILED');
          }
        }
      }

      const versionOk =
        Boolean(directResult?.ok) &&
        !directErrInfo &&
        (config.relayMode !== 'direct-and-relay' || (Boolean(relayResult?.ok) && !relayErrInfo));
      if (!versionOk) allPassed = false;

      checks.push({
        id: `matrix-${version}`,
        ok: versionOk,
        direct: directErrInfo ? { ok: false, errorInfo: directErrInfo } : directResult,
        ...(config.relayMode === 'direct-and-relay'
          ? { relay: relayErrInfo ? { ok: false, errorInfo: relayErrInfo } : relayResult }
          : {}),
        ...(directErrInfo || relayErrInfo
          ? { error: [directErrInfo?.summary, relayErrInfo?.summary].filter(Boolean).join('; ') }
          : {}),
      });
    } finally {
      if (mockGw) await mockGw.close();
    }
  }

  if (modules.has1b && snapshotsByVersion.has('v1.1.2')) {
    try {
      const store = modules.core.createGatewayCapabilityStore();
      const capDetail = runCapabilityStoreChecks({
        capabilityStore: store,
        gatewayId: 'gw-compat-1d',
        v112Snapshot: snapshotsByVersion.get('v1.1.2'),
        v0225Snapshot: snapshotsByVersion.get('v0.22.5') ?? null,
      });
      checks.push({ id: 'capability-store-1b-switch-and-downgrade', ok: true, detail: capDetail });
    } catch (err) {
      allPassed = false;
      const errInfo = summarizeExternalError('capability-store', err, 'CAPABILITY_CHECK_FAILED');
      checks.push({ id: 'capability-store-1b-switch-and-downgrade', ok: false, errorInfo: errInfo, error: errInfo.summary });
    }
  }

  if (config.mode === 'offline') {
    const mockProxy = await startMockProxyAndHitCounter();
    try {
      const proxyDetail = await runProxyBoundaryProbes({ proxyUrl: mockProxy.proxyUrl, getStats: mockProxy.getStats });
      checks.push({ id: 'proxy-boundary-offline', ok: true, detail: proxyDetail });
    } catch (err) {
      allPassed = false;
      const errInfo = summarizeExternalError('proxy-boundary', err, 'PROXY_BOUNDARY_FAILED');
      checks.push({ id: 'proxy-boundary-offline', ok: false, errorInfo: errInfo, error: errInfo.summary });
    } finally {
      await mockProxy.close();
    }
  }

  const report = sanitizeMatrixReport(
    {
      schemaVersion: 1,
      redacted: true,
      generatedAtUtc: new Date().toISOString(),
      mode: config.mode,
      relayMode: config.relayMode,
      versions: config.versions,
      has1bExports: modules.has1b,
      ok: allPassed,
      checks,
    },
    knownSecrets,
  );

  if (config.reportOut) {
    fs.mkdirSync(path.dirname(config.reportOut), { recursive: true });
    fs.writeFileSync(config.reportOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return { exitCode: allPassed ? EXIT_CODES.OK : EXIT_CODES.PROBE_FAIL, report };
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  if (!fs.existsSync(entry)) return false;
  return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
}

if (isMainEntry()) {
  runCompatMatrix(process.argv.slice(2), process.env)
    .then((res) => {
      if (res.helpText) console.log(res.helpText);
      else if (res.report && Array.isArray(res.report.checks) && res.report.checks.length > 0) console.log(formatSummaryTable(res.report));
      else if (res.error) console.error(`[compat-matrix] ${sanitizeErrorText(res.error)}`);
      process.exitCode = res.exitCode;
    })
    .catch((err) => {
      const info = summarizeExternalError('runner', err, 'RUNNER_FATAL');
      console.error(`[compat-matrix] fatal: ${info.summary}`);
      process.exitCode = EXIT_CODES.PROBE_FAIL;
    });
}
