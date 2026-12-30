/**
 * Subtask 1B Round 10 regression tests (UI Blind Review Remediation) —
 * UI-1 (CapabilityNotice removes Surface border color overrides: no border-destructive/border-warning),
 * UI-2 (CapabilityNotice removes fullWidth on non-primary mobile buttons; compact right-aligned row),
 * UI-3 (hub-source-deprecated preserves static "skills.sh" copy in zh-CN & en-US without weakening untrusted sanitization),
 * UI-4 (SkillInstallDialog suppresses EmptyState below rejected search CapabilityNotice / error),
 * UI-5 (GatewayHandshakeNotice rendered outside <button> in Desktop & Mobile with embedded flat inset mode),
 * UI-6 (ProjectDirectoryPicker passes density="mobile", uses >= gap-2, and stacks rootPath vertically on mobile).
 * (packages/ui/__tests__/compat-1b-round10-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  classifySkillsRpcError,
  classifyWsHandshakeRejection,
} from '@hermes-flux/core';
import {
  CapabilityNotice,
  GatewaySettingsPanel,
  ProjectDirectoryPicker,
  setLocale,
} from '../dist/index.js';
import {
  SkillInstallDialog,
  buildSkillsCapabilityNotice,
} from '../dist/components-react/settings/SkillInstallDialog.js';
import { GatewayHandshakeNotice } from '../dist/components-react/settings/GatewayHandshakeNotice.js';
import { MobileGatewayListCard } from '../dist/components-react/settings/GatewayMobileViews.js';
import { createHookDriver } from './helpers/hookDriver.mjs';

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

test('UI-1: CapabilityNotice uses canonical Surface border-border-subtle without border-destructive/border-warning overrides', () => {
  setLocale('en-US');
  const reasons = [
    { reason: 'low-gateway-version', actionKind: 'upgrade-guide', upgradeHint: 'hermes update', minRequiredVersion: '1.1.2', currentVersion: '0.22.5' },
    { reason: 'backend-disabled', actionKind: 'none', upgradeHint: null, minRequiredVersion: '1.0.7', currentVersion: '1.1.2' },
    { reason: 'relay-blocked', actionKind: 'switch-direct', upgradeHint: null, minRequiredVersion: '1.1.0', currentVersion: '1.1.2' },
    { reason: 'auth-or-unknown', actionKind: 'reauthenticate', upgradeHint: null, minRequiredVersion: '1.0.7', currentVersion: null },
  ];

  for (const cfg of reasons) {
    const html = renderToStaticMarkup(
      React.createElement(CapabilityNotice, {
        feedback: {
          capabilityId: 'fsRename',
          gatewayId: 'gw-ui1',
          reason: cfg.reason,
          currentVersion: cfg.currentVersion,
          minRequiredVersion: cfg.minRequiredVersion,
          upgradeHint: cfg.upgradeHint,
          titleKey: 'capability.backendDisabledTitle',
          bodyKey: 'capability.backendDisabledBody',
          actionKind: cfg.actionKind,
          preserveDrafts: true,
          message: 'Capability unavailable',
        },
        density: 'desktop',
        onDismiss: () => {},
      }),
    );
    const rootTagMatch = /<div[^>]*data-testid="capability-notice"[^>]*>/.exec(html);
    assert.ok(rootTagMatch, `${cfg.reason}: root element must exist`);
    const rootTag = rootTagMatch[0];
    assert.ok(rootTag.includes('border-border-subtle'), `${cfg.reason}: must retain canonical border-border-subtle`);
    assert.ok(!rootTag.includes('border-destructive'), `${cfg.reason}: must NOT override Surface with border-destructive`);
    assert.ok(!rootTag.includes('border-warning'), `${cfg.reason}: must NOT override Surface with border-warning`);
    assert.ok(
      !/(?:^|[\s"])border-border(?=[\s"]|$)/.test(rootTag),
      `${cfg.reason}: must NOT override Surface with border-border`,
    );
    assert.ok(
      rootTag.includes(`data-capability-reason="${cfg.reason}"`),
      `${cfg.reason}: must retain semantic data-capability-reason`,
    );
  }
});

test('UI-2: CapabilityNotice on mobile renders non-primary ghost/outline buttons inline right-aligned without fullWidth', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(CapabilityNotice, {
      feedback: {
        capabilityId: 'fileVersionRollback',
        gatewayId: 'gw-ui2',
        reason: 'low-gateway-version',
        currentVersion: '0.22.5',
        minRequiredVersion: '1.1.2',
        upgradeHint: 'hermes update',
        titleKey: 'capability.lowVersionTitle',
        bodyKey: 'capability.lowVersionBody',
        actionKind: 'upgrade-guide',
        preserveDrafts: true,
        message: 'Upgrade required',
      },
      density: 'mobile',
      onAction: () => {},
      onDismiss: () => {},
    }),
  );

  assert.ok(!html.includes('flex-col-reverse items-stretch'), 'mobile notice actions must NOT stack stretched full-width');
  assert.ok(html.includes('justify-end'), 'mobile notice actions must be right-aligned inline');

  const dismissMatch = /<button[^>]*data-testid="capability-notice-dismiss"[^>]*>/.exec(html);
  const actionMatch = /<button[^>]*data-testid="capability-notice-action"[^>]*>/.exec(html);
  assert.ok(dismissMatch && actionMatch, 'both dismiss and action buttons must render');
  assert.ok(!dismissMatch[0].includes('w-full'), 'mobile ghost Dismiss button must NOT have w-full');
  assert.ok(!actionMatch[0].includes('w-full'), 'mobile outline Action button must NOT have w-full');
  assert.ok(dismissMatch[0].includes('data-density="mobile"'), 'dismiss button must carry data-density="mobile"');
  assert.ok(actionMatch[0].includes('data-density="mobile"'), 'action button must carry data-density="mobile"');
});

test('UI-3: hub-source-deprecated preserves static "skills.sh" copy verbatim in zh-CN & en-US while untrusted errors stay sanitized', () => {
  const deprecatedErrMsg =
    'Hermes no longer sources skills from skills.sh. Existing installed copies are left unchanged.';

  setLocale('zh-CN');
  const zhClassified = classifySkillsRpcError({ code: 4000, message: deprecatedErrMsg }, 'zh');
  const zhNotice = buildSkillsCapabilityNotice(zhClassified, { gatewayId: 'gw-ui3', currentVersion: '1.1.2' });
  const zhHtml = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: zhNotice }));
  assert.ok(
    zhHtml.includes('Hermes 已停止从 skills.sh 检索技能；已安装的本地副本不受影响。'),
    `zh-CN hub-source-deprecated must preserve exact skills.sh copy, got: ${zhHtml}`,
  );

  setLocale('en-US');
  const enClassified = classifySkillsRpcError({ code: 4000, message: deprecatedErrMsg }, 'en');
  const enNotice = buildSkillsCapabilityNotice(enClassified, { gatewayId: 'gw-ui3', currentVersion: '1.1.2' });
  const enHtml = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: enNotice }));
  assert.ok(
    enHtml.includes('Hermes no longer sources skills from skills.sh. Existing installed copies are left unchanged.'),
    `en-US hub-source-deprecated must preserve exact skills.sh copy, got: ${enHtml}`,
  );

  // Control: untrusted revoked error MUST still strip raw URL/host/path
  const revokedClassified = classifySkillsRpcError(
    { code: -32000, message: 'Revoked at https://private.example/secret /home/Sample User/private/Plans (1.1.2)' },
    'en',
  );
  const revokedNotice = buildSkillsCapabilityNotice(revokedClassified, { gatewayId: 'gw-ui3', currentVersion: '1.1.2' });
  const revokedHtml = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: revokedNotice }));
  for (const bad of ['https://', 'private.example', '/home/', 'Sample', 'Plans']) {
    assert.ok(!revokedHtml.includes(bad), `untrusted revoked error leaked "${bad}": ${revokedHtml}`);
  }
  assert.ok(revokedHtml.includes('1.1.2'));
});

test('UI-4: SkillInstallDialog suppresses EmptyState below rejected search CapabilityNotice in dialog and page modes while keeping clean empty state', async () => {
  setLocale('en-US');

  for (const presentation of ['dialog', 'page']) {
    const driver = createHookDriver();
    const deprecatedErr = classifySkillsRpcError(
      {
        code: 4000,
        message: 'Hermes no longer sources skills from skills.sh. Existing installed copies are left unchanged.',
      },
      'en',
    );
    let mode = 'deprecated';
    const makeProps = () => ({
      open: true,
      presentation,
      pageDensity: 'mobile',
      gatewayId: 'gw-ui4',
      gatewayVersion: '1.1.2',
      targetProfile: 'default',
      installedNames: new Set(),
      onClose: () => {},
      onNotify: () => {},
      onSearchSkills: async () => {
        if (mode === 'deprecated') {
          return { ok: false, message: deprecatedErr.userMessage, skillsError: deprecatedErr };
        }
        return { ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } };
      },
    });

    driver.render(React.createElement(SkillInstallDialog, makeProps()));
    await flushMicrotasks();
    const rejectedTree = driver.render(React.createElement(SkillInstallDialog, makeProps()));
    const rejectedHtml = renderToStaticMarkup(rejectedTree);

    assert.ok(
      rejectedHtml.includes('data-testid="skill-hub-capability-notice"'),
      `${presentation}: rejected search must display CapabilityNotice`,
    );
    assert.ok(
      rejectedHtml.includes('skills.sh'),
      `${presentation}: rejected search must preserve skills.sh`,
    );
    assert.ok(
      !rejectedHtml.includes('No matching skills found'),
      `${presentation}: MUST NOT render EmptyState beneath rejected search CapabilityNotice`,
    );

    // Control: clean 0-row search still shows EmptyState
    mode = 'empty';
    driver.findByType(rejectedTree, 'form').props.onSubmit({ preventDefault() {} });
    await flushMicrotasks();
    const emptyTree = driver.render(React.createElement(SkillInstallDialog, makeProps()));
    const emptyHtml = renderToStaticMarkup(emptyTree);
    assert.ok(
      emptyHtml.includes('No matching skills found'),
      `${presentation}: clean 0-row search must still display EmptyState`,
    );
  }
});

test('UI-5: GatewayHandshakeNotice renders outside <button> in Desktop & Mobile gateway rows and uses flat embedded inset mode without card-in-card', () => {
  setLocale('zh-CN');
  const originDecision = classifyWsHandshakeRejection({
    close: { code: 4403, wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    priorRetryCount: 0,
  });

  // Standalone embedded mode renders flat border-t inset (no bg-card Surface wrapper)
  const embeddedHtml = renderToStaticMarkup(
    React.createElement(GatewayHandshakeNotice, {
      gatewayId: 'gw-emb',
      decision: originDecision,
      embedded: true,
      compact: true,
    }),
  );
  assert.ok(embeddedHtml.includes('data-embedded="true"'), 'embedded mode must set data-embedded="true"');
  assert.ok(!embeddedHtml.includes('data-atom="surface"'), 'embedded mode must NOT nest Surface card inside card');
  assert.ok(!embeddedHtml.includes('bg-card'), 'embedded mode must NOT render bg-card inside bg-card');
  assert.ok(embeddedHtml.includes('border-t'), 'embedded mode must separate cleanly via border-t');

  const gatewayItem = {
    id: 'gw-loopback-reject',
    name: 'Loopback Dev',
    url: 'http://127.0.0.1:18712',
    status: 'offline',
    enabled: true,
    routeKind: 'direct',
    handshakeRejection: originDecision,
  };

  // MobileGatewayListCard: notice MUST be outside <button data-testid="gateway-manage-btn-..."> and embedded
  const mobileHtml = renderToStaticMarkup(
    React.createElement(MobileGatewayListCard, {
      gateways: [gatewayItem],
      optimisticEnabled: {},
      canToggleEnabled: true,
      onSelectGateway: () => {},
      onToggleEnabled: () => {},
      renderRecoveryAction: () => null,
      gatewayFeedback: (s) => s,
    }),
  );
  const mobileBtnMatch = /<button[^>]*data-testid="gateway-manage-btn-gw-loopback-reject"[\s\S]*?<\/button>/.exec(
    mobileHtml,
  );
  assert.ok(mobileBtnMatch, 'mobile gateway manage button must exist');
  assert.ok(
    !mobileBtnMatch[0].includes('gateway-handshake-notice-gw-loopback-reject'),
    'Mobile GatewayHandshakeNotice MUST NOT be nested inside <button>',
  );
  assert.ok(
    mobileHtml.includes('data-testid="gateway-handshake-notice-gw-loopback-reject"') &&
      mobileHtml.includes('data-embedded="true"'),
    'Mobile GatewayHandshakeNotice must render as embedded sibling inside gateway item',
  );

  // Desktop GatewaySettingsPanel: notice MUST be outside <button class="hf-gw-row-body ..."> and embedded
  const desktopHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: {
        isOpen: true,
        section: 'gateway',
        connectionStatus: 'offline',
        connectionError: null,
        url: gatewayItem.url,
        username: '',
        hasStoredPassword: false,
        authRequired: false,
        gateways: [gatewayItem],
        selectedGatewayId: 'gw-loopback-reject',
        defaultGatewayId: 'gw-loopback-reject',
        projects: [],
        activeProjectId: null,
        profileName: 'default',
      },
      gateway: {
        draft: { url: gatewayItem.url, username: '', password: '' },
        dirty: false,
        saving: false,
        error: null,
        savedNotice: false,
        onChange: () => {},
        onSave: async () => ({ ok: true }),
      },
      actions: {},
    }),
  );
  const desktopBtnMatch = /<button[^>]*data-testid="gateway-row-body-gw-loopback-reject"[\s\S]*?<\/button>/.exec(
    desktopHtml,
  );
  assert.ok(desktopBtnMatch, 'desktop gateway row body button must exist');
  assert.ok(
    !desktopBtnMatch[0].includes('gateway-handshake-notice-gw-loopback-reject'),
    'Desktop GatewayHandshakeNotice MUST NOT be nested inside <button>',
  );
  assert.ok(
    desktopHtml.includes('data-testid="gateway-handshake-notice-gw-loopback-reject"') &&
      desktopHtml.includes('data-embedded="true"'),
    'Desktop GatewayHandshakeNotice must render as embedded sibling outside row button',
  );
});

test('UI-6: ProjectDirectoryPicker on mobile passes density="mobile", uses gap-2, and stacks rootPath vertically', async () => {
  setLocale('en-US');
  const driver = createHookDriver();
  const makeProps = () => ({
    value: '/workspace/reports',
    variant: 'mobile',
    gatewayId: 'gw-ui6',
    profileName: 'default',
    isConnected: true,
    onSelectPath: () => {},
    onBrowse: async () => ({
      ok: true,
      currentPath: '/workspace',
      rootPath: '/workspace',
      source: 'gateway_api',
      canCreate: true,
      canRename: true,
      entries: [{ name: 'reports', path: '/workspace/reports' }],
    }),
    onCreateDirectory: async () => ({ ok: true, path: '/workspace/new' }),
    onRenameDirectory: async () => ({ ok: true, path: '/workspace/renamed' }),
  });

  driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  await flushMicrotasks();
  const tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  const html = renderToStaticMarkup(tree);

  // Header stacks title and rootPath vertically on mobile so /workspace cannot collapse to 0px
  const headerMetaMatch = /<div[^>]*data-testid="dir-picker-header-meta"[^>]*>/.exec(html);
  assert.ok(headerMetaMatch, 'mobile picker must render dir-picker-header-meta');
  assert.ok(headerMetaMatch[0].includes('flex-col'), 'mobile picker header meta must stack vertically (flex-col)');
  assert.ok(
    html.includes('data-testid="dir-picker-root-path"') && html.includes('/workspace'),
    'mobile picker must render readable rootPath /workspace',
  );

  // Mobile action buttons carry data-density="mobile"
  const newFolderBtn = /<button[^>]*data-testid="dir-picker-new-root-folder"[^>]*>/.exec(html);
  const refreshBtn = /<button[^>]*data-testid="dir-picker-refresh"[^>]*>/.exec(html);
  const renameBtn = /<button[^>]*data-dir-rename="\/workspace\/reports"[^>]*>/.exec(html);
  assert.ok(newFolderBtn && refreshBtn && renameBtn, 'header and row buttons must render');
  assert.ok(newFolderBtn[0].includes('data-density="mobile"'), 'new-folder button must pass density="mobile"');
  assert.ok(refreshBtn[0].includes('data-density="mobile"'), 'refresh button must pass density="mobile"');
  assert.ok(renameBtn[0].includes('data-density="mobile"'), 'row rename button must pass density="mobile"');

  // Inline rename row also passes density="mobile" and uses gap-2 (not gap-1)
  driver.findByProp(tree, 'data-dir-rename', '/workspace/reports').props.onClick();
  const renameTree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  const renameHtml = renderToStaticMarkup(renameTree);
  const confirmBtn = /<button[^>]*data-testid="dir-picker-rename-confirm"[^>]*>/.exec(renameHtml);
  assert.ok(confirmBtn, 'rename confirm button must render');
  assert.ok(confirmBtn[0].includes('data-density="mobile"'), 'rename confirm button must pass density="mobile"');
  assert.ok(
    renameHtml.includes('data-testid="dir-picker-inline-rename"') &&
      /<div[^>]*data-testid="dir-picker-inline-rename"[^>]*gap-2/.test(renameHtml),
    'mobile inline rename bar must use >= gap-2 to prevent touch target overlap',
  );
});
