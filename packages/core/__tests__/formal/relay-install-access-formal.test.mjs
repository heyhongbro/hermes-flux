import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';

import {
  createCheckFailedPluginUpdateState,
  createCheckingPluginUpdateState,
  createNotInstalledPluginUpdateState,
  evaluateGatewayRelayAccess,
  isDirectRelayInstallEligible,
  isPluginConfirmedNotInstalled,
} from '../../dist/index.js';

function buildPluginState(kind, nativeManageSupported) {
  switch (kind) {
    case 'none':
      return undefined;
    case 'checking':
      return createCheckingPluginUpdateState('gw_formal');
    case 'failed':
      return createCheckFailedPluginUpdateState('gw_formal', 0, 'timeout');
    case 'not_installed':
      return createNotInstalledPluginUpdateState('gw_formal', 1_000, { nativeManageSupported });
    case 'not_installed_idle':
      return {
        ...createNotInstalledPluginUpdateState('gw_formal', 1_000, { nativeManageSupported }),
        phase: 'idle',
      };
    case 'not_installed_manual':
      return {
        ...createNotInstalledPluginUpdateState('gw_formal', 1_000, { nativeManageSupported }),
        phase: 'manual_required',
      };
    case 'installed_enabled':
      return {
        ...createNotInstalledPluginUpdateState('gw_formal', 1_000, { nativeManageSupported }),
        installed: true,
        pluginStatus: 'enabled',
      };
    case 'installed_enabled_outdated':
      return {
        ...createNotInstalledPluginUpdateState('gw_formal', 1_000, { nativeManageSupported }),
        installed: true,
        pluginStatus: 'enabled',
        updateAvailable: true,
      };
    case 'installed_disabled':
      return {
        ...createNotInstalledPluginUpdateState('gw_formal', 1_000, { nativeManageSupported }),
        installed: true,
        pluginStatus: 'disabled',
      };
    default:
      return undefined;
  }
}

const URL_BY_KIND = {
  lan_http: 'http://192.168.1.20:9119',
  public_https: 'https://gw.example.com',
  public_http: 'http://gw.example.com:9119',
};

const PLUGIN_KINDS = [
  'none',
  'checking',
  'failed',
  'not_installed',
  'not_installed_idle',
  'not_installed_manual',
  'installed_enabled',
  'installed_enabled_outdated',
  'installed_disabled',
];
const STATUSES = ['connected', 'offline', 'auth_error', 'disabled'];
const ROUTE_KINDS = ['lan', 'direct', 'relay'];
const URL_KINDS = ['lan_http', 'public_https', 'public_http'];

test('Formal invariant (INV-RELAY-01): evaluateGatewayRelayAccess enforces relay lock and missing-plugin CTA invariants', () => {
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.option(fc.boolean(), { nil: undefined }),
      fc.constantFrom(...STATUSES),
      fc.constantFrom(...ROUTE_KINDS),
      fc.constantFrom(...URL_KINDS),
      fc.constantFrom(...PLUGIN_KINDS),
      fc.boolean(),
      fc.boolean(),
      (cloudSignedIn, hasRelay, relayEnabled, status, activeRouteKind, urlKind, pluginKind, nativeManageSupported, hasDirectInstallAction) => {
        const pluginUpdate = buildPluginState(pluginKind, nativeManageSupported);
        const confirmedMissing = isPluginConfirmedNotInstalled(pluginUpdate);
        const decision = evaluateGatewayRelayAccess({
          cloudSignedIn,
          hasRelay,
          relayEnabled,
          status,
          activeRouteKind,
          url: URL_BY_KIND[urlKind],
          pluginUpdate,
          hasDirectInstallAction,
        });

        const isRelayPaused = Boolean(hasRelay && relayEnabled === false);
        const shouldSelectRelay = Boolean(cloudSignedIn && hasRelay && !confirmedMissing && !isRelayPaused);
        assert.equal(decision.canSelectRelay, shouldSelectRelay);
        assert.equal(decision.unavailableReason === null, shouldSelectRelay);
        assert.equal(decision.needsPluginInstallOrBind, !hasRelay || confirmedMissing);

        if (cloudSignedIn && hasRelay && !confirmedMissing && relayEnabled === false) {
          assert.equal(decision.unavailableReason, 'relay_paused');
        }

        // PR #67 protection: checking / failed / undefined on a relay gateway must not ask to install
        if (hasRelay && !confirmedMissing) {
          assert.equal(decision.needsPluginInstallOrBind, false);
        }

        // Direct install capability vs host callback gating
        assert.equal(
          decision.canDirectInstall,
          Boolean(cloudSignedIn && decision.directInstallEligibility.eligible && hasDirectInstallAction),
        );
      },
    ),
  );
});

