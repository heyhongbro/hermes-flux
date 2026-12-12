import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildTelemetrySamplePayload } from '@hermes-flux/core';
import {
  DEFAULT_CONVERSATION_ORG_PREFS,
  getLocale,
  MobileSettingsPage,
  setLocale,
  t,
} from '../dist/index.js';
import { PrivacyDiagnosticsPanel } from '../dist/components-react/settings/PrivacyDiagnosticsPanel.js';
import { SETTINGS_SEARCH_ENTRIES } from '../dist/components-react/settings/settingsModel.js';
import { TelemetryConsentModal } from '../dist/components-react/telemetry/TelemetryConsentModal.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';

test('TTT-L2-UI-01: TelemetryConsentModal enforces symmetric outline buttons, neutral copy, valid sample JSON, and close->decline', async () => {
  const modalSource = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components-react/telemetry/TelemetryConsentModal.tsx'),
    'utf8',
  );
  // Symmetric outline variant on both buttons & onOpenChange(false) -> onDecline
  const outlineMatches = modalSource.match(/variant="outline"/g) ?? [];
  assert.equal(outlineMatches.length, 2);
  assert.match(modalSource, /if\s*\(!nextOpen\)\s*onDecline\(\)/);

  // Neutral zh/en copy (non-coercive, no "允许匿名遥测")
  const prevLocale = getLocale();
  try {
    setLocale('zh-CN');
    assert.equal(t('settings.telemetryModalTitle').includes('允许匿名遥测'), false);
    assert.match(t('settings.telemetryModalTitle'), /改进|改善/);
    assert.ok(t('settings.telemetryDeclineBtn').length > 0);
    assert.ok(t('settings.telemetryAcceptBtn').length > 0);
    setLocale('en-US');
    assert.match(t('settings.telemetryModalTitle'), /improve/i);
    assert.ok(t('settings.telemetryCollectHeading').length > 0);
    assert.ok(t('settings.telemetryNeverHeading').length > 0);
  } finally {
    setLocale(prevLocale);
  }

  // Sample payload red lines (no message/PII)
  const sample = buildTelemetrySamplePayload({
    appVersion: '0.1.4',
    platform: 'desktop_win',
    buildId: 'testbuild',
  });
  assert.equal(sample.schema_version, 1);
  assert.equal(JSON.stringify(sample).includes('"message"'), false);

  // Structural testid & mount export contracts + sample payload + closed SSR
  assert.match(modalSource, /data-testid="telemetry-consent-modal"/);
  assert.match(modalSource, /data-testid="telemetry-consent-decline"/);
  assert.match(modalSource, /data-testid="telemetry-consent-accept"/);
  assert.match(modalSource, /data-testid="telemetry-sample-json"/);
  assert.equal(
    renderToStaticMarkup(
      React.createElement(TelemetryConsentModal, {
        open: false,
        appVersion: '0.1.4',
        platform: 'desktop_win',
        buildId: 'testbuild',
        onAccept: () => {},
        onDecline: () => {},
      }),
    ),
    '',
  );
  const { mountTelemetryConsentModal } = await import('../dist/components-react/telemetry/mount.js');
  assert.equal(typeof mountTelemetryConsentModal, 'function');
});

test('TTT-L2-UI-02: PrivacyDiagnosticsPanel and MobileSettingsPage maintain full control parity and anchor registration', () => {
  const entry = SETTINGS_SEARCH_ENTRIES.find((e) => e.id === 'telemetry-opt-in');
  assert.equal(Boolean(entry), true);
  assert.equal(entry?.sectionId, 'general');

  const recentSummaries = [
    {
      sentAtMs: 1_750_000_000_000,
      kind: 'startup',
      payload: { schema_version: 1, anon_id: '11111111-1111-4111-8111-111111111111' },
    },
  ];

  // Desktop PrivacyDiagnosticsPanel renders full parity markup & anchor
  const desktopHtml = renderToStaticMarkup(
    React.createElement(PrivacyDiagnosticsPanel, {
      enabled: true,
      anonIdShort: '11111111',
      recentSummaries,
      onToggle: () => {},
      onResetAnonId: () => {},
      onExportDiagnostics: () => {},
    }),
  );
  assert.equal(desktopHtml.includes('data-testid="telemetry-opt-in-switch"'), true);
  assert.equal(desktopHtml.includes('aria-checked="true"'), true);
  assert.equal(desktopHtml.includes('data-testid="telemetry-recent-btn"'), true);
  assert.equal(desktopHtml.includes('data-testid="telemetry-reset-id-btn"'), true);
  assert.equal(desktopHtml.includes('data-testid="telemetry-export-btn"'), true);
  assert.equal(desktopHtml.includes('ID: 11111111'), true);
  assert.equal(desktopHtml.includes('telemetry-opt-in'), true);

  // MobileSettingsPage parity (switch, anonIdShort, recent toggle, reset, export)
  const mobileCalls = [];
  const mobileDriver = createHookDriver();
  const mobileMount = mobileDriver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'general',
      snapshot: {
        locale: 'zh',
        platform: 'android',
        appVersion: '0.1.4',
        gateway: { status: 'connected', url: 'https://gw.example', latencyMs: 12 },
        providerViews: { status: 'ready', data: [] },
        fontPrefs: { uiFont: 'system', codeFont: 'system', sizeScale: 'default' },
        activityVariant: 'surf-ribbon',
        orgPrefs: { ...DEFAULT_CONVERSATION_ORG_PREFS },
        telemetry: {
          enabled: false,
          anonIdShort: 'abcd1234',
          recentSummaries,
        },
      },
      appearancePref: 'dark',
      settingsActions: {
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
        onTelemetryToggle: (v) => mobileCalls.push(['toggle', v]),
        onTelemetryResetAnonId: () => mobileCalls.push(['reset']),
        onExportDiagnostics: () => mobileCalls.push(['export']),
      },
      onSetConversationOrgPrefs: () => {},
      onSetAppearancePreference: () => {},
      onSelectSubpage: () => {},
      onClose: () => {},
    }),
  );
  try {
    const html = renderToStaticMarkup(mobileMount.tree);
    assert.equal(html.includes('ID: abcd1234'), true);
    findByTestId(mobileMount.tree, 'mobile-telemetry-opt-in-switch').props.onClick();
    findByTestId(mobileMount.tree, 'mobile-telemetry-reset-id-btn').props.onClick();
    findByTestId(mobileMount.tree, 'mobile-telemetry-export-btn').props.onClick();
    findByTestId(mobileMount.tree, 'mobile-telemetry-recent-btn').props.onClick();
    mobileMount.rerender();
    assert.deepEqual(mobileCalls, [['toggle', true], ['reset'], ['export']]);
    const mobileRecentPre = findByTestId(mobileMount.tree, 'mobile-telemetry-recent-pre');
    assert.equal(String(mobileRecentPre.props.children).includes('startup'), true);
  } finally {
    mobileMount.unmount();
  }
});
