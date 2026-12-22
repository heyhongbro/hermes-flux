import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HermesGatewayClient,
  RELAY_PLUGIN_NAME,
  RELAY_PLUGIN_REPO_URL,
  compareSemver,
  evaluatePluginUpdateFromGatewayData,
  formatPluginVersionOrRef,
  isCommitSha,
  resolveManualPluginUpdateCommand,
  summarizeGatewayPluginUpdates,
} from '../../dist/index.js';

const SHA_OLD = '1111111111111111111111111111111111111111';
const SHA_NEW = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

test('HermesGatewayClient allocates 120s timeout budget for plugins.manage', () => {
  assert.equal(HermesGatewayClient.LONG_RUNNING_METHOD_TIMEOUT_MS['plugins.manage'], 120_000);
});

test('formatPluginVersionOrRef formats SemVer with v prefix and 40-char SHAs as short 7-char refs without v prefix', () => {
  assert.equal(isCommitSha(SHA_NEW), true);
  assert.equal(isCommitSha('0.1.9'), false);
  assert.equal(formatPluginVersionOrRef('0.1.9'), 'v0.1.9');
  assert.equal(formatPluginVersionOrRef('v0.1.10'), 'v0.1.10');
  assert.equal(formatPluginVersionOrRef(SHA_NEW), 'a1b2c3d');
  assert.equal(formatPluginVersionOrRef(SHA_NEW).startsWith('v'), false);
  assert.equal(formatPluginVersionOrRef(''), '—');
  assert.equal(compareSemver('0.1.10', '0.1.9'), 1);
  assert.equal(compareSemver('0.1.9', '0.1.9'), 0);
});

test('resolveManualPluginUpdateCommand branches cleanly by provenance class and restartOnly flag', () => {
  assert.equal(
    resolveManualPluginUpdateCommand({ provenanceClass: 'git' }),
    `hermes plugins update ${RELAY_PLUGIN_NAME} && hermes gateway restart`,
  );
  assert.equal(
    resolveManualPluginUpdateCommand({ provenanceClass: 'catalog' }),
    `hermes plugins update ${RELAY_PLUGIN_NAME} && hermes gateway restart`,
  );
  assert.equal(
    resolveManualPluginUpdateCommand({ provenanceClass: 'manual' }),
    `hermes plugins install ${RELAY_PLUGIN_REPO_URL} --force && hermes gateway restart`,
  );
  assert.equal(
    resolveManualPluginUpdateCommand({ provenanceClass: 'self_cloned', reason: 'dev checkout' }),
    `hermes plugins adopt ${RELAY_PLUGIN_NAME} && hermes plugins update ${RELAY_PLUGIN_NAME} && hermes gateway restart`,
  );
  assert.equal(
    resolveManualPluginUpdateCommand({
      provenanceClass: 'self_cloned',
      reason: 'linked to /workspace/hermes-flux-relay-plugin — pull inside that repo',
    }),
    'git pull && hermes gateway restart',
  );
  assert.equal(
    resolveManualPluginUpdateCommand({ provenanceClass: 'pinned', pinnedSha: SHA_OLD }),
    `hermes plugins update ${RELAY_PLUGIN_NAME} --ref ${SHA_OLD} && hermes gateway restart`,
  );
  assert.equal(
    resolveManualPluginUpdateCommand({ provenanceClass: 'git', restartOnly: true }),
    'hermes gateway restart',
  );
});

