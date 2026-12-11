import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearRuntimeGatewaySecrets,
  resolveGatewayInstancePassword,
  saveGatewayPassword,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';

test('syncCloudInstancesToGateways rebinds stored credentialRef when direct gateway merges into relay instance', async () => {
  clearRuntimeGatewaySecrets();
  const vault = new Map();
  const desktopApi = {
    setGatewaySecret: async (k, v) => {
      vault.set(k, v);
      return true;
    },
    getGatewaySecret: async (k) => vault.get(k) ?? null,
    deleteGatewaySecret: async (k) => {
      vault.delete(k);
      return true;
    },
    relayVerifyOtp: async () => ({
      ok: true,
      status: {
        loggedIn: true,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        user: {
          userId: 'u1',
          email: 'u@test.com',
          displayName: null,
          policyId: 'pro',
          disabled: false,
          hasPassword: false,
          createdAtMs: 1,
        },
        deviceId: 'dev_1',
        clientPubKeyHex: 'aa'.repeat(32),
        instances: [
          {
            instanceId: 'inst_merge_1',
            installId: 'install_shared_1',
            hostname: 'studio-mac',
            displayName: 'Studio Mac',
            gwPubKeyHex: '22'.repeat(32),
            activePopId: 'pop-1',
            standbyPopId: null,
            activePopRegion: 'cn-east',
            activePopHealthy: true,
            online: true,
            devices: [],
          },
        ],
        devices: [],
      },
    }),
  };
  let savedConfigs = [
    {
      id: 'gw_local_1',
      name: 'Studio Mac',
      url: 'http://192.168.1.88:9119',
      username: 'studio',
      installId: 'install_shared_1',
      enabled: true,
      routeKind: 'direct',
    },
  ];
  const savedCred = await saveGatewayPassword(savedConfigs[0], 'studio-pass', desktopApi);
  savedConfigs[0] = { ...savedConfigs[0], credentialRef: savedCred.credentialRef };

  const state = { settingsGatewayId: '', profileName: 'default', gatewayUrl: '', password: '' };
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => desktopApi,
    getGatewayConfigs: () => savedConfigs,
    saveGatewayConfigs: (next) => {
      savedConfigs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async () => {},
    applyLegacyGatewayDraft: () => {},
    connect: async () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  await ctrl.actions.onRelayVerifyOtp({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    email: 'u@test.com',
    code: '123456',
  });
  assert.equal(savedConfigs.length, 1);
  assert.equal(savedConfigs[0].id, 'relay_inst_merge_1');
  assert.equal(savedConfigs[0].credentialRef, savedCred.credentialRef);
  assert.equal(await resolveGatewayInstancePassword(savedConfigs[0], desktopApi, ''), 'studio-pass');
  clearRuntimeGatewaySecrets();
});
