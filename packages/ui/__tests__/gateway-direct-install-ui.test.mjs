import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '../dist/index.js';
import { GatewayDirectInstallModal, resolveDirectInstallHeader } from '../dist/components-react/settings/GatewayDirectInstallModal.js';
import { MobileRoutePickerSheet } from '../dist/components-react/settings/MobileRoutePickerSheet.js';
import { GatewaySettingsPanel } from '../dist/components-react/settings/GatewaySettingsPanel.js';
import { Switch } from '../dist/components-react/primitives/Switch.js';
import { OnboardingCloudAuthStep } from '../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js';
import { createHookDriver, findAll, findByTestId } from './helpers/reactHookDriver.mjs';

const directGw = {
  id: 'gw_local',
  name: 'Lab Box',
  url: 'http://192.168.1.20:9119',
  enabled: true,
  status: 'connected',
  routeKind: 'lan',
  activeRouteKind: 'lan',
  hasRelay: false,
  endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.20:9119', enabled: true }],
  pluginUpdate: { installed: false, nativeManageSupported: true, phase: 'up_to_date', checkedAtMs: 0 },
};

test('GatewayDirectInstallModal renders all phases in modal & inline-sheet with strict manual fallback copy', () => {
  setLocale('zh-CN');
  const phases = [
    { phase: 'ready', mode: 'install_and_bind', steps: { install: 'pending', restart: 'pending', enroll: 'pending' } },
    { phase: 'bind_only', mode: 'bind_only', steps: { install: 'skipped', restart: 'skipped', enroll: 'pending' } },
    { phase: 'installing', mode: 'install_and_bind', steps: { install: 'active', restart: 'pending', enroll: 'pending' }, technicalLog: ['inspect ok'] },
    { phase: 'consent_required', mode: 'install_and_bind', steps: { install: 'active', restart: 'pending', enroll: 'pending' }, consent: { sha: 'abc', deltaLines: ['net:outbound'] } },
    { phase: 'scan_caution', mode: 'install_and_bind', steps: { install: 'active', restart: 'pending', enroll: 'pending' }, scanFindings: [{ severity: 'medium', message: 'subprocess' }] },
    { phase: 'scan_blocked', mode: 'install_and_bind', steps: { install: 'error', restart: 'pending', enroll: 'pending' }, scanFindings: [{ severity: 'high', message: 'blocked' }] },
    { phase: 'conflict_409', mode: 'install_and_bind', steps: { install: 'done', restart: 'done', enroll: 'error' }, conflictInstanceId: 'inst_x' },
    { phase: 'failed', mode: 'install_and_bind', steps: { install: 'error', restart: 'pending', enroll: 'pending' }, errorMessage: 'boom' },
    { phase: 'done', mode: 'install_and_bind', steps: { install: 'done', restart: 'done', enroll: 'done' }, enrolledInstanceId: 'inst_ok' },
  ];

  for (const state of phases) {
    const html = renderToStaticMarkup(React.createElement(GatewayDirectInstallModal, {
      open: true,
      presentation: state.phase === 'installing' ? 'inline-sheet' : 'modal',
      density: state.phase === 'installing' ? 'mobile' : 'desktop',
      gateway: { ...directGw, relayInstall: { targetKey: 'url:x', gatewayId: 'gw_local', updatedAtMs: 0, ...state } },
      actions: {},
      onClose: () => {},
      onSwitchToManualInstall: () => {},
      onSwitchPolicy: () => {},
    }));
    assert.equal(html.includes('原有'), false, `phase ${state.phase} must not say 原有`);
    assert.equal(html.includes('现有'), false, `phase ${state.phase} must not say 现有`);
    if (state.phase === 'done') {
      assert.match(html, /保持自动择优（推荐）/);
      assert.match(html, /立即切为云端中继/);
      assert.match(html, /gateway-direct-install-done-icon/);
      assert.equal(html.includes('gateway-direct-install-steps'), false);
    } else if (state.phase !== 'installing' && state.phase !== 'restarting' && state.phase !== 'enrolling') {
      assert.match(html, /手动安装插件/, `phase ${state.phase} must show 手动安装插件`);
    } else {
      assert.match(html, /进行中/);
      assert.match(html, /1\. 安装并启用中继插件/);
      assert.match(html, /2\. 恢复网关连接/);
      assert.match(html, /3\. 绑定云账号并启动中继/);
      const modalRunningHtml = renderToStaticMarkup(React.createElement(GatewayDirectInstallModal, {
        open: true,
        presentation: 'modal',
        density: 'desktop',
        gateway: { ...directGw, relayInstall: { targetKey: 'url:x', gatewayId: 'gw_local', updatedAtMs: 0, ...state } },
        actions: {},
        onClose: () => {},
        onSwitchToManualInstall: () => {},
        onSwitchPolicy: () => {},
      }));
      assert.match(modalRunningHtml, /正在开启云端中继/);
      const hdr = resolveDirectInstallHeader(state.phase, false, state);
      assert.match(hdr.title, /正在开启云端中继/);
    }
    if (state.phase === 'ready') {
      assert.match(html, /直接通过网关安装并开启中继/);
      assert.match(html, /一键安装并开启/);
      assert.match(html, /gateway-direct-install-target-strip/);
    }
    if (state.phase === 'bind_only') {
      assert.match(html, /绑定此网关到当前云账号/);
      assert.match(html, /一键绑定并开启/);
    }
    if (state.phase === 'failed') {
      assert.match(html, /自动安装未完成/);
      assert.match(html, /重试自动安装/);
    }
    if (state.phase === 'conflict_409') {
      assert.match(html, /hermes relay unbind/);
      assert.match(html, /我知道了/);
      assert.match(html, /返回/);
    }
  }

  // English copy parity
  setLocale('en-US');
  const enHtml = renderToStaticMarkup(React.createElement(GatewayDirectInstallModal, {
    open: true,
    presentation: 'modal',
    density: 'desktop',
    gateway: directGw,
    actions: {},
    onClose: () => {},
    onSwitchToManualInstall: () => {},
    onSwitchPolicy: () => {},
  }));
  assert.match(enHtml, /Install manually/);
  setLocale('zh-CN');
});