test('evaluatePluginUpdateFromGatewayData classifies git, catalog, manual, self_cloned, pinned, min_hermes, and legacy', () => {
  const gitUpdatable = evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_direct_1',
    row: {
      name: RELAY_PLUGIN_NAME,
      version: '0.1.9',
      source: 'git',
      installed_sha: SHA_OLD,
      update_available: true,
      update_target: SHA_NEW,
    },
    checkRow: {
      name: RELAY_PLUGIN_NAME,
      class: 'git',
      current: SHA_OLD,
      latest: SHA_NEW,
      update_available: true,
    },
    nowMs: 1_000,
  });
  assert.equal(gitUpdatable.installed, true);
  assert.equal(gitUpdatable.provenanceClass, 'git');
  assert.equal(gitUpdatable.autoUpdateSupported, true);
  assert.equal(gitUpdatable.updateAvailable, true);
  assert.equal(gitUpdatable.updateTarget, SHA_NEW);
  assert.equal(gitUpdatable.phase, 'available');

  const catalogUpdatable = evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_relay_1',
    row: {
      name: RELAY_PLUGIN_NAME,
      version: '0.1.9',
      source: 'catalog',
      catalog_version: '0.1.10',
      update_available: true,
    },
    checkRow: {
      name: RELAY_PLUGIN_NAME,
      class: 'catalog',
      current: '0.1.9',
      latest: '0.1.10',
      update_available: true,
    },
    nowMs: 2_000,
  });
  assert.equal(catalogUpdatable.provenanceClass, 'catalog');
  assert.equal(catalogUpdatable.autoUpdateSupported, true);
  assert.equal(catalogUpdatable.latestVersion, '0.1.10');
  assert.equal(catalogUpdatable.phase, 'available');

  const manualWithLatestManifest = evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_manual',
    row: { name: RELAY_PLUGIN_NAME, version: '0.1.8', source: 'user' },
    checkRow: {
      name: RELAY_PLUGIN_NAME,
      class: 'manual',
      current: '0.1.8',
      latest: null,
      update_available: null,
      needs_fixing: 'legacy install',
    },
    latestManifest: { version: '0.1.10' },
    nowMs: 3_000,
  });
  assert.equal(manualWithLatestManifest.provenanceClass, 'manual');
  assert.equal(manualWithLatestManifest.autoUpdateSupported, false);
  assert.equal(manualWithLatestManifest.updateAvailable, true);
  assert.equal(manualWithLatestManifest.latestVersion, '0.1.10');
  assert.equal(manualWithLatestManifest.phase, 'manual_required');
  assert.ok(manualWithLatestManifest.manualCommand?.includes('--force'));

  const minHermesBlocked = evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_min_hermes',
    row: { name: RELAY_PLUGIN_NAME, version: '0.1.9', source: 'git' },
    checkRow: {
      name: RELAY_PLUGIN_NAME,
      class: 'git',
      current: '0.1.9',
      latest: '0.2.0',
      update_available: true,
      min_hermes: '0.25.0',
    },
  });
  assert.equal(minHermesBlocked.autoUpdateSupported, false);
  assert.equal(minHermesBlocked.minHermes, '0.25.0');
  assert.equal(minHermesBlocked.phase, 'manual_required');

  const legacyFallback = evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_legacy',
    row: { name: RELAY_PLUGIN_NAME, version: '0.1.8' },
    legacyDetected: true,
    latestManifest: { version: '0.1.9' },
  });
  assert.equal(legacyFallback.provenanceClass, 'legacy');
  assert.equal(legacyFallback.autoUpdateSupported, false);
  assert.equal(legacyFallback.updateAvailable, true);
});

test('summarizeGatewayPluginUpdates aggregates Direct and Relay gateways equally without hasRelay gating', () => {
  const states = new Map([
    [
      'gw_direct',
      evaluatePluginUpdateFromGatewayData({
        gatewayId: 'gw_direct',
        row: { name: RELAY_PLUGIN_NAME, version: '0.1.9', source: 'git' },
        checkRow: { name: RELAY_PLUGIN_NAME, class: 'git', current: SHA_OLD, latest: SHA_NEW, update_available: true },
      }),
    ],
    [
      'gw_relay',
      evaluatePluginUpdateFromGatewayData({
        gatewayId: 'gw_relay',
        row: { name: RELAY_PLUGIN_NAME, version: '0.1.9', source: 'catalog' },
        checkRow: { name: RELAY_PLUGIN_NAME, class: 'catalog', current: '0.1.9', latest: '0.1.9', update_available: false },
      }),
    ],
  ]);

  const summary = summarizeGatewayPluginUpdates(states, [
    { id: 'gw_direct', name: 'Office Direct', enabled: true, hasRelay: false, routeKind: 'direct' },
    { id: 'gw_relay', name: 'Cloud Relay', enabled: true, hasRelay: true, routeKind: 'relay' },
  ]);

  assert.equal(summary.hasUpdates, true);
  assert.equal(summary.updateAvailableCount, 1);
  assert.equal(summary.primaryGatewayId, 'gw_direct');
  assert.equal(summary.items.length, 2);
});

