import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyConnectionError,
  computeColdStartRetryDelayMs,
  isRelayDeviceIdentityError,
  isRelayQuotaExceededError,
  isRouteConfigError,
  resolveConnectionPhase,
  resolveTitlebarConnectionStatus,
  isLegacyRpcMethodError,
} from '../../dist/index.js';

test('connectionPhase: classifyConnectionError distinguishes auth, config, and transient failures', () => {
  assert.equal(classifyConnectionError('anything', 401), 'auth');
  assert.equal(classifyConnectionError('anything', 403), 'auth');
  assert.equal(classifyConnectionError('HTTP 401 Unauthorized'), 'auth');
  assert.equal(classifyConnectionError('登录接口异常 HTTP 403'), 'auth');
  assert.equal(classifyConnectionError('认证失败: 用户名或密码错误'), 'auth');
  assert.equal(classifyConnectionError('该网关开启了安全拦截，必须输入用户名与密码'), 'auth');
  assert.equal(classifyConnectionError('缺少用户名'), 'auth');
  assert.equal(classifyConnectionError('缺少密码'), 'auth');
  assert.equal(classifyConnectionError('missing password'), 'auth');
  assert.equal(classifyConnectionError('认证接口未下发 WebSocket 凭证 (ticket 为空)'), 'auth');
  assert.equal(classifyConnectionError('invalid password'), 'auth');

  assert.equal(classifyConnectionError('请先填写网关地址'), 'config');
  assert.equal(classifyConnectionError('未配置网关地址'), 'config');
  assert.equal(classifyConnectionError('Invalid URL: bad host'), 'config');
  assert.equal(classifyConnectionError('No eligible route candidates for current route policy'), 'config');
  assert.equal(isRouteConfigError('No eligible route candidates for current route policy'), true);
  assert.equal(isRouteConfigError('HTTP 401 Unauthorized'), false);

  // Bug #5: 4009 SESSION_DISPLACED and 4003 DEVICE_REVOKED classify as terminal auth failures
  assert.equal(classifyConnectionError('4009 SESSION_DISPLACED'), 'auth');
  assert.equal(classifyConnectionError('Relay closed (4009): SESSION_DISPLACED', 4009), 'auth');
  assert.equal(classifyConnectionError('DEVICE_REVOKED', 4003), 'auth');

  // TC-RLY-U-01: UNAUTHORIZED_CLIENT and WS 4003 must classify as relay device identity auth errors
  assert.equal(isRelayDeviceIdentityError('CONNECT_FAILED: UNAUTHORIZED_CLIENT'), true);
  assert.equal(isRelayDeviceIdentityError('unauthorized_client'), true);
  assert.equal(isRelayDeviceIdentityError('Relay closed (4003): disconnected'), true);
  assert.equal(classifyConnectionError('CONNECT_FAILED: UNAUTHORIZED_CLIENT'), 'auth');
  assert.equal(classifyConnectionError('Relay closed (4003): disconnected'), 'auth');
  assert.equal(isRelayDeviceIdentityError('RELAY_TOKEN_EXPIRED'), false);
  assert.equal(isRelayDeviceIdentityError('POP_DRAINING'), false);
  assert.equal(isRelayDeviceIdentityError('CONNECT_FAILED: DEVICE_SYNC_FAILED'), false);
  assert.equal(isRelayDeviceIdentityError('DEVICE_SYNC_FAILED', 401), false);
  assert.equal(isRelayDeviceIdentityError('DEVICE_SYNC_FAILED', 403), false);
  assert.equal(isRelayDeviceIdentityError('device_sync_failed'), false);
  assert.equal(isRelayDeviceIdentityError('ECONNREFUSED'), false);
  assert.equal(classifyConnectionError('RELAY_TOKEN_EXPIRED'), 'transient');
  assert.equal(classifyConnectionError('POP_DRAINING'), 'transient');
  assert.equal(classifyConnectionError('CONNECT_FAILED: DEVICE_SYNC_FAILED'), 'transient');
  assert.equal(classifyConnectionError('CONNECT_FAILED: DEVICE_SYNC_FAILED', 401), 'transient');
  assert.equal(classifyConnectionError('CONNECT_FAILED: DEVICE_SYNC_FAILED (401)'), 'transient');
  assert.equal(classifyConnectionError('AUTH_FAILED: DEVICE_SYNC_FAILED'), 'transient');
  assert.equal(classifyConnectionError('DEVICE_SYNC_FAILED', 403), 'transient');
  assert.equal(classifyConnectionError('device_sync_failed'), 'transient');
  assert.equal(classifyConnectionError('DEVICE_SYNC_FAILED_PERM', 401), 'auth');
  assert.equal(isRelayDeviceIdentityError('DEVICE_REVOKED'), true);
  assert.equal(classifyConnectionError('DEVICE_REVOKED'), 'auth');

  // Quota exceeded errors classify as non-retryable config errors (not credential auth errors)
  assert.equal(isRelayQuotaExceededError('AUTH_FAILED: QUOTA_MAX_CLIENTS'), 'clients');
  assert.equal(isRelayQuotaExceededError('max_clients exceeded'), 'clients');
  assert.equal(isRelayQuotaExceededError('AUTH_FAILED: QUOTA_MAX_GATEWAYS'), 'gateways');
  assert.equal(isRelayQuotaExceededError('max_gateways exceeded'), 'gateways');
  assert.equal(isRelayQuotaExceededError('HTTP 401 Unauthorized'), null);
  assert.equal(classifyConnectionError('AUTH_FAILED: QUOTA_MAX_CLIENTS'), 'config');
  assert.equal(classifyConnectionError('AUTH_FAILED: QUOTA_MAX_GATEWAYS'), 'config');

  assert.equal(classifyConnectionError(undefined), 'transient');
  assert.equal(classifyConnectionError('   '), 'transient');
  assert.equal(classifyConnectionError('fetch failed: ECONNREFUSED'), 'transient');
});