test('GatewayDirectInstallModal collapsible technical log toggles cleanly and MobileRoutePickerSheet transitions in-place', () => {
  setLocale('zh-CN');
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayDirectInstallModal, {
      open: true,
      presentation: 'modal',
      density: 'desktop',
      gateway: {
        ...directGw,
        relayInstall: {
          targetKey: 'gw:gw_local',
          gatewayId: 'gw_local',
          phase: 'installing',
          mode: 'install_and_bind',
          steps: { install: 'active', restart: 'pending', enroll: 'pending' },
          technicalLog: ['line-1', 'line-2'],
          updatedAtMs: 0,
        },
      },
      actions: {},
      onClose: () => {},
      onSwitchToManualInstall: () => {},
      onSwitchPolicy: () => {},
    }),
  );
  try {
    const toggle = findByTestId(mounted.tree, 'gateway-direct-install-tech-toggle');
    assert.equal(toggle.props['aria-expanded'], false);
    toggle.props.onClick();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-direct-install-tech-toggle').props['aria-expanded'], true);
  } finally {
    mounted.unmount();
  }

  // MobileRoutePickerSheet transitions picker -> direct-install -> manual fallback
  let view = 'picker';
  let manualClicks = 0;
  const sheetDriver = createHookDriver();
  const sheet = sheetDriver.mount(() =>
    React.createElement(MobileRoutePickerSheet, {
      view,
      onViewChange: (v) => { view = v; },
      gateway: directGw,
      cloudSignedIn: true,
      busy: false,
      normalizedPolicy: 'auto',
      canSelectDirect: true,
      canSelectRelay: false,
      pluginInstalled: false,
      routeNotices: [{ testId: 'n1', text: 'hint' }],
      actions: { onStartDirectRelayInstall: async () => {} },
      onChangePolicy: () => {},
      onOpenAddresses: () => {},
      onBindRelay: () => { manualClicks += 1; },
    }),
  );
  try {
    findByTestId(sheet.tree, 'gateway-route-opt-relay-only').props.onClick();
    assert.equal(view, 'direct-install');
    sheet.rerender();
    assert.ok(findByTestId(sheet.tree, 'gateway-mobile-direct-install-sheet'));
    findByTestId(sheet.tree, 'gateway-direct-install-manual-btn').props.onClick();
    assert.equal(manualClicks, 1);
    assert.equal(view, 'closed');
  } finally {
    sheet.unmount();
  }
});

test('GatewaySettingsPanel returns straight to manage + direct install sheet after cloud sign-in', () => {
  setLocale('zh-CN');
  let snap = {
    isOpen: true,
    section: 'gateway',
    locale: 'zh',
    theme: 'ayu-dark',
    providerViews: { status: 'ready', data: [] },
    gateway: { status: 'connected', url: '', username: '' },
    fontPrefs: { sizeScale: 'medium' },
    gateways: [directGw],
    relayAccount: { status: 'signed_out', instances: [], busy: false },
  };
  const driver = createHookDriver({}, { shallowComponents: [Switch, OnboardingCloudAuthStep] });
  const mounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: snap,
      actions: { onStartDirectRelayInstall: async () => {} },
      gateway: { draft: { url: '', username: '', password: '' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      mobileShell: { onNestedNavChange: () => {}, onHeaderActionChange: () => {} },
    }),
  );
  try {
    findByTestId(mounted.tree, 'gateway-manage-btn-gw_local').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-manage-route-policy-row').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-route-opt-relay-only').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-relay-guide-login-btn').props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-cloud-auth-subpage'));
    const authStep = findAll(mounted.tree, (n) => typeof n.props?.onAuthenticated === 'function')[0];
    snap = { ...snap, relayAccount: { status: 'signed_in', email: 'u@example.com', instances: [], busy: false } };
    authStep.props.onAuthenticated();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-manage-subpage-gw_local'));
  } finally {
    mounted.unmount();
  }
});
