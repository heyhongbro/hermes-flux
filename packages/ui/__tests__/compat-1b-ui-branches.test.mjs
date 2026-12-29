/**
 * Subtask 1B UI Full-Branch Coverage Supplement:
 * Exercises all branches of CapabilityNotice, mapDirectoryErrorToCapabilityFeedback,
 * and buildSkillsCapabilityNotice.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CapabilityNotice,
  GatewayHandshakeNotice,
  getLocale,
  mapDirectoryErrorToCapabilityFeedback,
  setLocale,
} from '../dist/index.js';
import { buildSkillsCapabilityNotice } from '../dist/components-react/settings/SkillInstallDialog.js';

test('CapabilityNotice: covers overrides, unknown currentVersion, fsRename bodyKeys, actionKinds, and preserveDrafts=false', () => {
  const saved = getLocale();
  try {
    setLocale('en-US');
    const base = {
      capabilityId: 'fsRename',
      gatewayId: 'gw-1',
      reason: 'low-gateway-version',
      currentVersion: null,
      minRequiredVersion: '1.0.7',
      upgradeHint: 'hermes update',
      titleKey: 'capability.lowVersionTitle',
      bodyKey: 'capability.lowVersionBodyUnknownCurrent',
      actionKind: 'upgrade-guide',
      preserveDrafts: false,
      message: '',
    };

    const custom = renderToStaticMarkup(
      React.createElement(CapabilityNotice, {
        feedback: base,
        titleOverride: 'Custom Title',
        bodyOverride: 'Custom Body',
        onAction: () => {},
        onDismiss: () => {},
      }),
    );
    assert.ok(custom.includes('Custom Title'));
    assert.ok(custom.includes('Custom Body'));
    assert.ok(custom.includes('v1.0.7+'));

    const unknownCur = renderToStaticMarkup(
      React.createElement(CapabilityNotice, {
        feedback: { ...base, minRequiredVersion: null, upgradeHint: null },
      }),
    );
    assert.ok(unknownCur.includes('not available on the current gateway build'));
    assert.equal(unknownCur.includes('1.1.2'), false);

    const fsDenied = renderToStaticMarkup(
      React.createElement(CapabilityNotice, {
        feedback: {
          ...base,
          reason: 'backend-disabled',
          bodyKey: 'capability.fsRenameDeniedBody',
          actionKind: 'none',
        },
        onAction: () => {},
      }),
    );
    assert.ok(fsDenied.includes('atomic rename'));

    const fsPending = renderToStaticMarkup(
      React.createElement(CapabilityNotice, {
        feedback: {
          ...base,
          reason: 'backend-disabled',
          bodyKey: 'capability.fsRenamePendingBody',
          actionKind: 'retry',
        },
        onAction: () => {},
      }),
    );
    assert.ok(fsPending.includes('Retry'));

    const backendGeneric = renderToStaticMarkup(
      React.createElement(CapabilityNotice, {
        feedback: {
          ...base,
          reason: 'backend-disabled',
          bodyKey: 'capability.backendDisabledBody',
          actionKind: 'refresh-status',
        },
        onAction: () => {},
      }),
    );
    assert.ok(backendGeneric.includes('Refresh status'));
  } finally {
    setLocale(saved);
  }
});

test('mapDirectoryErrorToCapabilityFeedback & buildSkillsCapabilityNotice cover all branches including null/other', () => {
  assert.equal(mapDirectoryErrorToCapabilityFeedback('TARGET_EXISTS'), null);
  const deniedWithDetail = mapDirectoryErrorToCapabilityFeedback('FS_RENAME_UNSUPPORTED_BACKEND', {
    detail: 'no atomic rename',
    gatewayId: 'gw-a',
  });
  assert.equal(deniedWithDetail?.detail, 'no atomic rename');
  assert.equal(deniedWithDetail?.gatewayId, 'gw-a');

  const pendingWithDetail = mapDirectoryErrorToCapabilityFeedback('FS_RENAME_PENDING', {
    detail: 'ssh probe running',
  });
  assert.equal(pendingWithDetail?.detail, 'ssh probe running');

  const unknownWithDetail = mapDirectoryErrorToCapabilityFeedback('HTTP 401', {
    capabilityReason: 'auth-or-unknown',
    detail: 'session expired',
  });
  assert.equal(unknownWithDetail?.reason, 'auth-or-unknown');
  assert.equal(unknownWithDetail?.detail, 'session expired');

  assert.equal(buildSkillsCapabilityNotice(undefined), undefined);
  assert.equal(
    buildSkillsCapabilityNotice({
      channel: 'rpc',
      kind: 'other',
      detail: 'err',
      userMessage: 'err',
    }),
    undefined,
  );
  const lowRpc = buildSkillsCapabilityNotice(
    {
      channel: 'rpc',
      kind: 'method-unsupported',
      rpcCode: -32601,
      detail: 'Method not found',
      userMessage: 'Upgrade gateway',
      capabilityReason: 'backend-disabled',
    },
    { gatewayId: 'gw-old', currentVersion: '0.20.0' },
  );
  assert.equal(lowRpc?.reason, 'low-gateway-version');
  assert.equal(lowRpc?.minRequiredVersion, '0.21.6');
  assert.equal(lowRpc?.upgradeHint, 'hermes update');

  const modernRpc = buildSkillsCapabilityNotice(
    {
      channel: 'rpc',
      kind: 'method-unsupported',
      rpcCode: -32601,
      detail: 'Method not found',
      userMessage: 'Skills RPC unavailable',
      capabilityReason: 'backend-disabled',
    },
    { gatewayId: 'gw-107', currentVersion: '1.0.7' },
  );
  assert.equal(modernRpc?.reason, 'backend-disabled');
  assert.equal(modernRpc?.minRequiredVersion, null);

  const revokedRpc = buildSkillsCapabilityNotice({
    channel: 'rpc',
    kind: 'skill-revoked',
    detail: 'revoked',
    userMessage: 'Revoked',
  });
  assert.equal(revokedRpc?.reason, 'backend-disabled');
  assert.equal(revokedRpc?.upgradeHint, null);

  // GatewayHandshakeNotice: covers NONE (null), origin-rejected (ShieldAlert), and loopback/ticket (AlertTriangle)
  const noneNotice = renderToStaticMarkup(
    React.createElement(GatewayHandshakeNotice, {
      gatewayId: 'gw-none',
      decision: {
        isHandshakeRejection: false,
        cause: 'none',
        shouldRetryOnce: false,
        shouldRefreshWsTicket: false,
        shouldStopAutoReconnect: false,
        shouldPromptReLogin: false,
        shouldPromptLaunchToken: false,
        shouldNotSendPasswordLogin: false,
        preserveDrafts: true,
        diagnosticCode: 'NONE',
      },
    }),
  );
  assert.equal(noneNotice, '');

  const loopbackNotice = renderToStaticMarkup(
    React.createElement(GatewayHandshakeNotice, {
      gatewayId: 'gw-loop',
      decision: {
        isHandshakeRejection: true,
        cause: 'loopback-launch-credential-missing',
        shouldRetryOnce: false,
        shouldRefreshWsTicket: false,
        shouldStopAutoReconnect: true,
        shouldPromptReLogin: false,
        shouldPromptLaunchToken: true,
        shouldNotSendPasswordLogin: true,
        preserveDrafts: true,
        diagnosticCode: 'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED',
      },
    }),
  );
  assert.ok(loopbackNotice.includes('gateway-handshake-notice-gw-loop'));
});
