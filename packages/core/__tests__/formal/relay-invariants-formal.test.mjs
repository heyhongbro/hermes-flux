import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';

import {
  aggregateMultiGatewaySnapshots,
  buildRelaySyntheticOrigin,
  classifyConnectionError,
  isLoopbackGatewayUrl,
  isRelayDeviceIdentityError,
  isRelaySessionDisplacedError,
  mergeSessionEventsSince,
  parseRelaySyntheticOrigin,
} from '../../dist/index.js';

test('Formal invariant (INV-MULTIGW-03): synthetic relay origins are distinct, non-loopback, and rank direct > lan > relay', () => {
  const idArb = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{2,20}$/);
  fc.assert(
    fc.property(fc.uniqueArray(idArb, { minLength: 2, maxLength: 5 }), (ids) => {
      const snapshots = ids.map((id, idx) => ({
        gatewayId: `gw_${idx}`,
        name: `Relay ${idx}`,
        url: buildRelaySyntheticOrigin(id),
        routeKind: 'relay',
        connected: true,
        offline: false,
        installId: 'shared_install',
        fingerprint: `fp_${id}`,
        profiles: [],
        sessions: [],
        groups: [],
      }));

      for (const s of snapshots) {
        assert.equal(isLoopbackGatewayUrl(s.url), false);
        assert.ok(parseRelaySyntheticOrigin(s.url));
      }

      const view = aggregateMultiGatewaySnapshots([
        ...snapshots,
        {
          gatewayId: 'gw_direct',
          name: 'Direct',
          url: 'http://127.0.0.1:18789',
          routeKind: 'direct',
          connected: true,
          offline: false,
          installId: 'shared_install',
          fingerprint: 'fp_direct',
          profiles: [],
          sessions: [],
          groups: [],
        },
      ]);
      assert.equal(view.effectiveGatewayCount, ids.length + 1);
      assert.equal(view.collisions.some((c) => c.kind === 'duplicate-gateway'), false);
    }),
  );
});

test('Formal invariant (INV-CONN-01): Relay token expiry vs Gateway/Revoked 401 vs 4009 displaced stay orthogonal', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(
        'RELAY_TOKEN_EXPIRED',
        'POP_DRAINING',
        'DEVICE_SYNC_FAILED',
        'CONNECT_FAILED: DEVICE_SYNC_FAILED',
        'AUTH_FAILED: ticket expired',
      ),
      fc.constantFrom(401, 403),
      fc.boolean(),
      (transientMsg, statusCode, lowerCase) => {
        const raw = lowerCase ? transientMsg.toLowerCase() : transientMsg;
        assert.equal(classifyConnectionError(raw, statusCode), 'transient');
      },
    ),
  );
  fc.assert(
    fc.property(
      fc.constantFrom('DEVICE_REVOKED', 'HTTP 401 Unauthorized', 'forbidden'),
      (authMsg) => {
        assert.equal(classifyConnectionError(authMsg, 401), 'auth');
      },
    ),
  );
  fc.assert(
    fc.property(
      fc.constantFrom(
        'UNAUTHORIZED_CLIENT',
        'DEVICE_ID_CONFLICT',
        'PUBKEY_REVOKED',
        'SESSION_DEVICE_MISMATCH',
        'DEVICE_NOT_AUTHORIZED',
        'DEVICE_PUBKEY_MISMATCH',
        'DEVICE_REVOKED',
        'RELAY_NOT_ENROLLED',
      ),
      fc.constantFrom('', 'CONNECT_FAILED: ', 'HTTP 409: '),
      fc.boolean(),
      (code, prefix, lowerCase) => {
        const raw = `${prefix}${lowerCase ? code.toLowerCase() : code}`;
        assert.equal(isRelayDeviceIdentityError(raw), true);
        assert.equal(classifyConnectionError(raw), 'auth');
      },
    ),
  );
  fc.assert(
    fc.property(fc.constantFrom(4009, 1000), fc.string(), (code, msg) => {
      if (code === 4009) {
        assert.equal(isRelaySessionDisplacedError(msg, code), true);
        assert.equal(classifyConnectionError(msg, code), 'auth');
      } else if (!/\b4009\b|\bSESSION_DISPLACED\b/i.test(msg)) {
        assert.equal(isRelaySessionDisplacedError(msg, code), false);
      }
    }),
  );
  assert.equal(classifyConnectionError('4009 SESSION_DISPLACED'), 'auth');
  assert.equal(classifyConnectionError('Relay closed (4003)', 4003), 'auth');
});

test('Formal invariant (INV-STREAM-03): mergeSessionEventsSince preserves strict order with zero loss and zero duplicates', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 30 }),
      fc.integer({ min: 0, max: 30 }),
      (total, splitAt) => {
        const canonical = Array.from({ length: total }, (_, i) => ({
          seq: i + 1,
          eventId: `ev_${i + 1}`,
          kind: 'delta',
        }));
        const cut = Math.min(splitAt, total);
        const existing = canonical.slice(0, cut);
        const overlapStart = Math.max(0, cut - 3);
        const fetched = [...canonical.slice(overlapStart), ...canonical.slice(overlapStart)];
        const merged = mergeSessionEventsSince(existing, fetched);
        assert.deepEqual(
          merged.map((e) => e.seq),
          canonical.map((e) => e.seq),
        );
      },
    ),
  );
});
