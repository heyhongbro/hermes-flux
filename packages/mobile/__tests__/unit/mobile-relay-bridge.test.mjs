import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildRelaySyntheticOrigin } from '@hermes-flux/core';
import {
  createMobileRelayBridge,
  parseDeepLinkCallback,
} from '../../dist/capacitor-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(__dirname, '../..');

test('AndroidManifest.xml and Info.plist declare hermesflux:// and App Links callbacks', () => {
  const manifest = fs.readFileSync(
    path.join(mobileRoot, 'android/app/src/main/AndroidManifest.xml'),
    'utf8',
  );
  assert.match(manifest, /android:scheme="hermesflux"/);
  assert.match(manifest, /android:host="accounts\.hermesflux\.com"/);

  const plist = fs.readFileSync(path.join(mobileRoot, 'ios/App/App/Info.plist'), 'utf8');
  assert.match(plist, /CFBundleURLTypes/);
  assert.match(plist, /<string>hermesflux<\/string>/);
});

test('parseDeepLinkCallback accepts custom scheme & App Links and rejects foreign/empty URLs', () => {
  assert.deepEqual(
    parseDeepLinkCallback('hermesflux://auth/callback?code=c_123&state=s_1'),
    { code: 'c_123', state: 's_1', source: 'custom_scheme' },
  );
  assert.deepEqual(
    parseDeepLinkCallback('https://accounts.hermesflux.com/app-callback?code=c_456&state=s_2'),
    { code: 'c_456', state: 's_2', source: 'universal_link' },
  );
  assert.deepEqual(
    parseDeepLinkCallback('https://cloud.hermesflux.com/app-callback?code=c_789&state=s_3'),
    { code: 'c_789', state: 's_3', source: 'universal_link' },
  );
  assert.equal(parseDeepLinkCallback(''), null);
  assert.equal(parseDeepLinkCallback('not a valid url'), null);
  assert.equal(parseDeepLinkCallback('https://evil.example.com/app-callback?code=x'), null);
  assert.equal(parseDeepLinkCallback('hermesflux://auth/callback?state=no_code'), null);
});

test('MobileRelayBridge routes synthetic relay origins, passes through direct URLs, and handles resume', async () => {
  let resumed = 0;
  let directUrl = '';
  const bridge = createMobileRelayBridge({
    fallbackFetch: async (input) => {
      directUrl = String(input);
      return new Response('ok', { status: 200 });
    },
    onResumeReconnect: () => {
      resumed += 1;
    },
  });

  const relayOrigin = buildRelaySyntheticOrigin('inst_mob1');
  assert.equal(bridge.isRelayUrl(relayOrigin), true);
  assert.equal(bridge.isRelayUrl('http://127.0.0.1:18789'), false);

  const directRes = await bridge.fetchImpl('http://127.0.0.1:18789/api/status');
  assert.equal(directRes.status, 200);
  assert.equal(directUrl, 'http://127.0.0.1:18789/api/status');

  await assert.rejects(() => bridge.fetchImpl(`${relayOrigin}/api/status`));
  assert.throws(() => bridge.openRpcSocket(`wss://inst_mob1.relay.hermes.internal/api/ws`));

  await bridge.handleAppResume();
  assert.equal(resumed, 1);
  bridge.disposeAll();
});
