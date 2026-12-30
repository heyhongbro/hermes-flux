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
  EXIT_CODES,
  MatrixConfigError,
  parseMatrixConfig,
  sanitizeErrorText,
  sanitizeMatrixReport,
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
  '  --fixtures-file=<abs-path>             Optional live fixtures JSON (or COMPAT_MATRIX_FIXTURES_JSON)',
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

function formatSummaryTable(report) {
  const safe = sanitizeMatrixReport(report);
  const lines = [
    `Compat Matrix Runner [${safe.mode} | relay=${safe.relayMode}] -> ${safe.ok ? 'PASS' : 'FAIL'}`,
  ];
  for (const check of safe.checks ?? []) {
    lines.push(`  ${check.ok ? 'PASS' : 'FAIL'}  ${check.id}${check.error ? ` (${check.error})` : ''}`);
  }
  return lines.join('\n');
}

export async function runCompatMatrix(argv = process.argv.slice(2), env = process.env) {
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

  if (config.help) {
    return { exitCode: EXIT_CODES.OK, helpText: USAGE, report: null };
  }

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
      const safeMsg = sanitizeErrorText(err.message);
      return {
        exitCode: EXIT_CODES.CONFIG_ERROR,
        error: safeMsg,
        report: sanitizeMatrixReport({
          schemaVersion: 1,
          redacted: true,
          ok: false,
          mode: config.mode,
          relayMode: config.relayMode,
          errorCode: err.code,
          error: safeMsg,
          checks: [],
        }),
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
          ? ((mockGw = await startMock3VerGateway(version)),
            { url: mockGw.url, username: mockGw.username, password: mockGw.password })
          : config.targets[version];

      const versionFixtures = config.fixtures?.[version] ?? config.fixtures?.default ?? {};
      let directResult = null;
      let directError = null;
      try {
        directResult = await runVersionProbes({
          version,
          baseUrl: target.url,
          username: target.username,
          password: target.password,
          modules,
          mode: config.mode,
          fixtures: versionFixtures,
          onEmitGapEvents: mockGw
            ? (sid) => {
                mockGw.emitSessionEvent(sid, { seq: 2, eventId: 'ev-2', kind: 'message.delta', payload: { text: 'gap-1' } });
                mockGw.emitSessionEvent(sid, { seq: 3, eventId: 'ev-3', kind: 'message.delta', payload: { text: 'gap-2' } });
              }
            : undefined,
        });
        if (directResult?.statusSnapshot) {
          snapshotsByVersion.set(version, directResult.statusSnapshot);
        }
      } catch (err) {
        directError = sanitizeErrorText(err instanceof Error ? err.message : String(err));
      }

      let relayResult = null;
      let relayError = null;
      if (config.relayMode === 'direct-and-relay') {
        try {
          relayResult = await runRelayPathProbe({
            version,
            relaySession: resolvedRelaySessions.get(version),
            username: target.username,
            password: target.password,
            modules,
          });
        } catch (err) {
          relayError = sanitizeErrorText(err instanceof Error ? err.message : String(err));
        }
      }

      const versionOk =
        Boolean(directResult?.ok) &&
        !directError &&
        (config.relayMode !== 'direct-and-relay' || (Boolean(relayResult?.ok) && !relayError));
      if (!versionOk) allPassed = false;

      checks.push({
        id: `matrix-${version}`,
        ok: versionOk,
        direct: directError ? { ok: false, error: directError } : directResult,
        ...(config.relayMode === 'direct-and-relay'
          ? { relay: relayError ? { ok: false, error: relayError } : relayResult }
          : {}),
        ...(directError || relayError
          ? { error: [directError && `direct: ${directError}`, relayError && `relay: ${relayError}`].filter(Boolean).join('; ') }
          : {}),
      });
    } finally {
      if (mockGw) {
        await mockGw.close();
      }
    }
  }

  if (modules.has1b && snapshotsByVersion.has('v1.1.2') && snapshotsByVersion.has('v0.22.5')) {
    try {
      const store = modules.core.createGatewayCapabilityStore();
      const capDetail = runCapabilityStoreChecks({
        capabilityStore: store,
        gatewayId: 'gw-compat-1d',
        v112Status: snapshotsByVersion.get('v1.1.2'),
        v0225Status: snapshotsByVersion.get('v0.22.5'),
      });
      checks.push({ id: 'capability-store-1b-switch-and-downgrade', ok: true, detail: capDetail });
    } catch (err) {
      allPassed = false;
      checks.push({
        id: 'capability-store-1b-switch-and-downgrade',
        ok: false,
        error: sanitizeErrorText(err instanceof Error ? err.message : String(err)),
      });
    }
  }

  if (config.mode === 'offline') {
    const mockProxy = await startMockProxyAndHitCounter();
    try {
      const proxyDetail = await runProxyBoundaryProbes({
        proxyUrl: mockProxy.proxyUrl,
        getStats: mockProxy.getStats,
      });
      checks.push({ id: 'proxy-boundary-offline', ok: true, detail: proxyDetail });
    } catch (err) {
      allPassed = false;
      checks.push({
        id: 'proxy-boundary-offline',
        ok: false,
        error: sanitizeErrorText(err instanceof Error ? err.message : String(err)),
      });
    } finally {
      await mockProxy.close();
    }
  }

  const report = sanitizeMatrixReport({
    schemaVersion: 1,
    redacted: true,
    generatedAtUtc: new Date().toISOString(),
    mode: config.mode,
    relayMode: config.relayMode,
    versions: config.versions,
    has1bExports: modules.has1b,
    ok: allPassed,
    checks,
  });

  if (config.reportOut) {
    fs.mkdirSync(path.dirname(config.reportOut), { recursive: true });
    fs.writeFileSync(config.reportOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  return {
    exitCode: allPassed ? EXIT_CODES.OK : EXIT_CODES.PROBE_FAIL,
    report,
  };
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
      if (res.helpText) {
        console.log(res.helpText);
      } else if (res.report && Array.isArray(res.report.checks) && res.report.checks.length > 0) {
        console.log(formatSummaryTable(res.report));
      } else if (res.error) {
        console.error(`[compat-matrix] ${sanitizeErrorText(res.error)}`);
      }
      process.exitCode = res.exitCode;
    })
    .catch((err) => {
      console.error(`[compat-matrix] fatal: ${sanitizeErrorText(err instanceof Error ? err.message : String(err))}`);
      process.exitCode = EXIT_CODES.PROBE_FAIL;
    });
}