test('Formal invariant (INV-RELAY-02): isDirectRelayInstallEligible allows install when plugin is confirmed missing even with stale hasRelay', () => {
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.constantFrom(...STATUSES),
      fc.constantFrom(...ROUTE_KINDS),
      fc.constantFrom(...URL_KINDS),
      fc.constantFrom(...PLUGIN_KINDS),
      fc.boolean(),
      (hasRelay, status, activeRouteKind, urlKind, pluginKind, nativeManageSupported) => {
        const pluginUpdate = buildPluginState(pluginKind, nativeManageSupported);
        const confirmedMissing = isPluginConfirmedNotInstalled(pluginUpdate);
        const res = isDirectRelayInstallEligible({
          hasRelay,
          status,
          activeRouteKind,
          url: URL_BY_KIND[urlKind],
          pluginUpdate,
        });

        if (hasRelay && !confirmedMissing) {
          assert.deepEqual(res, { eligible: false, mode: 'install_and_bind', reason: 'already_relay' });
          return;
        }
        if (status !== 'connected' || activeRouteKind === 'relay') {
          assert.deepEqual(res, { eligible: false, mode: 'install_and_bind', reason: 'offline' });
          return;
        }
        if (pluginUpdate?.nativeManageSupported === false) {
          assert.deepEqual(res, { eligible: false, mode: 'install_and_bind', reason: 'legacy_gateway' });
          return;
        }
        if (urlKind === 'public_http') {
          assert.deepEqual(res, { eligible: false, mode: 'install_and_bind', reason: 'cleartext_public' });
          return;
        }
        assert.equal(res.eligible, true);
        if (pluginKind === 'installed_enabled') {
          assert.equal(res.mode, 'bind_only');
        } else {
          assert.equal(res.mode, 'install_and_bind');
        }
      },
    ),
  );
});

test('Exhaustive Cartesian matrix: every (cloudSignedIn, hasRelay, status, activeRouteKind, urlKind, pluginKind, nativeManageSupported, hasDirectInstallAction) tuple obeys INV-RELAY-01 & INV-RELAY-02', () => {
  let checked = 0;
  for (const cloudSignedIn of [false, true]) {
    for (const hasRelay of [false, true]) {
      for (const status of STATUSES) {
        for (const activeRouteKind of ROUTE_KINDS) {
          for (const urlKind of URL_KINDS) {
            for (const pluginKind of PLUGIN_KINDS) {
              for (const nativeManageSupported of [false, true]) {
                for (const hasDirectInstallAction of [false, true]) {
                  const pluginUpdate = buildPluginState(pluginKind, nativeManageSupported);
                  const confirmedMissing = isPluginConfirmedNotInstalled(pluginUpdate);
                  const d = evaluateGatewayRelayAccess({
                    cloudSignedIn,
                    hasRelay,
                    status,
                    activeRouteKind,
                    url: URL_BY_KIND[urlKind],
                    pluginUpdate,
                    hasDirectInstallAction,
                  });
                  assert.equal(d.canSelectRelay, cloudSignedIn && hasRelay && !confirmedMissing);
                  assert.equal(d.needsPluginInstallOrBind, !hasRelay || confirmedMissing);
                  assert.equal(d.unavailableReason === null, d.canSelectRelay);
                  if (!d.canSelectRelay) {
                    if (!cloudSignedIn) {
                      assert.equal(d.unavailableReason, d.pluginInstalled ? 'not_signed_in_only' : 'not_signed_in');
                    } else if (status !== 'connected') {
                      assert.equal(d.unavailableReason, 'offline');
                    } else if (d.pluginInstalled) {
                      assert.equal(d.unavailableReason, 'not_bound');
                    } else if (activeRouteKind === 'relay') {
                      assert.equal(d.unavailableReason, 'offline');
                    } else if (d.directInstallEligibility.eligible) {
                      assert.equal(d.unavailableReason, 'no_plugin');
                    } else {
                      assert.equal(d.unavailableReason, 'manual_fallback');
                    }
                  }
                  checked += 1;
                }
              }
            }
          }
        }
      }
    }
  }
  assert.equal(checked, 2 * 2 * 4 * 3 * 3 * PLUGIN_KINDS.length * 2 * 2);

  // Explicit edge-case checks: activeEndpointUrl overrides url, and hasDirectInstallAction defaults to true
  const overriddenPublicHttp = evaluateGatewayRelayAccess({
    cloudSignedIn: true,
    hasRelay: false,
    status: 'connected',
    activeRouteKind: 'direct',
    url: 'https://gw.example.com',
    activeEndpointUrl: 'http://gw.example.com:9119',
    pluginUpdate: createNotInstalledPluginUpdateState('gw_edge', 1_000, { nativeManageSupported: true }),
  });
  assert.equal(overriddenPublicHttp.directInstallEligibility.reason, 'cleartext_public');
  assert.equal(overriddenPublicHttp.unavailableReason, 'manual_fallback');
  assert.equal(overriddenPublicHttp.canDirectInstall, false);

  const defaultActionTrue = evaluateGatewayRelayAccess({
    cloudSignedIn: true,
    hasRelay: true,
    status: 'connected',
    activeRouteKind: 'lan',
    url: 'http://192.168.1.20:9119',
    pluginUpdate: createNotInstalledPluginUpdateState('gw_edge', 1_000, { nativeManageSupported: true }),
  });
  assert.equal(defaultActionTrue.canDirectInstall, true);
  assert.equal(defaultActionTrue.unavailableReason, 'no_plugin');

  const relayActiveMissing = evaluateGatewayRelayAccess({
    cloudSignedIn: true,
    hasRelay: true,
    status: 'connected',
    activeRouteKind: 'relay',
    url: 'http://192.168.1.20:9119',
    pluginUpdate: createNotInstalledPluginUpdateState('gw_edge', 1_000, { nativeManageSupported: true }),
  });
  assert.equal(relayActiveMissing.canSelectRelay, false);
  assert.equal(relayActiveMissing.unavailableReason, 'offline');
  assert.equal(relayActiveMissing.canDirectInstall, false);
});