test('fetchLatestPluginManifest parses version/tag cleanly and fails closed on HTTP/network errors', async () => {
  const { fetchLatestPluginManifest } = await import('../../dist/gateway/pluginUpdate.js');
  const okManifest = await fetchLatestPluginManifest(async () => ({
    ok: true,
    json: async () => ({ version: '0.1.10', tag: 'v0.1.10' }),
  }));
  assert.deepEqual(okManifest, { version: '0.1.10', tag: 'v0.1.10' });

  const badFields = await fetchLatestPluginManifest(async () => ({
    ok: true,
    json: async () => ({ version: 123, tag: null }),
  }));
  assert.deepEqual(badFields, { version: null, tag: null });

  const notFound = await fetchLatestPluginManifest(async () => ({
    ok: false,
    json: async () => ({}),
  }));
  assert.equal(notFound, null);

  const networkErr = await fetchLatestPluginManifest(async () => {
    throw new Error('offline');
  });
  assert.equal(networkErr, null);

  const prevFetch = globalThis.fetch;
  globalThis.fetch = undefined;
  try {
    assert.equal(await fetchLatestPluginManifest(), null);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('branch matrix: provenance, version formatting, scan findings, evaluation, and summary Record input', async () => {
  const mod = await import('../../dist/gateway/pluginUpdate.js');
  assert.equal(mod.formatPluginVersionOrRef(undefined), '—');
  assert.equal(mod.formatPluginVersionOrRef('abc1234'), 'abc1234');
  assert.equal(mod.formatPluginVersionOrRef('v2.1.0'), 'v2.1.0');
  assert.equal(mod.formatPluginVersionOrRef('main-tip'), 'main-tip');

  assert.equal(mod.normalizePluginProvenanceClass(null, false), 'unknown');
  assert.equal(mod.normalizePluginProvenanceClass('custom-source', false), 'unknown');

  assert.match(
    mod.resolveManualPluginUpdateCommand({ provenanceClass: 'pinned' }),
    /hermes plugins update hermes-flux-relay && hermes gateway restart/,
  );
  assert.match(
    mod.resolveManualPluginUpdateCommand({ provenanceClass: 'unknown' }),
    /--force/,
  );

  assert.deepEqual(mod.normalizeScanFindings(null), []);
  const normFindings = mod.normalizeScanFindings([
    { code: 'E01', path: 'x.py' },
    { severity: 'low', category: 'misc', message: 'note', line: 9 },
  ]);
  assert.equal(normFindings[0].code, 'E01');
  assert.equal(normFindings[0].message, 'E01');
  assert.equal(normFindings[1].line, 9);

  assert.equal(mod.evaluatePluginUpdateFromGatewayData({ gatewayId: 'empty' }).installed, false);
  const shaCheck = mod.evaluatePluginUpdateFromGatewayData({
    gatewayId: 'sha',
    row: { name: 'hermes-flux-relay', source: 'catalog', update_available: true },
    checkRow: {
      name: 'hermes-flux-relay',
      class: 'catalog',
      current: '1111abcd',
      latest: '0.2.0',
      update_available: true,
      reason: 'catalog drift',
    },
    latestManifest: { version: '0.2.1' },
  });
  assert.equal(shaCheck.currentSha, '1111abcd');
  assert.equal(shaCheck.latestVersion, '0.2.0');
  assert.equal(shaCheck.reason, 'catalog drift');

  const recordSummary = mod.summarizeGatewayPluginUpdates(
    {
      gw_off: shaCheck,
      gw_updating: { ...shaCheck, gatewayId: 'gw_updating', phase: 'restarting', updateAvailable: false },
      gw_manual_restart: { ...shaCheck, gatewayId: 'gw_manual_restart', phase: 'restart_manual_required', updateAvailable: false },
      gw_uninstalled: mod.createNotInstalledPluginUpdateState('gw_uninstalled'),
    },
    [
      { id: 'gw_off', name: 'Off', enabled: false },
      { id: 'gw_updating', name: 'Updating', enabled: true },
      { id: 'gw_manual_restart', name: 'ManualRestart', enabled: true },
      { id: 'gw_uninstalled', name: 'Uninstalled', enabled: true },
      { id: 'gw_missing', name: 'Missing', enabled: true },
    ],
  );
  assert.equal(recordSummary.updatingCount, 1);
  assert.equal(recordSummary.restartManualCount, 1);
  assert.equal(recordSummary.primaryGatewayId, 'gw_manual_restart');

  // formatPluginVersionOrRef accepts custom fallback instead of always returning '—'
  assert.equal(mod.formatPluginVersionOrRef(null, 'fallback'), 'fallback');
  assert.equal(mod.formatPluginVersionOrRef('   ', ''), '');

  // Empty scan finding defaults message to 'Scan finding'
  const emptyFinding = mod.normalizeScanFindings([{}]);
  assert.equal(emptyFinding[0].message, 'Scan finding');

  // Git update_available with blank check.latest falls back to latestManifest.version
  const gitManifestFallback = mod.evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_git_manifest',
    row: { name: 'hermes-flux-relay', source: 'git', version: '0.1.9' },
    checkRow: { name: 'hermes-flux-relay', class: 'git', current: '0.1.9', latest: '', update_available: true },
    latestManifest: { version: '0.1.10' },
  });
  assert.equal(gitManifestFallback.updateTarget, '0.1.10');

  // All-empty update_target/latest/latestManifest leaves updateTarget null
  const emptyTarget = mod.evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_empty_target',
    row: { name: 'hermes-flux-relay', source: 'git', version: '0.1.9', update_target: '' },
    checkRow: { name: 'hermes-flux-relay', class: 'git', current: '0.1.9', latest: '', update_available: false },
  });
  assert.equal(emptyTarget.updateTarget, null);

  // fetchLatestPluginManifest() uses globalThis.fetch when omitted and tolerates missing AbortSignal.timeout
  const origFetch = globalThis.fetch;
  const origAbortTimeout = AbortSignal.timeout;
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.signal, undefined);
    return { ok: true, json: async () => ({ version: '0.1.12', tag: 'v0.1.12' }) };
  };
  AbortSignal.timeout = undefined;
  try {
    const res = await mod.fetchLatestPluginManifest();
    assert.deepEqual(res, { version: '0.1.12', tag: 'v0.1.12' });
  } finally {
    globalThis.fetch = origFetch;
    AbortSignal.timeout = origAbortTimeout;
  }
});

