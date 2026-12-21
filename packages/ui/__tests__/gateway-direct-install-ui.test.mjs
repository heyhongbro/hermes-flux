import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '../dist/index.js';
import { GatewayDirectInstallModal, resolveDirectInstallHeader } from '../dist/components-react/settings/GatewayDirectInstallModal.js';
import { MobileRoutePickerSheet } from '../dist/components-react/settings/MobileRoutePickerSheet.js';
import { GatewaySettingsPanel } from '../dist/components-react/settings/GatewaySettingsPanel.js';
import { GatewayScopeGuard } from '../dist/components-react/patterns/GatewaySwitcher.js';
import { GatewayManageSubpage } from '../dist/components-react/settings/GatewayManageSubpage.js';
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
      assert.doesNotMatch(html, /中继隧道在线|插件已上线|gateway-direct-install-done-icon/);
      assert.match(html, /等待中继上线/);
      assert.equal(html.includes('gateway-direct-install-steps'), false);
    } else if (['consent_required', 'conflict_409'].includes(state.phase)) {
      assert.doesNotMatch(html, /gateway-direct-install-manual-btn/);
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
      assert.doesNotMatch(html, /gateway-direct-install-steps/);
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

test('gateway recovery and installation actions use real mobile targets, desktop retains regular size', () => {
  for (const density of ['desktop', 'mobile']) {
    for (const status of ['offline', 'disabled', 'auth_error']) {
      const html = renderToStaticMarkup(React.createElement(GatewayScopeGuard, {
        density, includeSingle: true, gateways: [{...directGw, status}],
        onToggleGatewayEnabled() {}, onConnectGateway() {}, onOpenGatewaySettings() {},
      }));
      const buttons = html.match(/<button[^>]*>/g);
      assert.equal(buttons.length, 2);
      for (const button of buttons) {
        assert.match(button, density === 'mobile' ? /min-h-11/ : /h-8/);
        if (density === 'mobile') assert.match(button, /text-action/);
        assert.doesNotMatch(button, /after:-inset/);
      }
    }
  }
});

test('gateway overview leads with routes, addresses and plugin before general controls', () => {
  const render = gateway => renderToStaticMarkup(React.createElement(GatewayManageSubpage, {
    gateway, cloudSignedIn: true, actions: { onStartDirectRelayInstall() {} },
  }));
  const html = render({...directGw,pluginUpdate:{...directGw.pluginUpdate,installed:true,currentVersion:'0.3.2'}});
  const order = ['gateway-desktop-route-section','gateway-desktop-addresses-section','gateway-plugin-bind-btn','gateway-manage-name-input'];
  assert.ok(order.every((id,i)=>html.includes(id) && (!i || html.indexOf(id)>html.indexOf(order[i-1]))));
  assert.doesNotMatch(html, /gateway-plugin-check-btn/);
  assert.match(render({...directGw,status:'offline',pluginUpdate:undefined}),/未检测/);
});

test('desktop relay section shows the installed version alongside the current plugin state', () => {
  setLocale('zh-CN');
  const render = pluginUpdate => renderToStaticMarkup(React.createElement(GatewayManageSubpage, {
    gateway: { ...directGw, hasRelay: true, relayOnline: true, pluginUpdate },
    cloudSignedIn: true, actions: { onCheckGatewayPluginUpdate() {} },
  }));
  for (const [phase, status] of [
    ['idle', '已安装'], ['up_to_date', '已是最新'], ['checking', '检查中…'], ['available', '可更新至 v0.3.3'],
  ]) {
    const html = render({ ...directGw.pluginUpdate, installed: true, currentVersion: '0.3.2',
      phase, updateAvailable: phase === 'available', latestVersion: '0.3.3' });
    assert.match(html, /data-testid="gateway-plugin-version"[^>]*>v0\.3\.2</);
    assert.equal(html.match(/data-testid="gateway-plugin-status-badge"[^>]*>([^<]+)/)?.[1], status);
  }
  for (const [plugin, status] of [[undefined, '未检测'], [directGw.pluginUpdate, '未安装']]) {
    const html = render(plugin);
    assert.doesNotMatch(html, /data-testid="gateway-plugin-version"/);
    assert.equal(html.match(/data-testid="gateway-plugin-status-badge"[^>]*>([^<]+)/)?.[1], status);
  }
});

test('desktop routing uses the blue checked selection for the active policy', () => {
  for (const routePolicy of ['auto', 'direct-only', 'relay-only']) {
    const html = renderToStaticMarkup(React.createElement(GatewayManageSubpage, {
      gateway: { ...directGw, hasRelay: true, relayOnline: true, routePolicy },
      cloudSignedIn: true, actions: {},
    }));
    const options = html.match(/<button[^>]*data-testid="gateway-desktop-route-opt-[^"]+"[^>]*>.*?<\/button>/g);
    assert.equal(options.length, 3);
    const selected = options.filter(option => option.includes('text-info'));
    assert.equal(selected.length, 1);
    assert.ok(selected[0].includes('data-segmented-value="' + routePolicy + '"'));
    assert.match(selected[0], /bg-info\/15/);
    assert.match(selected[0], /lucide-check/);
  }
});

test('manual flow remains inside the desktop dialog and mobile route sheet', () => {
  setLocale('zh-CN');
  for (const mobileSheet of [false,true]) {
    const driver = createHookDriver({}, {shallowComponents: [Switch]});
    const view = driver.mount(() => React.createElement(GatewayManageSubpage, {
      gateway: directGw, cloudSignedIn: true, mobileSheet,
      actions: {onStartDirectRelayInstall() {}},
      manualInstall: React.createElement('div', {'data-testid':'manual-content'}),
      onBindRelay: () => assert.fail('must remain inside the current overlay'),
    }));
    const click = id => {
      findByTestId(view.tree,id).props.onClick();
      view.rerender();
    };
    try {
      if (mobileSheet) click('gateway-manage-route-policy-row');
      click(mobileSheet?'gateway-route-opt-relay-only':'gateway-desktop-route-opt-relay-only');
      click('gateway-direct-install-manual-btn');
      assert.ok(findByTestId(view.tree,'manual-content'));
      assert.ok(findByTestId(view.tree,mobileSheet?'gateway-mobile-direct-install-sheet':'gateway-direct-install-dialog'));
      click('gateway-manual-return');
      assert.ok(findByTestId(view.tree,'gateway-direct-install-start-btn'));
      assert.equal(findByTestId(view.tree,'manual-content'),null);
    } finally { view.unmount(); }
  }
});

test('consent can reset, conflict copy checks its result, online only uses relay measurements', async () => {
  setLocale('zh-CN');
  for (const presentation of ['modal','inline-sheet']) {
    let resetId, copied = false;
    let gateway = {...directGw,relayInstall:{phase:'consent_required',consent:{sha:'a',deltaLines:['network']}}};
    const view = createHookDriver().mount(() => React.createElement(GatewayDirectInstallModal, {
      open:true, presentation, gateway, density:presentation==='modal'?'desktop':'mobile',
      actions:{onResetDirectRelayInstall(id){resetId=id;},onCopy:async()=>copied},
      onClose:()=>assert.fail('cancel must stay on setup'),
    }));
    try {
      findByTestId(view.tree,'gateway-direct-install-cancel-btn').props.onClick();
      assert.equal(resetId,directGw.id);
      gateway={...gateway,relayInstall:{phase:'conflict_409'}};
      view.rerender();
      const copy = () => findByTestId(view.tree,'gateway-direct-install-copy-unbind-btn').props.onClick();
      await copy();
      view.rerender();
      assert.match(renderToStaticMarkup(view.tree),/复制失败/);
      copied=true;
      await copy();
      view.rerender();
      assert.match(renderToStaticMarkup(view.tree),/已复制/);
      gateway={...gateway,hasRelay:true,relayOnline:true,latencyMs:17,relayInstall:{phase:'done'}};
      view.rerender();
      assert.ok(findByTestId(view.tree,'gateway-direct-install-switch-relay-btn'));
      if (presentation === 'modal') assert.ok(findByTestId(view.tree,'gateway-direct-install-done-icon'));
      assert.doesNotMatch(renderToStaticMarkup(view.tree),/17 ms/);
      gateway={...gateway,activeRouteKind:'relay'};
      view.rerender();
      assert.match(renderToStaticMarkup(view.tree),/17 ms/);
    } finally { view.unmount(); }
  }
});

test('mobile installation buttons do not rely on an expanded pseudo-element', () => {
  const html = renderToStaticMarkup(React.createElement(GatewayDirectInstallModal, {
    open: true, presentation: 'inline-sheet', density: 'mobile', gateway: directGw,
    actions: {}, onBack() {}, onClose() {}, onSwitchPolicy() {}, onSwitchToManualInstall() {},
  }));
  const buttons = html.match(/<button[^>]*>/g);
  assert.equal(buttons.length, 3);
  for (const button of buttons) {
    assert.match(button, /min-h-11/);
    assert.match(button, /text-action/);
    assert.match(button, /data-action-size="true"/);
    assert.doesNotMatch(button, /after:-inset/);
  }
});

test('bind-only target uses the same caption-sized status badges on desktop and mobile', () => {
  setLocale('zh-CN');
  for (const density of ['desktop', 'mobile']) {
    const html = renderToStaticMarkup(React.createElement(GatewayDirectInstallModal, {
      open: true, density, presentation: density === 'desktop' ? 'modal' : 'inline-sheet',
      gateway: { ...directGw, pluginUpdate: { ...directGw.pluginUpdate, installed: true, currentVersion: '0.1.11' } },
      actions: {},
    }));
    for (const id of ['plugin-ready', 'direct-online']) {
      const tag = html.match(new RegExp('<span[^>]*data-testid="gateway-install-' + id + '"[^>]*>'))?.[0];
      assert.ok(tag, id);
      assert.match(tag, /text-caption/);
      assert.match(tag, /leading-badge/);
      assert.match(tag, /py-badge/);
      assert.doesNotMatch(tag, /py-0|text-micro/);
    }
    assert.match(html, /插件 v0\.1\.11 已就绪/);
    assert.match(html, /直连在线/);
  }
});

test('bind_only renders full 3-step stepper when live Step 1 activates install or restart', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(React.createElement(GatewayDirectInstallModal, {
    open: true,
    presentation: 'modal',
    density: 'desktop',
    gateway: {
      ...directGw,
      pluginUpdate: { ...directGw.pluginUpdate, installed: true, pluginStatus: 'enabled', currentVersion: '0.1.11' },
      relayInstall: {
        targetKey: 'install:hw',
        gatewayId: 'gw_local',
        mode: 'bind_only',
        phase: 'installing',
        steps: { install: 'active', restart: 'pending', enroll: 'pending' },
        updatedAtMs: 0,
      },
    },
    actions: {},
    onClose: () => {},
    onSwitchToManualInstall: () => {},
    onSwitchPolicy: () => {},
  }));
  assert.match(html, /1\. 安装并启用中继插件/);
  assert.match(html, /2\. 恢复网关连接/);
  assert.match(html, /3\. 绑定云账号并启动中继/);
});

test('directInstallSecurityNotice reflects auto-update and silent rebind without forbidden words', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(React.createElement(GatewayDirectInstallModal, {
    open: true,
    presentation: 'modal',
    density: 'desktop',
    gateway: directGw,
    actions: {},
    onClose: () => {},
    onSwitchToManualInstall: () => {},
    onSwitchPolicy: () => {},
  }));
  assert.equal(html.includes('原有'), false);
  assert.equal(html.includes('现有'), false);
  assert.match(html, /自动升级/);
  assert.match(html, /自动切换至当前云账号/);
});
