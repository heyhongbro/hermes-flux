/**
 * Subtask 1B Round 6 regression tests (Desktop Runtime & Actions) —
 * R5-P1-1 (late older 0.22.5 status response must NOT overwrite newer fs_rename:false denial or run shell.exec in either across-await or same-turn reverse order),
 * R5-P2-2 (failed recovery status refresh / reconnect must never expose raw URLs or filesystem paths).
 * (packages/desktop/__tests__/unit/compat-1b-round6-runtime.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createGatewayCapabilityStore } from '@hermes-flux/core';
import { createSettingsDataService } from '../../dist/renderer/services/settingsDataService.mjs';
import { createFencedProjectDirectoryWiring } from '../../dist/renderer/services/gatewayProfileStatusHelper.mjs';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withFakeLocalStorage(gateways, fn) {
  const prevLs = globalThis.localStorage;
  const memLs = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memLs.has(k) ? memLs.get(k) : null),
    setItem: (k, v) => memLs.set(k, String(v)),
    removeItem: (k) => memLs.delete(k),
    clear: () => memLs.clear(),
  };
  memLs.set('hermes_flux_gateways_v1', JSON.stringify(gateways));
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.localStorage = prevLs;
    });
}

function makeBaseSettingsState() {
  return {
    lang: 'en',
    profileName: 'work',
    settingsScopedProfile: 'work',
    gatewayUrl: 'https://a.example',
    gatewayConnected: true,
    botDrafts: {},
    profiles: [{ gatewayId: 'gw-a', name: 'work', displayName: 'Work A' }],
    settingsProfiles: { status: 'idle' },
    settingsMcp: { status: 'idle' },
    settingsSkills: { status: 'idle' },
    settingsProviderViews: { status: 'idle' },
    settingsCustomEndpoints: { status: 'idle' },
    settingsSubscriptionCatalog: { status: 'idle' },
    settingsEndpointProfiles: {},
    settingsEndpointFailures: [],
    settingsProviderFailures: [],
    gatewayList: [{ id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true }],
    settingsSelectedGatewayId: 'gw-a',
  };
}

test('R5-P1-1 (Desktop Actions): late older 0.22.5 rename lookup MUST NOT overwrite newer fs_rename:false denial or invoke shell.exec (both across-awaits and same-turn reverse order)', async () => {
  await withFakeLocalStorage(
    [{ id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true }],
    async () => {
      for (const mode of ['across-awaits', 'same-turn-reverse']) {
        const store = createGatewayCapabilityStore();
        let statusCalls = 0;
        const statusGate1 = createDeferred();
        const statusGate2 = createDeferred();
        let shellCalls = 0;

        const slotA = {
          gatewayId: 'gw-a',
          config: { id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true },
          activeEndpointUrl: 'https://a.example',
          activeRouteKind: 'direct',
          connected: true,
          capabilityStore: store,
          client: {
            request: async (method) => {
              if (method === 'shell.exec') {
                shellCalls += 1;
                return { code: 0 };
              }
              return {};
            },
          },
          restProxy: async (req) => {
            if (req.path === '/api/status') {
              statusCalls += 1;
              if (statusCalls === 1) return await statusGate1.promise;
              return await statusGate2.promise;
            }
            return { ok: true };
          },
        };

        const state = makeBaseSettingsState();
        const svc = createSettingsDataService({
          getState: () => state,
          getGatewaySlot: (id) => (id === 'gw-a' ? slotA : undefined),
          getGatewayClient: () => slotA.client,
          getEffectiveUrl: (u) => u,
          render: () => {},
          t: (k) => k,
        });
        const actions = svc.createSettingsActions();

        // Start rename (#1), then refresh same profile (#2)
        const renamePromise = actions.onRenameProjectDirectory('/srv/old', 'new');
        const refreshPromise = actions.onRefreshProjectDirectoryCapability({
          gatewayId: 'gw-a',
          profile: 'work',
        });

        let renameRes;
        let refreshRes;
        if (mode === 'across-awaits') {
          statusGate2.resolve({
            auth_required: false,
            version: '0.22.5',
            fs_rename: false,
          });
          refreshRes = await refreshPromise;
          assert.equal(refreshRes.ok, true);
          assert.equal(store.getProfileCapabilities('gw-a', 'work').fsRename, 'denied');

          // Release older rename lookup (#1) with same version 0.22.5 and no fs_rename flag
          statusGate1.resolve({
            auth_required: false,
            version: '0.22.5',
          });
          renameRes = await renamePromise;
        } else {
          // Resolve both in reverse order in the same turn
          statusGate2.resolve({
            auth_required: false,
            version: '0.22.5',
            fs_rename: false,
          });
          statusGate1.resolve({
            auth_required: false,
            version: '0.22.5',
          });
          [renameRes, refreshRes] = await Promise.all([renamePromise, refreshPromise]);
        }

        assert.equal(refreshRes.ok, true, `${mode}: newer refresh must succeed`);
        assert.equal(
          store.getProfileCapabilities('gw-a', 'work').fsRename,
          'denied',
          `${mode}: older status must NOT overwrite denied back to legacy`,
        );
        assert.equal(renameRes.ok, false, `${mode}: superseded rename must abort`);
        assert.equal(shellCalls, 0, `${mode}: superseded rename must invoke 0 shell.exec calls`);
      }
    },
  );
});

test('R5-P2-2 (Desktop Recovery Helper): failed status refresh after reconnect omits raw URLs, hostnames, and paths from message', async () => {
  const store = createGatewayCapabilityStore();
  const rawLeak = 'HTTP 401 from https://private.example/api/status /data/user/0/skills';
  const slot = {
    gatewayId: 'gw-rec',
    config: { id: 'gw-rec', name: 'Rec', url: 'https://private.example', enabled: true },
    activeEndpointUrl: 'https://private.example',
    activeRouteKind: 'direct',
    connected: true,
    capabilityStore: store,
    client: null,
    restProxy: async () => {
      throw new Error(rawLeak);
    },
  };

  const wiring = createFencedProjectDirectoryWiring({
    getState: () => ({
      gatewayUrl: 'https://private.example',
      gatewayConnected: true,
      profileName: 'default',
    }),
    resolveSelectedGatewayId: () => 'gw-rec',
    resolveTargetProfile: () => 'default',
    getGatewaySlot: () => slot,
    getGatewayClient: () => null,
    getGatewayUrl: () => 'https://private.example',
    isGatewayConnected: () => true,
    getEffectiveUrl: (u) => u,
    connectGatewayInstance: async () => true,
  });

  const reauthRes = await wiring.onReauthenticateProjectDirectoryGateway({
    gatewayId: 'gw-rec',
    profile: 'default',
  });
  assert.equal(reauthRes.ok, false);
  for (const bad of ['https://', 'private.example', '/api/status', '/data/user/0/skills']) {
    assert.ok(
      !(reauthRes.message || '').includes(bad),
      `onReauthenticateProjectDirectoryGateway leaked "${bad}" in "${reauthRes.message}"`,
    );
  }

  const refreshRes = await wiring.onRefreshProjectDirectoryCapability({
    gatewayId: 'gw-rec',
    profile: 'default',
  });
  assert.equal(refreshRes.ok, false);
  for (const bad of ['https://', 'private.example', '/api/status', '/data/user/0/skills']) {
    assert.ok(
      !(refreshRes.message || '').includes(bad),
      `onRefreshProjectDirectoryCapability leaked "${bad}" in "${refreshRes.message}"`,
    );
  }
});
