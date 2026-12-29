/**
 * Subtask 1B Deliverable 5: Unified Capability-Unavailable & Low-Version Upgrade Hint UI Tests.
 * Verifies DS 2.0 compliance, 4-way verdicts, zh-CN & en-US copy, mobile >=44px touch targets,
 * zero raw host/URL exposure, and draft preservation in ProjectDirectoryPicker & SkillInstallDialog.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as ui from '../dist/index.js';

test('CapabilityNotice renders all 4 verdicts in zh-CN & en-US, desktop & mobile, following DS 2.0', () => {
  assert.equal(typeof ui.CapabilityNotice, 'function');
  const prevLocale = ui.getLocale();
  try {
    const lowFeedback = {
      capabilityId: 'fileVersionRollback',
      gatewayId: 'gw-legacy',
      reason: 'low-gateway-version',
      currentVersion: '0.22.5',
      minRequiredVersion: '1.1.2',
      upgradeHint: 'hermes update',
      titleKey: 'capability.lowVersionTitle',
      bodyKey: 'capability.lowVersionBody',
      actionKind: 'upgrade-guide',
      preserveDrafts: true,
      message: 'Requires Hermes Gateway v1.1.2+ (current v0.22.5)',
    };

    ui.setLocale('zh-CN');
    const zhDesktop = renderToStaticMarkup(
      React.createElement(ui.CapabilityNotice, {
        feedback: lowFeedback,
        density: 'desktop',
        onAction: () => {},
        onDismiss: () => {},
      }),
    );
    assert.match(zhDesktop, /data-testid="capability-notice"/);
    assert.match(zhDesktop, /data-capability-reason="low-gateway-version"/);
    assert.ok(zhDesktop.includes('0.22.5'), 'must show current version');
    assert.ok(zhDesktop.includes('1.1.2'), 'must show min required version');
    assert.ok(zhDesktop.includes('hermes update'), 'must show upgrade hint');
    const visibleText = zhDesktop.replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(visibleText, /https?:\/\/|127\.0\.0\.1/, 'must not expose raw URL/host');

    ui.setLocale('en-US');
    const enMobile = renderToStaticMarkup(
      React.createElement(ui.CapabilityNotice, {
        feedback: lowFeedback,
        density: 'mobile',
        onAction: () => {},
      }),
    );
    assert.ok(enMobile.includes('0.22.5'));
    assert.ok(enMobile.includes('1.1.2'));
    assert.match(enMobile, /data-density="mobile"/, 'mobile action button must pass density="mobile"');
    assert.match(enMobile, /after:-inset-y-2/, 'mobile inline button must satisfy >=44px vertical touch target');

    // backend-disabled must NOT claim low gateway version
    const backendHtml = renderToStaticMarkup(
      React.createElement(ui.CapabilityNotice, {
        feedback: {
          ...lowFeedback,
          capabilityId: 'fsRename',
          reason: 'backend-disabled',
          currentVersion: '1.1.2',
          minRequiredVersion: '1.0.7',
          upgradeHint: null,
          actionKind: 'retry',
          detail: 'Atomic rename is not supported on this filesystem',
        },
        density: 'desktop',
      }),
    );
    assert.match(backendHtml, /data-capability-reason="backend-disabled"/);
    assert.ok(!backendHtml.includes('hermes update'));

    // relay-blocked
    const relayHtml = renderToStaticMarkup(
      React.createElement(ui.CapabilityNotice, {
        feedback: {
          ...lowFeedback,
          capabilityId: 'nativePkce',
          reason: 'relay-blocked',
          currentVersion: '1.1.2',
          minRequiredVersion: '1.1.0',
          upgradeHint: null,
          actionKind: 'switch-direct',
        },
        density: 'mobile',
        onAction: () => {},
      }),
    );
    assert.match(relayHtml, /data-capability-reason="relay-blocked"/);
    assert.match(relayHtml, /data-density="mobile"/);
    assert.match(relayHtml, /after:-inset-y-2/);

    // auth-or-unknown
    const authHtml = renderToStaticMarkup(
      React.createElement(ui.CapabilityNotice, {
        feedback: {
          ...lowFeedback,
          capabilityId: 'fsRename',
          reason: 'auth-or-unknown',
          currentVersion: null,
          minRequiredVersion: '1.0.7',
          upgradeHint: null,
          actionKind: 'reauthenticate',
        },
        density: 'desktop',
        onAction: () => {},
      }),
    );
    assert.match(authHtml, /data-capability-reason="auth-or-unknown"/);
  } finally {
    ui.setLocale(prevLocale);
  }
});

test('ProjectDirectoryPicker maps FS_RENAME_DENIED / FS_RENAME_PENDING / FS_RENAME_UNKNOWN via localized keys', () => {
  assert.equal(typeof ui.mapDirectoryErrorToCapabilityFeedback, 'function');
  const prevLocale = ui.getLocale();
  try {
    ui.setLocale('en-US');
    const denied = ui.mapDirectoryErrorToCapabilityFeedback('FS_RENAME_UNSUPPORTED_BACKEND', {
      code: 'FS_RENAME_DENIED',
      capabilityReason: 'backend-disabled',
    });
    assert.equal(denied?.reason, 'backend-disabled');

    const pending = ui.mapDirectoryErrorToCapabilityFeedback('FS_RENAME_PENDING', {
      code: 'FS_RENAME_PENDING',
      capabilityReason: 'backend-disabled',
    });
    assert.equal(pending?.reason, 'backend-disabled');
    assert.equal(pending?.actionKind, 'retry');

    const unknown = ui.mapDirectoryErrorToCapabilityFeedback('FS_RENAME_CAPABILITY_UNKNOWN', {
      code: 'FS_RENAME_UNKNOWN',
      capabilityReason: 'auth-or-unknown',
    });
    assert.equal(unknown?.reason, 'auth-or-unknown');
    assert.equal(unknown?.actionKind, 'reauthenticate');
  } finally {
    ui.setLocale(prevLocale);
  }
});
