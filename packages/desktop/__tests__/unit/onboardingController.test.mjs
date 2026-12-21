import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';

test('a failed direct onboarding probe leaves the registry and credential vault unchanged', async () => {
  const calls = [];
  const controller = createSettingsGatewayController({
    getState: () => ({ gatewayUrl: '' }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => calls.push('save'),
    getDesktopApi: () => ({ setGatewaySecret: () => calls.push('write') }),
    testConnection: async url => {
      calls.push(url);
      return { ok: false, message: 'offline' };
    },
    syncConfiguredGateways: () => calls.push('sync'),
    t: key => key,
  });
  const result = await controller.actions.onAddGateway({
    name: 'Office', url: 'https://gateway.example', username: 'user', password: 'test-only',
  });
  assert.deepEqual(result, { ok: false, message: 'offline' });
  assert.deepEqual(calls, ['https://gateway.example']);
});