test('evaluatePluginUpdateFromGatewayData lets newer latestManifest override stale git check and passes cache no-store', async () => {
  const mod = await import('../../dist/gateway/pluginUpdate.js');

  const staleGitUpToDate = mod.evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_h2_git',
    row: { name: 'hermes-flux-relay', source: 'git', version: '0.1.11' },
    checkRow: {
      name: 'hermes-flux-relay',
      class: 'git',
      current: '0.1.11',
      latest: '0.1.11',
      update_available: false,
    },
    latestManifest: { version: '0.1.12', tag: 'v0.1.12' },
    nowMs: 1234,
  });
  assert.equal(staleGitUpToDate.updateAvailable, true);
  assert.equal(staleGitUpToDate.latestVersion, '0.1.12');
  assert.equal(staleGitUpToDate.updateTarget, '0.1.12');
  assert.equal(staleGitUpToDate.phase, 'available');

  const staleGitLaggingLatest = mod.evaluatePluginUpdateFromGatewayData({
    gatewayId: 'gw_h2_lag',
    row: { name: 'hermes-flux-relay', source: 'git', version: '0.1.10', catalog_version: '0.1.11' },
    checkRow: {
      name: 'hermes-flux-relay',
      class: 'git',
      current: '0.1.10',
      latest: '0.1.11',
      update_available: true,
    },
    latestManifest: { version: '0.1.12', tag: 'v0.1.12' },
    nowMs: 1235,
  });
  assert.equal(staleGitLaggingLatest.updateAvailable, true);
  assert.equal(staleGitLaggingLatest.latestVersion, '0.1.12');
  assert.equal(staleGitLaggingLatest.updateTarget, '0.1.12');

  let capturedInit = null;
  await mod.fetchLatestPluginManifest(async (_url, init) => {
    capturedInit = init;
    return { ok: true, json: async () => ({ version: '0.1.12', tag: 'v0.1.12' }) };
  });
  assert.equal(capturedInit?.cache, 'no-store');
});

test('plugin check timeout and initial/failed/confirmed-not-installed helpers', async () => {
  const mod = await import('../../dist/gateway/pluginUpdate.js');
  assert.equal(mod.PLUGIN_CHECK_TIMEOUT_MS, 12_000);

  const checking = mod.createCheckingPluginUpdateState('gw_chk');
  assert.equal(checking.gatewayId, 'gw_chk');
  assert.equal(checking.installed, false);
  assert.equal(checking.checkedAtMs, 0);
  assert.equal(checking.phase, 'checking');
  assert.equal(checking.errorMessage, null);

  const checkingCustom = mod.createCheckingPluginUpdateState('gw_chk2', 55);
  assert.equal(checkingCustom.checkedAtMs, 55);

  const failed = mod.createCheckFailedPluginUpdateState('gw_fail');
  assert.equal(failed.gatewayId, 'gw_fail');
  assert.equal(failed.installed, false);
  assert.equal(failed.checkedAtMs, 0);
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.errorMessage, null);

  const failedMsg = mod.createCheckFailedPluginUpdateState('gw_fail2', 0, 'timeout');
  assert.equal(failedMsg.errorMessage, 'timeout');

  assert.equal(mod.isPluginConfirmedNotInstalled(undefined), false);
  assert.equal(mod.isPluginConfirmedNotInstalled(null), false);
  assert.equal(mod.isPluginConfirmedNotInstalled(checking), false);
  assert.equal(mod.isPluginConfirmedNotInstalled(failed), false);
  assert.equal(mod.isPluginConfirmedNotInstalled(mod.createNotInstalledPluginUpdateState('gw_none')), true);
  assert.equal(
    mod.isPluginConfirmedNotInstalled({ ...mod.createNotInstalledPluginUpdateState('gw_inst'), installed: true }),
    false,
  );
});


