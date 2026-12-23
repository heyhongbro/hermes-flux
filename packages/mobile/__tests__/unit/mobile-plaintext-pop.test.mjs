import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createMobileRelayAccountService } from '../../dist/capacitor-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(__dirname, '../..');

test('iOS Info.plist enables NSAllowsArbitraryLoads without conflicting iOS 10+ ATS overrides and declares local network usage', () => {
  const plist = fs.readFileSync(path.join(mobileRoot, 'ios/App/App/Info.plist'), 'utf8');
  assert.match(plist, /<key>NSAppTransportSecurity<\/key>/);
  assert.match(plist, /<key>NSAllowsArbitraryLoads<\/key>\s*<true\s*\/>/);
  assert.doesNotMatch(plist, /<key>NSAllowsLocalNetworking<\/key>/);
  assert.doesNotMatch(plist, /<key>NSAllowsArbitraryLoadsInWebContent<\/key>/);
  assert.doesNotMatch(plist, /<key>NSAllowsArbitraryLoadsForMedia<\/key>/);
  assert.match(plist, /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>[^<]+<\/string>/);
});

test('MobileRelayAccountService connects cleanly to non-loopback plaintext IP POP ws:// URL', async () => {
  const store = new Map();
  let registeredCfg = null;
  let connected = false;
  const svc = createMobileRelayAccountService({
    secretStore: {
      getSecret: async (k) => store.get(k) ?? null,
      setSecret: async (k, v) => { store.set(k, v); return true; },
      deleteSecret: async (k) => store.delete(k),
      hasSecret: async (k) => store.has(k),
      listSecretKeys: async () => Array.from(store.keys()),
    },
    relayBridge: {
      manager: {
        getClient: () => (connected ? { isConnected: () => true } : undefined),
        disposeSession: () => { connected = false; return true; },
      },
      registerSession(cfg) {
        registeredCfg = cfg;
        return { connect: async () => { connected = true; } };
      },
      openRpcSocket: () => { throw new Error('unused'); },
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: { userId: 'u_plain', email: 'p@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        sessionToken: 'plain_sess',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => ({
        ok: true,
        user: { userId: 'u_plain', email: 'p@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        instances: [{
          instanceId: 'inst_mob_plain',
          hostname: 'mob-gw-plain',
          gwPubKeyHex: 'aa'.repeat(32),
          keyEpoch: 1,
          activePopId: 'pop-cn-plain-1',
          standbyPopId: null,
          activePopRegion: 'cn-east',
          activePopHealthy: true,
          devices: [],
        }],
        devices: [],
      }),
      authorizeDevice: async () => ({ ok: true }),
      assignClientTicket: async () => ({
        primaryPop: {
          popId: 'pop-cn-plain-1',
          regionId: 'cn-east',
          wsUrl: 'ws://203.0.113.10:14443',
        },
        standbyPop: null,
        popTicketB64: Buffer.from('tkt').toString('base64'),
        popManifestB64: Buffer.from('man').toString('base64'),
      }),
    },
  });
  await svc.login({ email: 'p@test.com', password: 'pw' });
  const res = await svc.connectInstance({ instanceId: 'inst_mob_plain' });
  assert.equal(res.ok, true);
  assert.equal(registeredCfg.popWsUrl, 'ws://203.0.113.10:14443');
});
