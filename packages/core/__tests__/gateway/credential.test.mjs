import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCredentialRef,
  mintCredentialRef,
  parseCredentialRecord,
  serializeCredentialRecord,
  verifyCredentialBinding,
} from '../../dist/gateway/credential.js';

test('credential domain: ref mint/check, envelope serialization & strict binding verification', () => {
  const ref = mintCredentialRef();
  assert.equal(isCredentialRef(ref), true);
  assert.equal(isCredentialRef('gw:http://127.0.0.1:9119'), false);
  assert.equal(isCredentialRef(123), false);

  // Fallback minting without crypto.randomUUID
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    const fallbackRef = mintCredentialRef();
    assert.equal(isCredentialRef(fallbackRef), true);
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }

  const pwdRecord = {
    v: 1,
    gatewayId: 'gw_1',
    material: { kind: 'password', username: 'alice', password: 'secret-1' },
    binding: { origin: 'https://gw.example:8443', installId: 'inst-1' },
    updatedAt: 1700000000000,
    source: 'user',
  };
  const serialized = serializeCredentialRecord(pwdRecord);
  const parsed = parseCredentialRecord(serialized);
  assert.deepEqual(parsed, pwdRecord);

  // Token credential material round-trip & verification
  const tokenRecord = {
    v: 1,
    gatewayId: 'gw_tok',
    material: { kind: 'token', token: 'pat_abc123' },
    binding: { origin: 'http://127.0.0.1:9119' },
    updatedAt: 1700000000001,
    source: 'auth-bind',
  };
  const parsedToken = parseCredentialRecord(serializeCredentialRecord(tokenRecord));
  assert.deepEqual(parsedToken, tokenRecord);
  assert.deepEqual(
    verifyCredentialBinding(parsedToken, { gatewayId: 'gw_tok', url: 'ws://127.0.0.1:9119/api' }),
    { ok: true, secret: 'pat_abc123' },
  );

  // Invalid / legacy plaintext parsing returns null cleanly (cover all type/array guards)
  assert.equal(parseCredentialRecord(null), null);
  assert.equal(parseCredentialRecord('plain-password'), null);
  assert.equal(parseCredentialRecord('{bad-json'), null);
  assert.equal(parseCredentialRecord('[]'), null);
  assert.equal(parseCredentialRecord('{}'), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 2, gatewayId: 'g' })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 123 })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: '' })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 'g', material: null })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 'g', material: [] })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 'g', material: { kind: 'password', password: 1 } })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 'g', material: { kind: 'token', token: 1 } })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 'g', material: { kind: 'oauth' } })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 'g', material: { kind: 'token', token: 't' }, binding: null })), null);
  assert.equal(parseCredentialRecord(JSON.stringify({ v: 1, gatewayId: 'g', material: { kind: 'token', token: 't' }, binding: [] })), null);

  // Unknown source, non-string origin, non-finite updatedAt, and empty/non-string username/installId sanitize cleanly
  const sanitized = parseCredentialRecord(JSON.stringify({
    v: 1,
    gatewayId: 'g',
    material: { kind: 'password', username: '  ', password: 'pw' },
    binding: { origin: 123, installId: '  ' },
    updatedAt: Number.NaN,
    source: 'unknown-src',
  }));
  assert.equal(sanitized?.source, 'user');
  assert.equal(sanitized?.updatedAt, 0);
  assert.equal(sanitized?.binding.origin, '');
  assert.equal(sanitized?.binding.installId, undefined);
  assert.equal(sanitized?.material.kind, 'password');

  // Binding verification rules (no auto-rebind by installId across origins!)
  assert.deepEqual(
    verifyCredentialBinding(pwdRecord, { gatewayId: ' gw_1 ', url: 'wss://gw.example:8443/ws', username: 'alice' }),
    { ok: true, secret: 'secret-1' },
  );
  assert.deepEqual(
    verifyCredentialBinding(pwdRecord, { gatewayId: 'gw_1', url: 'https://gw.example:8443' }),
    { ok: true, secret: 'secret-1' },
  );
  assert.deepEqual(
    verifyCredentialBinding(
      { ...pwdRecord, material: { kind: 'password', password: 'pw-no-user' } },
      { gatewayId: 'gw_1', url: 'https://gw.example:8443', username: 'alice' },
    ),
    { ok: true, secret: 'pw-no-user' },
  );
  assert.deepEqual(
    verifyCredentialBinding(pwdRecord, { gatewayId: 'gw_other', url: 'https://gw.example:8443', username: 'alice' }),
    { ok: false, reason: 'gateway-mismatch' },
  );
  assert.deepEqual(
    verifyCredentialBinding(pwdRecord, { gatewayId: 'gw_1', url: 'https://clone.example:8443', username: 'alice' }),
    { ok: false, reason: 'origin-mismatch' },
  );
  assert.deepEqual(
    verifyCredentialBinding(pwdRecord, { gatewayId: 'gw_1', url: 'https://gw.example:8443', username: 'bob' }),
    { ok: false, reason: 'username-mismatch' },
  );
  assert.deepEqual(
    verifyCredentialBinding(
      { ...pwdRecord, material: { kind: 'password', password: '' } },
      { gatewayId: 'gw_1', url: 'https://gw.example:8443' },
    ),
    { ok: false, reason: 'empty-secret' },
  );
  assert.deepEqual(
    verifyCredentialBinding(
      { ...tokenRecord, material: { kind: 'token', token: '' } },
      { gatewayId: 'gw_tok', url: 'http://127.0.0.1:9119' },
    ),
    { ok: false, reason: 'empty-secret' },
  );
});