test('connectionPhase: computeColdStartRetryDelayMs clamps bounds and grows monotonically', () => {
  assert.equal(computeColdStartRetryDelayMs(Number.NaN), 1000);
  assert.equal(computeColdStartRetryDelayMs(0), 1000);
  assert.equal(computeColdStartRetryDelayMs(1), 1000);
  assert.equal(computeColdStartRetryDelayMs(2), 2000);
  assert.equal(computeColdStartRetryDelayMs(3), 4000);
  assert.equal(computeColdStartRetryDelayMs(4), 8000);
  assert.equal(computeColdStartRetryDelayMs(5), 15000);
  assert.equal(computeColdStartRetryDelayMs(99), 15000);
});

test('connectionPhase: resolveConnectionPhase reduces all 7 phases accurately', () => {
  const base = {
    hasGatewayUrl: true,
    manualDisconnected: false,
    authError: false,
    fsmState: 'DISCONNECTED',
    isSyncing: false,
    isSyncedFlash: false,
    isColdStartRetrying: false,
    hasConnectedOnce: false,
  };

  assert.equal(resolveConnectionPhase({ ...base, hasGatewayUrl: false }), 'unconfigured');
  assert.equal(resolveConnectionPhase({ ...base, manualDisconnected: true, fsmState: 'CONNECTED' }), 'offline');
  assert.equal(resolveConnectionPhase({ ...base, authError: true, fsmState: 'RECONNECTING' }), 'offline');

  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'CONNECTED' }), 'connected');
  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'CONNECTED', isSyncing: true, isSyncedFlash: true }), 'syncing');
  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'CONNECTED', isSyncedFlash: true }), 'synced');

  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'RECONNECTING' }), 'reconnecting');
  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'CONNECTING' }), 'connecting');
  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'HANDSHAKING' }), 'connecting');
  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'CONNECTING', hasConnectedOnce: true }), 'reconnecting');
  assert.equal(resolveConnectionPhase({ ...base, fsmState: 'HANDSHAKING', isColdStartRetrying: true }), 'reconnecting');

  assert.equal(resolveConnectionPhase({ ...base, fsmState: null, isColdStartRetrying: true }), 'reconnecting');
  assert.equal(resolveConnectionPhase({ ...base, fsmState: null, isColdStartRetrying: false }), 'offline');
});

test('connectionPhase: resolveTitlebarConnectionStatus & isLegacyRpcMethodError', () => {
  assert.equal(resolveTitlebarConnectionStatus('syncing', true), 'syncing');
  assert.equal(resolveTitlebarConnectionStatus('connecting', false), 'reconnecting');
  assert.equal(resolveTitlebarConnectionStatus('reconnecting', false), 'reconnecting');
  assert.equal(resolveTitlebarConnectionStatus('connected', true), 'connected');
  assert.equal(resolveTitlebarConnectionStatus('synced', true), 'connected');
  assert.equal(resolveTitlebarConnectionStatus('offline', false), 'offline');
  assert.equal(resolveTitlebarConnectionStatus('offline', true), 'connected');
  assert.equal(resolveTitlebarConnectionStatus('unconfigured', false), 'offline');

  assert.equal(isLegacyRpcMethodError(null), false);
  assert.equal(isLegacyRpcMethodError('timeout'), false);
  assert.equal(isLegacyRpcMethodError(new Error('network error')), false);
  assert.equal(isLegacyRpcMethodError({ code: -32601, message: 'Method not found' }), true);
});
